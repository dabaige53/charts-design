//! Check the packages referenced by the author or publication index.
use super::{
    dashboard_package,
    dashboard_package_migration::inventory,
    error::{require, Error, Result},
    publication::{check_draft_path, publication_key, MARKER},
    publication_package_migration::{has_package_path, snapshot_wal},
    validation::is_lower_hex,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

const AUTHOR_INDEX: &str = "dashboards/dashboards.sqlite3";
const PUBLICATION_INDEX: &str = "current.sqlite3";
const AUTHOR_MIGRATION: &str = "Preview migrate-dashboard-packages --project-root ROOT, then use --apply after resolving any missing source data.";
const PUBLICATION_MIGRATION: &str = "Preview migrate-publication-packages --path ROOT. For embedded legacy data, run migrate-query-data publication ROOT first. Apply package migration with the publication service stopped.";
const AUTHOR_REPAIR: &str = "Restore the complete package for this Page and revision from a verified copy, or rebuild it from the author project's saved data. Keep the Page ID and revision from the index.";
const PUBLICATION_REPAIR: &str = "Check the corresponding author package, then preview and republish with the original share name. Alternatively, restore the complete active package from a verified workspace backup. Keep the workspace index and reader links.";

pub(super) fn author(root: &Path) -> Result<Value> {
    let root = root.canonicalize()?;
    check_draft_path(&root)?;
    let index = checked_path(&root, &["dashboards", "dashboards.sqlite3"], false)?;
    let pages = read_index(&index, inventory)?;
    let mut findings = Vec::new();
    for page in &pages {
        let id = page["dashboardId"]
            .as_str()
            .expect("inventory dashboard ID");
        let revision = page["revision"].as_i64().expect("inventory revision");
        let Some(path) = page["packageDirectory"].as_str() else {
            findings.push(finding(
                id,
                AUTHOR_INDEX,
                missing_registration(),
                AUTHOR_MIGRATION,
            ));
            continue;
        };
        let checked = (|| {
            let parts: Vec<_> = path.split('/').collect();
            let prefix = format!("current-r{revision}-");
            require(
                matches!(parts.as_slice(), ["dashboards", board, "packages", name]
                    if *board == id && name.strip_prefix(&prefix).is_some_and(|suffix| !suffix.is_empty())),
                "Expected dashboards/<page-id>/packages/current-r<revision>-<id>",
                "INVALID_PATH",
            )?;
            let path = checked_path(&root, &parts, true)?;
            let report = dashboard_package::inspect(&path)?;
            require(
                report["pageId"] == id && report["revision"] == revision,
                "Package Page ID or revision does not match the author index",
                "INVALID_DOCUMENT",
            )
        })();
        if let Err(error) = checked {
            findings.push(finding(id, path, error, AUTHOR_REPAIR));
        }
    }
    Ok(report("author", &root, pages.len(), findings))
}

pub(super) fn publication(root: &Path) -> Result<Value> {
    let root = root.canonicalize()?;
    checked_path(&root, &[MARKER], false)?;
    let index = checked_path(&root, &[PUBLICATION_INDEX], false)?;
    let pages = read_index(&index, |db| {
        let mut statement = db.prepare(if has_package_path(db)? {
            "SELECT id, package_path FROM current_boards ORDER BY id"
        } else {
            "SELECT id, NULL FROM current_boards ORDER BY id"
        })?;
        let rows = statement.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    let mut findings = Vec::new();
    let mut checked_packages = BTreeMap::new();
    for (id, path) in &pages {
        let Some(path) = path.as_deref() else {
            findings.push(finding(
                id,
                PUBLICATION_INDEX,
                missing_registration(),
                PUBLICATION_MIGRATION,
            ));
            continue;
        };
        if let Err(error) = verify_publication(&root, id, path, &mut checked_packages) {
            findings.push(finding(id, path, error, PUBLICATION_REPAIR));
        }
    }
    Ok(report("publication", &root, pages.len(), findings))
}

fn verify_publication(
    root: &Path,
    id: &str,
    path: &str,
    checked_packages: &mut BTreeMap<PathBuf, Result<Value>>,
) -> Result<()> {
    let parts: Vec<_> = path.split('/').collect();
    let page = match parts.as_slice() {
        ["packages", name] if is_lower_hex(name, 32) => None,
        ["packages", name, "pages", page] if is_lower_hex(name, 32) => Some(*page),
        _ => {
            return Err(Error::new(
                "INVALID_PATH",
                "Expected packages/<package-id> or packages/<package-id>/pages/<page-id>",
            ))
        }
    };
    let directory = checked_path(root, &parts[..2], true)?;
    let report = checked_packages
        .entry(directory)
        .or_insert_with_key(|path| dashboard_package::inspect(path))
        .as_ref()
        .map_err(|error| error.clone())?;
    let page = match page {
        Some(page)
            if report["pages"]
                .as_array()
                .is_some_and(|pages| pages.iter().any(|item| item == page)) =>
        {
            Some(page)
        }
        Some(_) => None,
        None => report["pageId"].as_str(),
    };
    let origin = report["origin"].as_str().expect("verified package origin");
    require(
        page.map(|page| publication_key(origin, page))
            .transpose()?
            .as_deref()
            == Some(id),
        "Package Page ID does not match the publication index or group manifest",
        "INVALID_DOCUMENT",
    )
}

fn read_index<T>(index: &Path, read: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    let snapshot = snapshot_wal(index)?;
    let path = snapshot.as_ref().map_or_else(
        || index.to_owned(),
        |copy| copy.path().join(index.file_name().unwrap()),
    );
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    let result = read(&tx)?;
    tx.commit()?;
    Ok(result)
}

fn checked_path(root: &Path, parts: &[&str], directory: bool) -> Result<PathBuf> {
    let mut path = root.to_owned();
    for (index, part) in parts.iter().enumerate() {
        require(
            !matches!(*part, "" | "." | "..") && !part.contains(['\\', ':', '\0']),
            "Package path must stay inside its environment",
            "INVALID_PATH",
        )?;
        path.push(part);
        let metadata = fs::symlink_metadata(&path)?;
        let expected_dir = directory || index + 1 < parts.len();
        require(
            if expected_dir {
                metadata.is_dir()
            } else {
                metadata.is_file()
            },
            format!(
                "Expected a {} at {}",
                if expected_dir {
                    "directory"
                } else {
                    "regular file"
                },
                path.display()
            ),
            "INVALID_PATH",
        )?;
    }
    Ok(path)
}

fn missing_registration() -> Error {
    Error::new(
        "PACKAGE_NOT_REGISTERED",
        "The current Page has no package registered in the index",
    )
}

fn finding(id: &str, path: &str, error: Error, repair: &str) -> Value {
    json!({"pageId": id, "path": path, "code": error.code, "reason": error.message, "repair": repair})
}

fn report(kind: &str, root: &Path, checked_pages: usize, findings: Vec<Value>) -> Value {
    json!({
        "ok": findings.is_empty(),
        "environment": kind,
        "root": root,
        "checkedPages": checked_pages,
        "findings": findings,
    })
}
