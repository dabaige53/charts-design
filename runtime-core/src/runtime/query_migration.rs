//! Upgrade legacy SQLite and embedded query data to DuckDB.
use super::{
    data::LocalData,
    doctor::data_version,
    error::{require, Error, Result},
    exports::private_directory,
    model::inferred_fields,
};
use rusqlite::{params, types::ValueRef, Connection, OpenFlags, TransactionBehavior};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    fs,
    path::{Component, Path},
};

pub(super) fn migrate(kind: &str, source: &Path, target: Option<&Path>) -> Result<Value> {
    let migrate = match kind {
        "author" => author,
        "publication" => publication,
        _ => {
            return Err(Error::new(
                "INVALID_ARGUMENT",
                "Expected author or publication",
            ))
        }
    };
    let source = source.canonicalize()?;
    let Some(target) = target else {
        let mut summary = migrate(&source, &source)?;
        summary["output"] = json!(source);
        return Ok(summary);
    };
    require(
        !target.try_exists()?,
        "Output directory must not exist",
        "INVALID_PATH",
    )?;
    let parent = target
        .parent()
        .ok_or_else(|| invalid("missing output parent"))?
        .canonicalize()?;
    require(
        !parent.starts_with(&source),
        "Output directory must be outside the source",
        "INVALID_PATH",
    )?;
    let target = parent.join(
        target
            .file_name()
            .ok_or_else(|| invalid("missing output directory name"))?,
    );
    let staging = tempfile::Builder::new()
        .prefix(".charts-migration-")
        .tempdir_in(&parent)?;
    private_directory(staging.path())?;
    let mut summary = migrate(&source, staging.path())?;
    summary["output"] = json!(target);
    fs::create_dir(&target)?;
    if let Err(error) = fs::rename(staging.path(), &target) {
        fs::remove_dir(&target)?;
        return Err(error.into());
    }
    Ok(summary)
}

fn read_only(path: &Path) -> Result<Connection> {
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}

fn copy_sqlite(source: &Path, target: &Path) -> Result<Connection> {
    let target_name = target
        .to_str()
        .ok_or_else(|| invalid("output path must be valid UTF-8"))?;
    read_only(source)?.execute("VACUUM INTO ?", [target_name])?;
    Ok(Connection::open(target)?)
}

fn ids(db: &Connection, sql: &str) -> Result<Vec<String>> {
    let mut statement = db.prepare(sql)?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn fields(value: &Value) -> Result<&Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| invalid("missing dataset field definitions"))
}

fn source_table(reference: &Value) -> Result<String> {
    let version = reference["version"]
        .as_str()
        .ok_or_else(|| invalid("missing data version"))?;
    if version.len() != 64
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(invalid("invalid data version"));
    }
    Ok(format!("d_{version}"))
}

fn author(source: &Path, target: &Path) -> Result<Value> {
    migrate_author(source, target, false, false)
}

pub(super) fn migrate_current_author(root: &Path, available_only: bool) -> Result<Value> {
    migrate_author(root, root, available_only, true)
}

fn migrate_author(
    source: &Path,
    target: &Path,
    available_only: bool,
    current_only: bool,
) -> Result<Value> {
    let in_place = source == target;
    let relative = "dashboards/dashboards.sqlite3";
    let mut metadata = if in_place {
        Connection::open_with_flags(source.join(relative), OpenFlags::SQLITE_OPEN_READ_WRITE)?
    } else {
        fs::create_dir(target.join("dashboards"))?;
        if source.join("charts-project.json").is_file() {
            fs::copy(
                source.join("charts-project.json"),
                target.join("charts-project.json"),
            )?;
        }
        copy_sqlite(&source.join(relative), &target.join(relative))?
    };
    let tx = metadata.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let legacy_path = source.join("data/data.sqlite3");
    let data = LocalData::new_query_store(&target.join("data"))?;
    let original = legacy_path
        .is_file()
        .then(|| read_only(&legacy_path))
        .transpose()?;
    let sources = in_place
        .then(|| AuthorDataSources::read(original.as_ref().expect("local query catalog"), &data))
        .transpose()?;
    let staging = in_place.then(tempfile::tempdir).transpose()?;
    let staged_data = if let Some(staging) = &staging {
        private_directory(staging.path())?;
        let staged = data.with_query_catalog(staging.path())?;
        // Keep the original SQLite references usable until all documents have migrated.
        let sources = sources.as_ref().expect("local data sources");
        let references = sources
            .references
            .values()
            .filter(|reference| sources.has_duck_table(reference))
            .cloned()
            .collect::<Vec<_>>();
        staged.register_publication_data(&references)?;
        Some(staged)
    } else {
        None
    };
    let imports = staged_data.as_ref().unwrap_or(&data);
    let mut packaged = HashMap::new();
    if in_place && tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='dashboard_packages' AND type='table')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        let mut statement = tx.prepare(if current_only {
            "SELECT p.board_id,p.revision,p.directory FROM dashboard_packages p
             JOIN boards b ON b.id=p.board_id AND b.revision=p.revision"
        } else {
            "SELECT board_id,revision,directory FROM dashboard_packages"
        })?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?))
        })?;
        for row in rows {
            let (page, revision, directory) = row?;
            let directory = source.join("dashboards").join(directory);
            if directory.join("data.duckdb").is_file() {
                let datasets: Value = serde_json::from_reader(fs::File::open(directory.join("datasets.json"))?)?;
                packaged.insert((page, revision), datasets);
            }
        }
    }
    let mut imported = HashMap::new();
    let mut boards = 0;
    let mut embedded_rows = 0_u64;
    let mut embedded_datasets = 0_u64;
    let mut blocked_documents = Vec::new();
    // These table names are fixed by the local project schema.
    for table in ["boards", "revisions", "releases"] {
        if table != "boards"
            && (current_only
                || !in_place
                || !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
                    [table],
                    |row| row.get::<_, bool>(0),
                )?)
        {
            continue;
        }
        let rowids = tx
            .prepare(&format!("SELECT rowid FROM {table} ORDER BY rowid"))?
            .query_map([], |row| row.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if table == "boards" {
            boards = rowids.len();
        }
        let mut read = tx.prepare(&format!("SELECT document FROM {table} WHERE rowid=?"))?;
        let mut write = tx.prepare(&format!("UPDATE {table} SET document=? WHERE rowid=?"))?;
        for rowid in rowids {
            let raw: String = read.query_row([rowid], |row| row.get(0))?;
            let mut document: Value = serde_json::from_str(&raw)?;
            let identity = (
                document["id"].as_str().unwrap_or_default().to_owned(),
                document["revision"].as_i64().unwrap_or_default(),
            );
            if packaged.get(&identity).is_some_and(|datasets| {
                ["datasetRefs", "componentDataRefs"]
                    .iter()
                    .all(|key| document["snapshot"].get(key) == datasets.get(key))
            }) {
                continue;
            }
            if let Some(sources) = &sources {
                let missing = sources.missing_versions(&document)?;
                if !missing.is_empty() && available_only {
                    blocked_documents.push(json!({
                        "pageId":document["id"], "revision":document["revision"],
                        "store":table, "missingVersions":missing
                    }));
                    continue;
                }
                if !missing.is_empty() {
                    return Err(invalid(&format!(
                        "Page {} is missing data versions: {}",
                        document["id"],
                        missing.into_iter().collect::<Vec<_>>().join(", ")
                    )));
                }
            }
            let mut query_data = json!({"datasets":{},"components":{}});
            for (legacy, destination) in [
                ("datasetRefs", "datasets"),
                ("componentDataRefs", "components"),
            ] {
                for (key, reference) in document["snapshot"][legacy]
                    .as_object()
                    .into_iter()
                    .flatten()
                {
                    if let Some(current) = sources
                        .as_ref()
                        .and_then(|sources| sources.duck_reference(reference))
                    {
                        query_data[destination][key] = current.clone();
                        continue;
                    }
                    require(
                        in_place || !reference["table"].is_string(),
                        "Project already references DuckDB data",
                        "QUERY_MIGRATION_UNSUPPORTED",
                    )?;
                    let table = source_table(reference)?;
                    let current = if let Some(current) = imported.get(&table) {
                        current
                    } else {
                        let legacy = original
                            .as_ref()
                            .ok_or_else(|| invalid("missing SQLite data catalog"))?;
                        let current = import_sqlite_rows(imports, legacy, &table, reference)?;
                        imported.entry(table).or_insert(current)
                    };
                    query_data[destination][key] = Value::clone(current);
                }
            }
            let (datasets, rows) = import_embedded(imports, &mut document, &mut query_data)?;
            embedded_datasets += datasets;
            embedded_rows += rows;
            set_query_data(&mut document, query_data)?;
            let upgraded = document.to_string();
            if upgraded != raw {
                write.execute(params![upgraded, rowid])?;
            }
        }
    }
    if let Some(staging) = &staging {
        tx.execute("ATTACH DATABASE ? AS catalog", [sqlite_path(&legacy_path)?])?;
        tx.execute(
            "ATTACH DATABASE ? AS migrated",
            [sqlite_path(&staging.path().join("data.sqlite3"))?],
        )?;
        tx.execute_batch(
            "INSERT INTO catalog.versions SELECT version,metadata FROM migrated.versions WHERE true
             ON CONFLICT(version) DO UPDATE SET metadata=excluded.metadata
             WHERE versions.metadata<>excluded.metadata",
        )?;
    } else {
        tx.execute_batch(
            "DROP TABLE IF EXISTS revisions; DROP TABLE IF EXISTS checkpoint_meta;
             DROP TABLE IF EXISTS releases; DROP TABLE IF EXISTS version_heads;
             DROP TABLE IF EXISTS version_delete_plans; DROP TABLE IF EXISTS batches;
             DROP TABLE IF EXISTS dashboard_packages;",
        )?;
    }
    tx.commit()?;
    let rows: u64 = imported
        .values()
        .filter_map(|item| item["rowCount"].as_u64())
        .sum();
    Ok(json!({
        "kind":"author","boards":boards,"datasets":imported.len() as u64+embedded_datasets,
        "rows":rows+embedded_rows,"blockedDocuments":blocked_documents
    }))
}

struct AuthorDataSources {
    sqlite_tables: HashSet<String>,
    duck_tables: HashSet<String>,
    references: HashMap<String, Value>,
}

impl AuthorDataSources {
    fn read(catalog: &Connection, data: &LocalData) -> Result<Self> {
        let sqlite_tables = ids(catalog, "SELECT name FROM sqlite_schema WHERE type='table'")?
            .into_iter()
            .collect();
        let duck_tables = data.publication_database()?.read(|database| {
            let mut tables = database
                .prepare("SELECT table_name FROM duckdb_tables() WHERE schema_name='main'")?;
            let rows = tables.query_map([], |row| row.get::<_, String>(0))?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        })?;
        let mut versions = catalog.prepare("SELECT version,metadata FROM versions")?;
        let rows = versions.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let references = rows
            .map(|row| {
                let (version, raw) = row?;
                Ok((version, serde_json::from_str(&raw)?))
            })
            .collect::<Result<_>>()?;
        Ok(Self {
            sqlite_tables,
            duck_tables,
            references,
        })
    }

    fn has_duck_table(&self, reference: &Value) -> bool {
        reference["table"]
            .as_str()
            .and_then(|id| super::duck_data::table_name(id).ok())
            .is_some_and(|table| self.duck_tables.contains(&table))
    }

    fn duck_reference(&self, expected: &Value) -> Option<&Value> {
        self.references
            .get(expected["version"].as_str()?)
            .filter(|reference| {
                let mut archived = (*reference).clone();
                archived.as_object_mut().unwrap().remove("table");
                let mut described = expected.clone();
                described.as_object_mut().unwrap().remove("table");
                archived == described && self.has_duck_table(reference)
            })
    }

    fn missing_versions(&self, document: &Value) -> Result<BTreeSet<String>> {
        let mut missing = BTreeSet::new();
        for group in ["datasetRefs", "componentDataRefs"] {
            for reference in document["snapshot"][group]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(_, ref_)| ref_)
            {
                let table = source_table(reference)?;
                let version = &table[2..];
                let found =
                    self.duck_reference(reference).is_some() || self.sqlite_tables.contains(&table);
                if !found {
                    missing.insert(version.to_owned());
                }
            }
        }
        Ok(missing)
    }
}

fn sqlite_path(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| invalid("SQLite path must be valid UTF-8"))
}

fn publication(source: &Path, target: &Path) -> Result<Value> {
    let in_place = source == target;
    let mut metadata = if in_place {
        Connection::open_with_flags(
            source.join("current.sqlite3"),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )?
    } else {
        fs::write(target.join(super::publication::MARKER), b"")?;
        copy_sqlite(
            &source.join("current.sqlite3"),
            &target.join("current.sqlite3"),
        )?
    };
    let _lock = if in_place {
        let lock = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(source.join("service.lock"))?;
        lock.try_lock().map_err(|_| {
            Error::new(
                "WORKSPACE_BUSY",
                "Stop the publication service before upgrading its data",
            )
        })?;
        Some(lock)
    } else {
        None
    };
    let tx = metadata.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let package_paths: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('current_boards') WHERE name='package_path')",
        [],
        |row| row.get(0),
    )?;
    let boards = ids(
        &tx,
        if package_paths {
            "SELECT id FROM current_boards WHERE package_path IS NULL ORDER BY id"
        } else {
            "SELECT id FROM current_boards ORDER BY id"
        },
    )?;
    if package_paths && !in_place {
        let mut roots = BTreeSet::new();
        for entry in ids(
            &tx,
            "SELECT DISTINCT package_path FROM current_boards WHERE package_path IS NOT NULL",
        )? {
            let mut parts = Path::new(&entry).components();
            require(
                matches!(parts.next(), Some(Component::Normal(name)) if name == "packages"),
                "Invalid dashboard package path",
                "INVALID_PATH",
            )?;
            let Some(Component::Normal(package)) = parts.next() else {
                return Err(invalid("missing dashboard package directory"));
            };
            require(
                parts.all(|part| matches!(part, Component::Normal(_))),
                "Invalid dashboard package path",
                "INVALID_PATH",
            )?;
            roots.insert(Path::new("packages").join(package));
        }
        for relative in roots {
            super::dashboard_package::copy(&source.join(&relative), &target.join(&relative))?;
        }
    }
    if boards.is_empty() {
        tx.commit()?;
        return Ok(json!({"kind":"publication","boards":0,"datasets":0,"rows":0}));
    }
    let data = LocalData::new_query_store(&target.join("data"))?;
    let mut row_count = 0_u64;
    let mut dataset_count = 0_u64;
    for id in &boards {
        let (packed, page, generation): (Vec<u8>, Vec<u8>, String) = tx.query_row(
            "SELECT bundle,page,generation FROM current_boards WHERE id=?",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let mut bundle: Value = serde_json::from_slice(&packed)?;
        let mut page: Value = serde_json::from_slice(&page)?;
        let document = &mut bundle["document"];
        let endpoint = format!("read/{generation}");
        if in_place
            && page["dataQueryEndpoint"] == endpoint
            && document["snapshot"]["datasets"]
                .as_object()
                .is_some_and(Map::is_empty)
            && ["datasetRefs", "componentDataRefs"].iter().all(|key| {
                document["snapshot"][key]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .all(|(_, reference)| reference["table"].is_string())
            })
        {
            continue;
        }
        require(
            ["datasetRefs", "componentDataRefs"].iter().all(|key| {
                document["snapshot"][key]
                    .as_object()
                    .is_none_or(Map::is_empty)
            }),
            "Workspaces with external query references cannot be migrated from embedded data",
            "QUERY_MIGRATION_UNSUPPORTED",
        )?;
        let mut query_data = json!({"datasets":{},"components":{}});
        let (datasets, rows) = import_embedded(&data, document, &mut query_data)?;
        dataset_count += datasets;
        row_count += rows;
        clear_component_rows(&mut page);
        set_query_data(document, query_data)?;
        page["snapshot"]
            .as_object_mut()
            .ok_or_else(|| invalid("invalid reader snapshot"))?
            .remove("datasets");
        page.as_object_mut().unwrap().remove("computed");
        page["progressive"] = json!(true);
        page["dataVersion"] = json!(data_version(document)?);
        page["dataQueryEndpoint"] = json!(endpoint);
        tx.execute(
            "UPDATE current_boards SET bundle=?, page=? WHERE id=?",
            params![serde_json::to_vec(&bundle)?, serde_json::to_vec(&page)?, id],
        )?;
    }
    tx.commit()?;
    Ok(
        json!({"kind":"publication","boards":boards.len(),"datasets":dataset_count,"rows":row_count}),
    )
}

fn set_query_data(document: &mut Value, refs: Value) -> Result<()> {
    document["snapshot"]["datasets"] = json!({});
    document["snapshot"]["datasetRefs"] = refs["datasets"].clone();
    document["snapshot"]["componentDataRefs"] = refs["components"].clone();
    document
        .as_object_mut()
        .ok_or_else(|| invalid("invalid stored document"))?
        .remove("computed");
    for (key, reference) in refs["components"].as_object().unwrap() {
        document["manifest"]["components"][key]["config"]["rowsRef"] = reference["version"].clone();
        document["manifest"]["components"][key]["config"]["rows"] = json!([]);
    }
    Ok(())
}

fn clear_component_rows(document: &mut Value) {
    for (_, component) in document["manifest"]["components"]
        .as_object_mut()
        .into_iter()
        .flatten()
    {
        if component["kind"] == "legacy" && component["family"] == "table" {
            if let Some(config) = component["config"].as_object_mut() {
                config.remove("rows");
                config.remove("rowsRef");
            }
        }
    }
}

fn import_embedded(data: &LocalData, document: &mut Value, refs: &mut Value) -> Result<(u64, u64)> {
    let mut datasets = 0;
    let mut rows = 0;
    for (key, source) in document["snapshot"]["datasets"]
        .as_object()
        .into_iter()
        .flatten()
    {
        let reference = import_array(
            data,
            source,
            &document["manifest"]["datasets"][key]["fields"],
        )?;
        rows += reference["rowCount"].as_u64().unwrap();
        datasets += 1;
        refs["datasets"][key] = reference;
    }
    for (key, component) in document["manifest"]["components"]
        .as_object()
        .into_iter()
        .flatten()
    {
        if component["kind"] != "legacy" || component["family"] != "table" {
            continue;
        }
        if let Some(source) = component["config"]["rows"]
            .as_array()
            .filter(|rows| !rows.is_empty())
        {
            let definitions = inferred_fields(source)?;
            let reference = import_array(data, &component["config"]["rows"], &definitions)?;
            rows += reference["rowCount"].as_u64().unwrap();
            datasets += 1;
            refs["components"][key] = reference;
        }
    }
    clear_component_rows(document);
    Ok((datasets, rows))
}

fn import_array(data: &LocalData, rows: &Value, definitions: &Value) -> Result<Value> {
    let rows = rows
        .as_array()
        .ok_or_else(|| invalid("invalid stored rows"))?;
    data.import_rows(rows, definitions)
}

fn import_sqlite_rows(
    data: &LocalData,
    db: &Connection,
    table: &str,
    reference: &Value,
) -> Result<Value> {
    let definitions = fields(&reference["fields"])?;
    let base_order = definitions.keys().map(String::as_str);
    let ordered_keys: Vec<_> = if let Some(order) = reference["fieldOrder"].as_array() {
        order
            .iter()
            .map(|key| key.as_str().ok_or_else(|| invalid("invalid field order")))
            .collect::<Result<_>>()?
    } else {
        base_order.collect()
    };
    let ordered_fields: Map<String, Value> = ordered_keys
        .iter()
        .map(|key| {
            let kind = definitions
                .get(*key)
                .ok_or_else(|| invalid("unknown field in field order"))?;
            Ok(((*key).to_owned(), kind.clone()))
        })
        .collect::<Result<_>>()?;
    if ordered_fields.len() != definitions.len() || ordered_keys.len() != definitions.len() {
        return Err(invalid("field order does not match field definitions"));
    }
    let columns = (0..ordered_keys.len())
        .map(|index| format!("c{index}"))
        .collect::<Vec<_>>()
        .join(",");
    let mut statement = db.prepare(&format!(
        "SELECT {columns},_missing FROM {table} ORDER BY rowid"
    ))?;
    let mut rows = statement.query([])?;
    let input = std::iter::from_fn(|| {
        rows.next().transpose().map(|row| {
            let row = row?;
            let mask: Option<String> = row.get(ordered_keys.len())?;
            let missing: Vec<String> = mask
                .map(|mask| serde_json::from_str(&mask))
                .transpose()?
                .unwrap_or_default();
            let mut value = Map::new();
            for (index, key) in ordered_keys.iter().enumerate() {
                if missing.iter().any(|missing| missing == *key) {
                    continue;
                }
                let value_ref = row.get_ref(index)?;
                let scalar = match value_ref {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(integer) if definitions[*key]["type"] == "boolean" => {
                        if !matches!(integer, 0 | 1) {
                            return Err(invalid("invalid legacy boolean"));
                        }
                        json!(integer == 1)
                    }
                    ValueRef::Integer(integer) => json!(integer),
                    ValueRef::Real(float) if float.is_finite() => json!(float),
                    ValueRef::Text(text) => json!(std::str::from_utf8(text)
                        .map_err(|_| invalid("invalid UTF-8 in legacy data"))?),
                    _ => return Err(invalid("unsupported legacy column value")),
                };
                value.insert((*key).to_owned(), scalar);
            }
            Ok(Value::Object(value))
        })
    });
    let imported = data.import_iter(input, &Value::Object(ordered_fields))?;
    let count = imported["rowCount"].as_u64().unwrap();
    if reference["rowCount"].as_u64() != Some(count) {
        return Err(invalid("legacy row count differs from dataset metadata"));
    }
    Ok(imported)
}

fn invalid(message: &str) -> Error {
    Error::new("INVALID_LEGACY_DATA", message)
}
