//! Move the current pages of an offline publication workspace into portable packages.
use super::{
    dashboard_package,
    data::LocalData,
    duck_data::DuckData,
    error::{require, Error, Result},
    publication::{publication_tables, Bundle, MARKER},
};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde_json::{json, Map, Value};
use std::{
    collections::BTreeSet,
    fs::{self, File},
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const INDEX: &str = "current.sqlite3";
const PACKAGES: &str = "packages";
const SHARED_DATABASE: &str = "data/data.duckdb";
const LEGACY_GUIDANCE: &str =
    "Run migrate-query-data publication ROOT before migrating embedded data to packages.";

pub(super) fn migrate(root: &Path, apply: bool) -> Result<Value> {
    let root = root.canonicalize()?;
    require_directory(&root)?;
    require_file(&root.join(MARKER))?;
    require(
        !root
            .ancestors()
            .any(|p| p.join("charts-project.json").exists()),
        "The publication workspace must be outside the authoring project",
        "INVALID_PATH",
    )?;
    let index = root.join(INDEX);
    require_file(&index)?;
    let package_root = root.join(PACKAGES);
    let packages_exist = directory_exists(&package_root)?;
    let _lock = if apply {
        Some(lock_workspace(&root)?)
    } else {
        None
    };

    let snapshot = if apply { None } else { snapshot_wal(&index)? };
    let mut db = if apply {
        Connection::open_with_flags(&index, OpenFlags::SQLITE_OPEN_READ_WRITE)?
    } else {
        let readable = snapshot
            .as_ref()
            .map_or(index, |snapshot| snapshot.path().join(INDEX));
        Connection::open_with_flags(readable, OpenFlags::SQLITE_OPEN_READ_ONLY)?
    };
    let tx = db.transaction_with_behavior(if apply {
        TransactionBehavior::Immediate
    } else {
        TransactionBehavior::Deferred
    })?;
    let has_package_path = has_package_path(&tx)?;

    let mut pages = Vec::new();
    let mut new_package_root = None;
    let mut staged = Vec::new();
    let mut already_migrated = 0;
    let mut pending = 0;
    let mut unconverted = 0;
    let mut source_tables = None;
    let mut source_data = None;
    let mut empty_data = None;
    {
        let mut stmt = tx.prepare(if has_package_path {
            "SELECT id,generation,bundle,page,package_path FROM current_boards ORDER BY id"
        } else {
            "SELECT id,generation,bundle,page,NULL FROM current_boards ORDER BY id"
        })?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let generation: String = row.get(1)?;
            let current_path: Option<String> = row.get(4)?;
            let mut receipt = json!({"id":id, "generation":generation});
            if let Some(path) = current_path {
                receipt["oldPath"] = json!(path);
                match check_existing_package(&root, &id, &path) {
                    Ok(()) => {
                        already_migrated += 1;
                        receipt["status"] = json!("already-migrated");
                        receipt["newPath"] = json!(path);
                    }
                    Err(error) => {
                        unconverted += 1;
                        record_unconverted(&mut receipt, &error);
                    }
                }
            } else {
                receipt["oldPath"] = json!(INDEX);
                let bundle: Vec<u8> = row.get(2)?;
                let page: Vec<u8> = row.get(3)?;
                match plan_page(&root, &id, &generation, &bundle, &page, &mut source_tables) {
                    Ok((bundle, tables)) => {
                        let name = Uuid::new_v4().simple().to_string();
                        let relative = format!("{PACKAGES}/{name}");
                        pending += 1;
                        if tables != 0 {
                            receipt["oldPath"] = json!(SHARED_DATABASE);
                        }
                        receipt["newPath"] = json!(relative);
                        receipt["tables"] = json!(tables);
                        receipt["status"] = json!(if apply { "migrated" } else { "planned" });
                        if apply {
                            if !packages_exist && new_package_root.is_none() {
                                new_package_root = Some(
                                    tempfile::Builder::new()
                                        .prefix(PACKAGES)
                                        .rand_bytes(0)
                                        .tempdir_in(&root)?,
                                );
                            }
                            let directory = tempfile::Builder::new()
                                .prefix(&name)
                                .rand_bytes(0)
                                .tempdir_in(&package_root)?;
                            let data = if tables == 0 {
                                get_data(&mut empty_data, || LocalData::new(None))?
                            } else {
                                get_data(&mut source_data, || {
                                    LocalData::new_query_store(&root.join("data"))
                                })?
                            };
                            dashboard_package::write(directory.path(), &bundle, data).map_err(
                                |error| {
                                    Error::new(error.code, format!("Page {id}: {}", error.message))
                                },
                            )?;
                            staged.push((id, generation, relative, directory));
                        }
                    }
                    Err(error) => {
                        unconverted += 1;
                        if error.code == "LEGACY_QUERY_DATA" {
                            receipt["nextStep"] = json!(LEGACY_GUIDANCE);
                        }
                        if error.code == "SHARED_QUERY_DATA_UNAVAILABLE" {
                            receipt["oldPath"] = json!(SHARED_DATABASE);
                        }
                        record_unconverted(&mut receipt, &error);
                    }
                }
            }
            pages.push(receipt);
        }
    }

    if apply && !has_package_path {
        tx.execute_batch("ALTER TABLE current_boards ADD COLUMN package_path TEXT")?;
    }
    for (id, generation, relative, _) in &staged {
        let changed = tx.execute(
            "UPDATE current_boards SET package_path=? WHERE id=? AND generation=? AND package_path IS NULL",
            params![relative, id, generation],
        )?;
        require(
            changed == 1,
            format!("Page {id} changed during migration"),
            "PUBLICATION_CHANGED",
        )?;
    }
    tx.commit()?;
    if let Some(directory) = new_package_root {
        let _ = directory.keep();
    }
    for (_, _, _, directory) in staged {
        let _ = directory.keep();
    }

    Ok(json!({
        "workspaceRoot": root,
        "applied": apply,
        "boards": pages.len(),
        "planned": if apply { 0 } else { pending },
        "migrated": if apply { pending } else { 0 },
        "alreadyMigrated": already_migrated,
        "unconverted": unconverted,
        "pages": pages,
    }))
}

pub(super) fn has_package_path(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('current_boards') WHERE name='package_path')",
        [],
        |row| row.get(0),
    )?)
}

pub(super) fn snapshot_wal(index: &Path) -> Result<Option<tempfile::TempDir>> {
    let mut header = [0; 20];
    File::open(index)?.read_exact(&mut header)?;
    // SQLite marks WAL mode in header bytes 18 and 19. A read-only
    // connection may still create shared-memory files beside a WAL database.
    if header[18..20] != [2, 2] {
        return Ok(None);
    }

    let snapshot = tempfile::tempdir()?;
    fs::copy(index, snapshot.path().join(index.file_name().unwrap()))?;
    let wal = index.with_extension("sqlite3-wal");
    if wal.try_exists()? {
        require_file(&wal)?;
        fs::copy(&wal, snapshot.path().join(wal.file_name().unwrap()))?;
    }
    Ok(Some(snapshot))
}

fn get_data(
    slot: &mut Option<LocalData>,
    open: impl FnOnce() -> Result<LocalData>,
) -> Result<&LocalData> {
    if slot.is_none() {
        *slot = Some(open()?);
    }
    Ok(slot.as_ref().expect("query store opened"))
}

fn plan_page(
    root: &Path,
    id: &str,
    generation: &str,
    bundle: &[u8],
    page: &[u8],
    source_tables: &mut Option<Result<BTreeSet<String>>>,
) -> Result<(Bundle, usize)> {
    let bundle: Bundle = serde_json::from_slice(bundle)?;
    let page: Value = serde_json::from_slice(page)?;
    let doc = &bundle.document;
    let snapshot = &doc["snapshot"];
    let refs = ["datasetRefs", "componentDataRefs"];
    let embedded = snapshot["datasets"]
        .as_object()
        .is_some_and(|datasets| !datasets.is_empty())
        || doc["manifest"]["components"]
            .as_object()
            .into_iter()
            .flatten()
            .any(|(_, component)| {
                component["kind"] == "legacy"
                    && component["family"] == "table"
                    && component["config"]["rows"]
                        .as_array()
                        .is_some_and(|rows| !rows.is_empty())
            });
    let references = || {
        refs.iter()
            .flat_map(|key| snapshot[key].as_object().into_iter().flatten())
            .map(|(_, reference)| reference)
    };
    let has_query_endpoint = page["dataQueryEndpoint"] == format!("read/{generation}");
    if embedded || !has_query_endpoint {
        require(
            references().next().is_none(),
            "The page has external query references alongside legacy data or a mismatched query endpoint",
            "QUERY_MIGRATION_UNSUPPORTED",
        )?;
        return Err(Error::new(
            "LEGACY_QUERY_DATA",
            "The page requires embedded query data migration",
        ));
    }
    require(
        references().all(|reference| reference["table"].is_string()),
        "The page has query references that do not identify a DuckDB table",
        "QUERY_MIGRATION_UNSUPPORTED",
    )?;
    require(
        snapshot["datasets"].as_object().is_some_and(Map::is_empty)
            && refs
                .iter()
                .all(|key| snapshot.get(key).is_none_or(Value::is_object)),
        "The bundle has an invalid query snapshot",
        "INVALID_DOCUMENT",
    )?;
    super::model::validate(doc)?;
    require(
        bundle.key()? == id,
        "Publication page identity mismatch",
        "INVALID_DOCUMENT",
    )?;
    let tables = publication_tables(std::slice::from_ref(&bundle))?;
    if !tables.is_empty() {
        let existing = source_tables.get_or_insert_with(|| shared_tables(root));
        let existing = existing.as_ref().map_err(|error| error.clone())?;
        for table in tables.keys() {
            require(
                existing.contains(table),
                format!("Shared DuckDB is missing table {table}"),
                "SHARED_QUERY_DATA_UNAVAILABLE",
            )?;
        }
    }
    Ok((bundle, tables.len()))
}

fn shared_tables(root: &Path) -> Result<BTreeSet<String>> {
    let read = || -> Result<BTreeSet<String>> {
        require_directory(&root.join("data"))?;
        require_file(&root.join("data/data.sqlite3"))?;
        let database = root.join(SHARED_DATABASE);
        require_file(&database)?;
        DuckData::open_read_only(&database)?.read(|db| {
            let mut stmt = db.prepare(
                "SELECT table_name FROM system.main.duckdb_tables() WHERE NOT internal AND schema_name='main'",
            )?;
            let rows = stmt.query_map([], |row| row.get(0))?;
            Ok(rows.collect::<duckdb::Result<_>>()?)
        })
    };
    read().map_err(|error| Error::new("SHARED_QUERY_DATA_UNAVAILABLE", error.message))
}

fn record_unconverted(receipt: &mut Value, error: &Error) {
    receipt["status"] = json!("unconverted");
    receipt["code"] = json!(error.code);
    receipt["reason"] = json!(error.message);
}

fn check_existing_package(root: &Path, id: &str, path: &str) -> Result<()> {
    let parts: Vec<_> = path.split('/').collect();
    require(
        parts.len() >= 2
            && parts[0] == PACKAGES
            && !path.contains(['\\', ':', '\0'])
            && parts.iter().all(|part| !matches!(*part, "" | "." | "..")),
        "Invalid package path in current_boards",
        "INVALID_PATH",
    )?;
    let mut directory = PathBuf::from(root);
    for part in parts {
        directory.push(part);
        require_directory(&directory)?;
    }
    let bundle = dashboard_package::load(&directory)?;
    require(
        bundle.key()? == id,
        "Publication page identity mismatch",
        "INVALID_DOCUMENT",
    )
}

fn require_file(path: &Path) -> Result<()> {
    require(
        fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file()),
        format!("Expected a regular file at {}", path.display()),
        "INVALID_PATH",
    )
}

fn require_directory(path: &Path) -> Result<()> {
    require(
        directory_exists(path)?,
        format!("Expected a directory at {}", path.display()),
        "INVALID_PATH",
    )
}

fn directory_exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            require(
                metadata.is_dir(),
                format!("Invalid directory {}", path.display()),
                "INVALID_PATH",
            )?;
            Ok(true)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn lock_workspace(root: &Path) -> Result<File> {
    let path = root.join("service.lock");
    let lock = match fs::symlink_metadata(&path) {
        Ok(_) => {
            require_file(&path)?;
            File::options().write(true).open(path)?
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            File::options().write(true).create_new(true).open(path)?
        }
        Err(error) => return Err(error.into()),
    };
    lock.try_lock().map_err(|_| {
        Error::new(
            "WORKSPACE_BUSY",
            "Stop the publication service before applying the migration",
        )
    })?;
    Ok(lock)
}
