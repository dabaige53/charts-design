use super::{
    error::{require, Error, Result},
    model,
    publication::check_draft_path,
    store::Store,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{collections::BTreeSet, path::Path};

pub(super) fn migrate_project(
    runtime_root: &Path,
    project_root: &Path,
    apply: bool,
    available_only: bool,
) -> Result<Value> {
    let project_root = project_root.canonicalize()?;
    check_draft_path(&project_root)?;
    let database = project_root.join("dashboards/dashboards.sqlite3");
    require(
        database.is_file(),
        "This project has no local dashboard database. Use redesign-dashboard-project to inventory its sources.",
        "PROJECT_REQUIRED",
    )?;
    let mut original = Connection::open_with_flags(&database, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let snapshot = original.transaction()?;
    let plans = inventory(&snapshot)?;
    let legacy_data = has_legacy_references(&snapshot)?;
    snapshot.commit()?;
    drop(original);
    if !apply {
        return Ok(json!({
            "projectRoot": project_root, "applied": false,
            "legacyQueryData": legacy_data, "dashboards": plans,
        }));
    }

    require(
        !super::cloud::cloud_enabled()?,
        "Select the local storage backend to migrate this project.",
        "INVALID_CONFIG",
    )?;
    let blocked = if plans.iter().any(|page| page["packageDirectory"].is_null()) {
        super::query_migration::migrate_current_author(&project_root, available_only)?
            ["blockedDocuments"]
            .clone()
    } else {
        json!([])
    };
    let store = Store::new(runtime_root, Some(&project_root))?;
    let mut db = store.connect()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut dashboards = inventory(&tx)?;
    let blocked_rows = blocked
        .as_array()
        .expect("migration blocked document list")
        .iter()
        .map(|row| {
            (
                row["store"].as_str(),
                row["pageId"].as_str(),
                row["revision"].as_i64(),
            )
        })
        .collect::<BTreeSet<_>>();
    let mut staged = Vec::new();
    for dashboard in &mut dashboards {
        let id = dashboard["dashboardId"]
            .as_str()
            .expect("inventory dashboard ID");
        if let Some(path) = dashboard["packageDirectory"].as_str() {
            super::dashboard_package::inspect(&project_root.join(path))?;
            dashboard["status"] = json!("already-migrated");
            continue;
        }
        if blocked_rows.contains(&(Some("boards"), Some(id), dashboard["revision"].as_i64())) {
            dashboard["status"] = json!("source-data-missing");
            continue;
        }
        let (_, serialized) = Store::read_board_document(&tx, id)?
            .ok_or_else(|| Error::new("NOT_FOUND", "Dashboard disappeared during migration"))?;
        let document = store.compact(&serde_json::from_str(&serialized)?)?;
        let package = store
            .stage_dashboard_package(&tx, &document)?
            .expect("local project package");
        let path = package
            .path()
            .strip_prefix(&project_root)
            .expect("package lives inside source project");
        tx.execute(
            "UPDATE boards SET document=? WHERE id=?",
            params![serde_json::to_string(&document)?, id],
        )?;
        dashboard["status"] = json!("migrated");
        dashboard["packageDirectory"] = json!(path);
        staged.push(package);
    }
    tx.commit()?;
    for package in staged {
        Store::keep_dashboard_package(Some(package));
    }
    Ok(json!({
        "projectRoot": project_root, "applied": true,
        "legacyQueryData": legacy_data, "dashboards": dashboards,
        "blockedDocuments": blocked,
    }))
}

fn has_table(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)",
        [name],
        |row| row.get(0),
    )?)
}

pub(super) fn inventory(db: &Connection) -> Result<Vec<Value>> {
    let tracks_packages = has_table(db, "dashboard_packages")?;
    let mut statement = db.prepare(
        "SELECT id,revision,json_extract(document,'$.manifest.title') FROM boards ORDER BY id",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    })?;
    rows.map(|row| {
        let (id, revision, title) = row?;
        model::check_identifier(&id)?;
        let directory: Option<String> = if tracks_packages {
            db.query_row(
                "SELECT directory FROM dashboard_packages WHERE board_id=? AND revision=?",
                params![id, revision],
                |row| row.get(0),
            )
            .optional()?
        } else {
            None
        };
        let directory = directory.map(|path| Path::new("dashboards").join(path));
        Ok(json!({"dashboardId":id,"revision":revision,"title":title,"packageDirectory":directory}))
    })
    .collect()
}

fn has_legacy_references(db: &Connection) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM boards, json_each(document,'$.snapshot') AS snapshot,
                 json_each(CASE WHEN snapshot.key IN ('datasetRefs','componentDataRefs')
                     THEN snapshot.value ELSE '{}' END) AS refs
            WHERE json_type(refs.value,'$.table') IS NOT 'text'
        ) OR EXISTS(SELECT 1 FROM boards, json_each(document,'$.snapshot.datasets'))
          OR EXISTS(SELECT 1 FROM boards, json_each(document,'$.manifest.components') AS component
                    WHERE json_array_length(component.value,'$.config.rows') > 0)",
        [],
        |row| row.get(0),
    )?)
}
