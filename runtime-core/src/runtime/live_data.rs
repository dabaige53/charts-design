use super::{
    data::{json_sql, LocalData},
    error::{require, Error, Result},
    service::string,
};
use serde_json::{json, Map, Value};
use std::{env, fs, path::Path};

pub(super) fn check_sources(doc: &Value) -> Result<()> {
    for (_, _, source) in datasets(doc) {
        let _ = connection(source)?;
    }
    Ok(())
}

pub(super) struct LiveRows<'a> {
    data: &'a LocalData,
    references: Vec<(String, Value)>,
}

impl Drop for LiveRows<'_> {
    fn drop(&mut self) {
        for (_, reference) in &self.references {
            if let Err(error) = self.data.discard_live_rows(reference) {
                eprintln!("DuckDB live query cleanup failed: {}", error.code);
            }
        }
    }
}

pub(super) fn materialize<'a>(doc: &mut Value, data: &'a LocalData) -> Result<LiveRows<'a>> {
    let mut live = LiveRows {
        data,
        references: Vec::new(),
    };
    for (id, meta, source) in datasets(doc) {
        let config = connection(source)?;
        let sql = string(source, "sql")?;
        let fields = &meta["fields"];
        let reference = match string(source, "engine")? {
            "sqlite" => sqlite(data, Path::new(string(&config, "path")?), sql, fields),
            "duckdb" => duckdb(data, Path::new(string(&config, "path")?), sql, fields),
            "postgresql" => postgres(data, string(&config, "urlEnv")?, sql, fields),
            _ => Err(invalid("Unsupported live source engine")),
        }?;
        live.references.push((id.to_owned(), reference));
    }
    for (id, reference) in &live.references {
        doc["manifest"]["datasets"][id]
            .as_object_mut()
            .unwrap()
            .remove("mode");
        doc["snapshot"]["datasetRefs"][id] = reference.clone();
    }
    Ok(live)
}

fn datasets(doc: &Value) -> impl Iterator<Item = (&str, &Value, &Value)> {
    doc["manifest"]["datasets"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(id, meta)| {
            if meta["mode"] != "live" {
                return None;
            }
            let source = meta["sourceId"].as_str().unwrap_or_default();
            Some((
                id.as_str(),
                meta,
                &doc["manifest"]["sources"][source]["query"],
            ))
        })
}

fn connection(source: &Value) -> Result<Value> {
    Ok(registered_connection(&source_aliases()?, source)?.clone())
}

pub(super) fn source_aliases() -> Result<Value> {
    let aliases = env::var_os("CHARTS_LIVE_SOURCES").ok_or_else(|| invalid("未配置实时数据源"))?;
    Ok(serde_json::from_reader(fs::File::open(aliases)?)?)
}

pub(super) fn registered_connection<'a>(aliases: &'a Value, source: &Value) -> Result<&'a Value> {
    let alias = string(source, "connection")?;
    let config = aliases
        .get(alias)
        .ok_or_else(|| invalid("实时数据源别名未注册"))?;
    require(
        config["engine"] == source["engine"],
        "实时数据源引擎不匹配",
        "INVALID_LIVE_SOURCE",
    )?;
    Ok(config)
}

fn sqlite(data: &LocalData, path: &Path, sql: &str, fields: &Value) -> Result<Value> {
    let database =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    database.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF")?;
    let mut statement = database.prepare(sql)?;
    require(
        statement.readonly(),
        "实时数据源只允许读取",
        "INVALID_LIVE_SOURCE",
    )?;
    let keys = statement
        .column_names()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    check_columns(&keys, fields)?;
    let mut rows = statement.query([])?;
    data.stage_live_rows(
        std::iter::from_fn(|| {
            rows.next().transpose().map(|row| {
                let row = row?;
                let mut record = Map::new();
                for (index, key) in keys.iter().enumerate() {
                    let mut value = json_sql(row.get_ref(index)?)?;
                    if fields[key]["type"] == "boolean" && matches!(value.as_i64(), Some(0 | 1)) {
                        value = json!(value.as_i64() == Some(1));
                    }
                    record.insert(key.clone(), value);
                }
                Ok(Value::Object(record))
            })
        }),
        fields,
    )
}

fn duckdb(data: &LocalData, path: &Path, sql: &str, fields: &Value) -> Result<Value> {
    let config = duckdb::Config::default()
        .access_mode(duckdb::AccessMode::ReadOnly)?
        .enable_external_access(false)?;
    let database = duckdb::Connection::open_with_flags(path, config)?;
    let mut statement = database.prepare(sql)?;
    let mut rows = statement.query([])?;
    let keys = rows
        .as_ref()
        .ok_or_else(|| invalid("实时 SQL 必须返回结果"))?
        .column_names();
    check_columns(&keys, fields)?;
    data.stage_live_rows(
        std::iter::from_fn(|| {
            rows.next().transpose().map(|row| {
                use duckdb::types::ValueRef;
                let row = row?;
                let mut record = Map::new();
                for (index, key) in keys.iter().enumerate() {
                    let value = match row.get_ref(index)? {
                        ValueRef::Null => Value::Null,
                        ValueRef::Boolean(value) => json!(value),
                        ValueRef::TinyInt(value) => json!(value),
                        ValueRef::SmallInt(value) => json!(value),
                        ValueRef::Int(value) => json!(value),
                        ValueRef::BigInt(value) => json!(value),
                        ValueRef::Float(value) => json!(value),
                        ValueRef::Double(value) => json!(value),
                        ValueRef::Decimal(value) => serde_json::from_str(&value.to_string())?,
                        ValueRef::Text(text) => json!(std::str::from_utf8(text)
                            .map_err(|_| invalid("实时 SQL 返回了无效文字"))?),
                        ValueRef::Date32(days) => {
                            let epoch = chrono::NaiveDate::from_ymd_opt(1970, 1, 1).unwrap();
                            json!(epoch
                                .checked_add_signed(chrono::Duration::days(days.into()))
                                .ok_or_else(|| invalid("实时 SQL 返回了无效日期"))?
                                .to_string())
                        }
                        _ => return Err(invalid("实时 SQL 返回了不支持的字段类型")),
                    };
                    record.insert(key.clone(), value);
                }
                Ok(Value::Object(record))
            })
        }),
        fields,
    )
}

fn check_columns(keys: &[String], fields: &Value) -> Result<()> {
    require(
        fields.as_object().is_some_and(|fields| {
            fields.len() == keys.len() && fields.keys().all(|key| keys.contains(key))
        }),
        "实时 SQL 返回的列与数据集定义不符",
        "INVALID_LIVE_SOURCE",
    )
}

#[cfg(feature = "postgres-storage")]
fn postgres(data: &LocalData, variable: &str, sql: &str, fields: &Value) -> Result<Value> {
    let connection = env::var(variable).map_err(|_| invalid("未配置 PostgreSQL 实时数据源凭据"))?;
    let connector = native_tls::TlsConnector::new().map_err(|_| invalid("无法初始化实时源 TLS"))?;
    let mut client = postgres::Client::connect(
        &connection,
        postgres_native_tls::MakeTlsConnector::new(connector),
    )
    .map_err(|_| invalid("无法连接 PostgreSQL 实时数据源"))?;
    let mut transaction = client
        .build_transaction()
        .read_only(true)
        .start()
        .map_err(|_| invalid("无法开始只读查询"))?;
    transaction
        .batch_execute("SET LOCAL statement_timeout = '8s'")
        .map_err(|_| invalid("无法设置实时查询超时"))?;
    let sql = sql.trim().trim_end_matches(';');
    let rows = transaction
        .query(
            &format!("SELECT row_to_json(live_row) FROM ({sql}) AS live_row"),
            &[],
        )
        .map_err(|_| invalid("PostgreSQL 实时 SQL 执行失败"))?;
    data.stage_live_rows(
        rows.into_iter().map(|row| {
            let value: Value = row
                .try_get(0)
                .map_err(|_| invalid("无法读取 PostgreSQL 实时查询结果"))?;
            let keys = value
                .as_object()
                .ok_or_else(|| invalid("实时 SQL 必须返回表格"))?
                .keys()
                .cloned()
                .collect::<Vec<_>>();
            check_columns(&keys, fields)?;
            Ok(value)
        }),
        fields,
    )
}

#[cfg(not(feature = "postgres-storage"))]
fn postgres(_data: &LocalData, _variable: &str, _sql: &str, _fields: &Value) -> Result<Value> {
    Err(invalid("此构建未启用 PostgreSQL 实时数据源"))
}

fn invalid(message: &str) -> Error {
    Error::new("INVALID_LIVE_SOURCE", message)
}

#[cfg(test)]
#[path = "../../tests/unit/live_data.rs"]
mod tests;
