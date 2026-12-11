//! Read local project metadata without starting a query runtime.
use super::{
    data::local_reference,
    error::{require, Result},
    live_data, model, project_store, publication, validation,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

const DATA_CATALOG: &str = "data/data.sqlite3";

#[derive(Default)]
struct Audit {
    findings: Vec<Value>,
    files: usize,
    pages: usize,
}

impl Audit {
    fn file(&mut self, severity: &str, code: &str, path: &Path, message: &str) -> &mut Value {
        self.findings.push(json!({"severity":severity,"code":code,"path":path.to_string_lossy(),"message":message}));
        self.findings.last_mut().unwrap()
    }

    fn data(&mut self, severity: &str, code: &str, page_id: &str, location: &str, message: &str) {
        self.findings.push(json!({
            "severity": severity,
            "code": code,
            "path": format!("pages/{page_id}/page.json"),
            "pageId": page_id,
            "location": location,
            "message": message
        }));
    }
}

pub(super) fn audit(project: &Path) -> Result<Value> {
    let root = project.canonicalize()?;
    publication::check_draft_path(&root)?;
    match project_store::detect_format(&root) {
        project_store::ProjectFormat::Standard => {}
        project_store::ProjectFormat::Empty => {
            require(
                false,
                "请选择包含标准 charts-project.json 与 pages/ 的作者项目目录",
                "PROJECT_REQUIRED",
            )?;
        }
        project_store::ProjectFormat::Invalid(msg) => {
            return Err(super::error::Error::new("INVALID_PROJECT_FORMAT", msg));
        }
    }
    let mut report = Audit::default();
    scan_files(&root, &mut report)?;
    audit_project_tree(&root, &mut report)?;
    report.findings.sort_by_cached_key(Value::to_string);
    let errors = report
        .findings
        .iter()
        .filter(|item| item["severity"] == "error")
        .count();
    let review = report.findings.len() - errors;
    Ok(json!({
        "projectRoot": root.to_string_lossy(),
        "status": if errors > 0 { "issues" } else if review > 0 { "review" } else { "clear" },
        "filesChecked": report.files,
        "pagesChecked": report.pages,
        "errors": errors,
        "review": review,
        "findings": report.findings
    }))
}

fn scan_files(root: &Path, report: &mut Audit) -> Result<()> {
    let mut batches = vec![PathBuf::new()];
    while let Some(directory) = batches.pop() {
        let entries = match fs::read_dir(root.join(&directory)) {
            Ok(entries) => entries,
            Err(error) if directory.as_os_str().is_empty() => return Err(error.into()),
            Err(_) => {
                report.file(
                    "review",
                    "DIRECTORY_UNREADABLE",
                    &directory,
                    "无法读取目录中的文件。",
                );
                continue;
            }
        };
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name();
            let relative = directory.join(&name);
            let kind = entry.file_type()?;
            if kind.is_dir() {
                if name != ".git" && name != "node_modules" {
                    batches.push(relative);
                }
                continue;
            }
            report.files += 1;
            if kind.is_symlink() {
                match entry.path().canonicalize() {
                    Ok(target) if !target.starts_with(root) => {
                        report.file(
                            "error",
                            "LINK_OUTSIDE_PROJECT",
                            &relative,
                            "链接指向作者项目外部。请核对文件归属。",
                        );
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {
                        report.file("error", "BROKEN_LINK", &relative, "链接目标不存在。");
                    }
                    Err(_) => {
                        report.file("review", "LINK_UNREADABLE", &relative, "无法核对链接目标。");
                    }
                    _ => {}
                }
            } else if !kind.is_file() {
                report.file("error", "SPECIAL_FILE", &relative, "此路径不是常规文件。");
            }
        }
    }
    Ok(())
}

fn audit_project_tree(root: &Path, report: &mut Audit) -> Result<()> {
    let manifest = project_store::read_manifest(root)?;
    if let Some(collector) = &manifest.collector {
        match project_store::resolve_collector_files(root, collector) {
            Ok(files) => {
                for (rel, _) in files {
                    if credential_name(Path::new(&rel)) {
                        report.file(
                            "review",
                            "CREDENTIAL_FILE_IN_COLLECTOR",
                            Path::new(&rel),
                            "采集声明包含疑似凭据文件，请改用运行环境变量传入凭据。",
                        );
                    }
                }
            }
            Err(err) => {
                report.file(
                    "error",
                    "INVALID_COLLECTOR_CONFIG",
                    Path::new("charts-project.json"),
                    &err.message,
                );
            }
        }
    }

    let catalog = read_catalog(root, DATA_CATALOG, report);
    let mut aliases = None;
    for entry in &manifest.pages {
        report.pages += 1;
        let doc = match project_store::read_page(root, &entry.id) {
            Ok(d) => d,
            Err(err) => {
                report.data(
                    "error",
                    "INVALID_PAGE_DOCUMENT",
                    &entry.id,
                    "page.json",
                    &err.message,
                );
                continue;
            }
        };
        if let Err(err) = project_store::validate_declared_page_references(root, &entry.id, &doc) {
            report.data(
                "error",
                "INVALID_PAGE_REFERENCE",
                &entry.id,
                "references",
                &err.message,
            );
        } else {
            for rel in project_store::declared_page_references(&doc) {
                if credential_name(Path::new(&rel)) {
                    report.file(
                        "review",
                        "CREDENTIAL_FILE_IN_PAGE",
                        &PathBuf::from(format!("pages/{}/{rel}", entry.id)),
                        "页面声明引用了疑似凭据文件。",
                    );
                }
            }
        }
        audit_dataset_sources(&doc, &entry.id, &mut aliases, report);
        for group in ["datasetRefs", "componentDataRefs"] {
            for (id, reference) in doc["snapshot"][group].as_object().into_iter().flatten() {
                let location = format!("snapshot.{group}.{id}");
                let Some(version) = reference["version"]
                    .as_str()
                    .filter(|value| validation::is_lower_hex(value, 64))
                else {
                    report.data(
                        "error",
                        "INVALID_DATA_REFERENCE",
                        &entry.id,
                        &location,
                        "数据引用缺少有效的不可变版本。",
                    );
                    continue;
                };
                let registered = catalog
                    .as_ref()
                    .map(|db| local_reference(db, version))
                    .transpose();
                match registered {
                    Ok(Some(Some(found))) if &found == reference => {}
                    Ok(Some(Some(_))) => report.data(
                        "error",
                        "DATA_REFERENCE_MISMATCH",
                        &entry.id,
                        &location,
                        "数据引用与已登记的版本不一致。",
                    ),
                    Ok(Some(None)) => report.data(
                        "error",
                        "DATA_VERSION_NOT_REGISTERED",
                        &entry.id,
                        &location,
                        "本地数据目录没有登记该版本。请通过正式导入入口恢复。",
                    ),
                    Ok(None) | Err(_) => report.data(
                        "review",
                        "DATA_CATALOG_UNREADABLE",
                        &entry.id,
                        &location,
                        "无法核对数据版本目录。",
                    ),
                }
            }
        }
    }
    Ok(())
}

fn credential_name(file: &Path) -> bool {
    let name = file
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    name == ".env"
        || (name.starts_with(".env.")
            && ![".env.example", ".env.sample", ".env.template"].contains(&name.as_str()))
        || file
            .extension()
            .is_some_and(|ext| matches!(ext.to_str(), Some("pem" | "key" | "p12" | "pfx")))
}

fn read_catalog(root: &Path, name: &str, report: &mut Audit) -> Option<Connection> {
    let relative = Path::new(name);
    let resolved = match root.join(relative).canonicalize() {
        Ok(path) if path.starts_with(root) && path.is_file() => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        _ => {
            report.file(
                "error",
                "INVALID_PROJECT_METADATA_PATH",
                relative,
                "项目元数据必须是项目内的常规文件。",
            );
            return None;
        }
    };
    let connection = Connection::open_with_flags(resolved, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .and_then(|db| {
            db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF")?;
            Ok(db)
        });
    match connection {
        Ok(db) => Some(db),
        Err(_) => {
            report.file(
                "error",
                "PROJECT_METADATA_UNREADABLE",
                relative,
                "无法读取项目元数据。",
            );
            None
        }
    }
}

fn audit_dataset_sources(
    doc: &Value,
    board: &str,
    aliases: &mut Option<Result<Value>>,
    report: &mut Audit,
) {
    let manifest = &doc["manifest"];
    let Some(datasets) = manifest["datasets"].as_object() else {
        report.data(
            "error",
            "INVALID_DATASET_DECLARATIONS",
            board,
            "manifest.datasets",
            "看板的数据集声明无效。",
        );
        return;
    };
    for (id, dataset) in datasets {
        let location = format!("manifest.datasets.{id}.sourceId");
        let source = dataset["sourceId"]
            .as_str()
            .and_then(|id| manifest["sources"].get(id))
            .unwrap_or(&Value::Null);
        let query = &source["query"];
        match source["kind"].as_str() {
            Some("query")
                if ["sql", "id", "executedAt", "engine"].iter().any(|name| {
                    query[*name]
                        .as_str()
                        .is_none_or(|value| value.trim().is_empty())
                }) =>
            {
                report.data(
                    "error",
                    "QUERY_PROVENANCE_INCOMPLETE",
                    board,
                    &location,
                    "查询来源缺少执行记录或查询声明。",
                )
            }
            Some("file" | "query") => {}
            Some("declared") => report.data(
                "review",
                "SOURCE_DECLARATION_ONLY",
                board,
                &location,
                "只有来源声明。请补核原始文件、查询记录或授权来源。",
            ),
            Some("fixture") if doc["snapshot"]["status"] != "fixture" => report.data(
                "review",
                "FIXTURE_IN_NON_FIXTURE_DASHBOARD",
                board,
                &location,
                "看板引用示例数据，当前状态未标为 fixture。",
            ),
            Some("fixture") => {}
            _ => report.data(
                "error",
                "SOURCE_NOT_DECLARED",
                board,
                &location,
                "数据集缺少可识别的正式来源声明。",
            ),
        }
        if doc["snapshot"]["datasets"][id]
            .as_array()
            .is_some_and(|rows| !rows.is_empty())
        {
            report.data(
                "review",
                "UNVERSIONED_SNAPSHOT_ROWS",
                board,
                &format!("snapshot.datasets.{id}"),
                "该数据仍内嵌在快照中。请核对来源，并通过正式导入入口登记版本。",
            );
        }
        if dataset["mode"] == "live" {
            if source["kind"] != "query"
                || !model::SQL_SOURCE_ENGINES
                    .contains(&query["engine"].as_str().unwrap_or_default())
                || query["connection"]
                    .as_str()
                    .is_none_or(|value| value.trim().is_empty())
            {
                report.data(
                    "error",
                    "INVALID_LIVE_SOURCE_DECLARATION",
                    board,
                    &location,
                    "实时数据必须使用支持的查询引擎和已登记连接别名。",
                );
                continue;
            }
            match aliases.get_or_insert_with(live_data::source_aliases) {
                Ok(config) if config.is_object() => {
                    if live_data::registered_connection(config, query).is_err() {
                        report.data(
                            "error",
                            "LIVE_SOURCE_NOT_REGISTERED",
                            board,
                            &location,
                            "实时连接别名未登记，或登记的引擎不一致。",
                        );
                    }
                }
                _ => report.data(
                    "review",
                    "LIVE_SOURCE_REGISTRY_UNAVAILABLE",
                    board,
                    &location,
                    "当前环境无法读取 CHARTS_LIVE_SOURCES，实时来源待核实。",
                ),
            }
        }
    }
}
