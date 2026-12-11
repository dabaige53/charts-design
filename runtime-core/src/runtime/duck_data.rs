//! Storage for queryable rows. The owner of the data reference is the SQLite
//! transaction that makes a completed table current.
use super::{
    error::{require, Error, Result},
    validation::is_lower_hex,
};
use duckdb::{appender_params_from_iter, types::Value as SqlValue, Connection};
use serde_json::{Map, Value};
use std::{collections::BTreeSet, path::Path, sync::Mutex};
use uuid::Uuid;

pub struct DuckData {
    session: Mutex<Connection>,
    writer: Mutex<Connection>,
}

impl DuckData {
    pub(super) fn mount_tables(&self, path: &Path, tables: &BTreeSet<String>) -> Result<()> {
        let database = self.writer()?;
        let alias = format!("input_{}", Uuid::new_v4().simple());
        Self::attach(&database, path, &alias, true)?;
        let transaction = database.unchecked_transaction()?;
        for table in tables {
            transaction.execute_batch(&format!(
                "CREATE VIEW IF NOT EXISTS main.{table} AS SELECT * FROM {alias}.main.{table}"
            ))?;
        }
        transaction.commit()?;
        Ok(())
    }

    pub(super) fn with_attached<T>(
        &self,
        path: &Path,
        read_only: bool,
        work: impl FnOnce(&Connection, &str) -> Result<T>,
    ) -> Result<T> {
        let database = self.writer()?;
        let alias = format!("publication_{}", Uuid::new_v4().simple());
        Self::attach(&database, path, &alias, read_only)?;
        let result = work(&database, &alias);
        let detach = database.execute_batch(&format!("DETACH {alias}"));
        result.and_then(|value| {
            detach?;
            Ok(value)
        })
    }

    fn attach(database: &Connection, path: &Path, alias: &str, read_only: bool) -> Result<()> {
        let path = path
            .to_str()
            .ok_or_else(|| Error::new("INVALID_PATH", "Invalid DuckDB publication path"))?;
        let mode = if read_only { " (READ_ONLY)" } else { "" };
        database.execute_batch(&format!(
            "ATTACH '{}' AS {alias}{mode}",
            path.replace('\'', "''")
        ))?;
        Ok(())
    }

    pub fn open(path: &Path) -> Result<Self> {
        Self::from_connection(Connection::open(path)?)
    }

    pub(super) fn open_read_only(path: &Path) -> Result<Self> {
        let config = duckdb::Config::default()
            .access_mode(duckdb::AccessMode::ReadOnly)?
            .enable_external_access(false)?;
        Self::from_connection(Connection::open_with_flags(path, config)?)
    }

    fn from_connection(connection: Connection) -> Result<Self> {
        Ok(Self {
            writer: Mutex::new(connection.try_clone()?),
            session: Mutex::new(connection),
        })
    }

    pub fn read<T>(&self, query: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let connection = self
            .session
            .lock()
            .map_err(|_| {
                Error::new("DATABASE_ERROR", "DuckDB session lock failed").with_status(500)
            })?
            .try_clone()?;
        query(&connection)
    }

    pub(super) fn discard(&self, reference: &str) -> Result<()> {
        let table = table_name(reference)?;
        self.writer()?
            .execute_batch(&format!("DROP TABLE {table}"))?;
        Ok(())
    }

    fn writer(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.writer
            .lock()
            .map_err(|_| Error::new("DATABASE_ERROR", "DuckDB writer lock failed").with_status(500))
    }

    /// A caller can publish the returned table name and count after its own
    /// validation. Failed rows never leave a table visible to the caller.
    pub fn stage(
        &self,
        fields: &Map<String, Value>,
        rows: impl IntoIterator<Item = Result<Value>>,
    ) -> Result<(String, u64)> {
        let ordered: Vec<_> = fields
            .iter()
            .map(|(name, field)| Ok((name.as_str(), FieldType::from_field(field)?)))
            .collect::<Result<_>>()?;
        require(
            !ordered.is_empty(),
            "Missing dataset fields",
            "INVALID_ARGUMENT",
        )?;

        let id = Uuid::new_v4().simple().to_string();
        let table = table_name(&id)?;
        let mut columns = vec![
            "_ordinal BIGINT NOT NULL".to_owned(),
            "_missing VARCHAR".to_owned(),
        ];
        for (index, (_, field_type)) in ordered.iter().enumerate() {
            columns.push(format!("c{index} {}", field_type.sql_type()));
            if *field_type == FieldType::Number {
                columns.push(format!("i{index} BIGINT"));
            }
        }

        let mut writer = self.writer()?;
        let transaction = writer.transaction()?;
        transaction.execute_batch(&format!("CREATE TABLE {table} ({})", columns.join(", ")))?;
        let mut count = 0_i64;
        {
            let mut appender = transaction.appender(&table)?;
            let mut parameters = Vec::with_capacity(columns.len());
            let mut missing = Vec::new();
            for row in rows {
                let row = row?;
                let row = row
                    .as_object()
                    .ok_or_else(|| invalid_row("expected an object"))?;
                require(
                    row.keys().all(|key| fields.contains_key(key)),
                    "Dataset row contains an undeclared field",
                    "INVALID_ARGUMENT",
                )?;
                parameters.clear();
                missing.clear();
                parameters.extend([SqlValue::BigInt(count), SqlValue::Null]);
                for (index, (field, field_type)) in ordered.iter().enumerate() {
                    let value = row.get(*field);
                    if value.is_none() {
                        missing.push(index);
                    }
                    field_type.append(value.unwrap_or(&Value::Null), field, &mut parameters)?;
                }
                if !missing.is_empty() {
                    parameters[1] = SqlValue::Text(serde_json::to_string(&missing)?);
                }
                appender.append_row(appender_params_from_iter(parameters.iter()))?;
                count += 1;
            }
            appender.flush()?;
        }
        transaction.commit()?;
        Ok((id, count as u64))
    }
}

pub fn table_name(reference: &str) -> Result<String> {
    require(
        is_lower_hex(reference, 32),
        "Invalid query data reference",
        "INVALID_ARGUMENT",
    )?;
    Ok(format!("dataset_{reference}"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FieldType {
    Number,
    Boolean,
    Text,
}

impl FieldType {
    fn from_field(field: &Value) -> Result<Self> {
        match field["type"].as_str() {
            Some("number") => Ok(Self::Number),
            Some("boolean") => Ok(Self::Boolean),
            Some("date" | "string") => Ok(Self::Text),
            _ => Err(Error::new(
                "INVALID_ARGUMENT",
                "Unsupported dataset field type",
            )),
        }
    }

    fn sql_type(self) -> &'static str {
        match self {
            Self::Number => "DOUBLE",
            Self::Boolean => "BOOLEAN",
            Self::Text => "VARCHAR",
        }
    }

    fn append(self, value: &Value, field: &str, parameters: &mut Vec<SqlValue>) -> Result<()> {
        match (self, value) {
            (Self::Number, Value::Number(number)) => {
                let integer = number.as_i64();
                require(
                    integer.is_some() || number.is_f64(),
                    format!("Number outside signed 64-bit range in field {field}"),
                    "INVALID_ARGUMENT",
                )?;
                parameters.push(SqlValue::Double(number.as_f64().unwrap()));
                // Keep the original integer for exports and exact row values.
                parameters.push(integer.map_or(SqlValue::Null, SqlValue::BigInt));
            }
            (Self::Number, Value::Null) => parameters.extend([SqlValue::Null, SqlValue::Null]),
            (_, Value::Null) => parameters.push(SqlValue::Null),
            (Self::Boolean, Value::Bool(value)) => parameters.push(SqlValue::Boolean(*value)),
            (Self::Text, Value::String(value)) => parameters.push(SqlValue::Text(value.clone())),
            _ => return Err(invalid_row(format!("invalid value in field {field}"))),
        }
        Ok(())
    }
}

fn invalid_row(message: impl std::fmt::Display) -> Error {
    Error::new(
        "INVALID_ARGUMENT",
        format!("Invalid dataset row: {message}"),
    )
}
