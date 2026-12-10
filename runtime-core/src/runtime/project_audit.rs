//! Read local project metadata without starting a query runtime.
use super::{
    data::local_reference,
    error::{require, Result},
    live_data, model, publication, validation,
};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
};

const DASHBOARDS: &str = "dashboards/dashboards.sqlite3";
const DATA_CATALOG: &str = "data/data.sqlite3";

#[derive(Default)]
struct Audit {
    findings: Vec<Value>,
    files: usize,
    dashboards: usize,
}

impl Audit {
    fn file(&mut self, severity: &str, code: &str, path: &Path, message: &str) -> &mut Value {
        self.findings.push(json!({"severity":severity,"code":code,"path":path.to_string_lossy(),"message":message}));
        self.findings.last_mut().unwrap()
    }

    fn data(&mut self, severity: &str, code: &str, board: &str, location: &str, message: &str) {
        self.findings
            .push(json!({"severity":severity,"code":code,"path":DASHBOARDS,
            "dashboardId":board,"location":location,"message":message}));
    }
}

pub(super) fn audit(project: &Path) -> Result<Value> {
    let root = project.canonicalize()?;
    publication::check_draft_path(&root)?;
    require(
        root.is_dir()
            && ["charts-project.json", DASHBOARDS]
                .iter()
                .any(|name| fs::symlink_metadata(root.join(name)).is_ok()),
        "请选择包含 charts-project.json 或本地看板库的原项目目录",
        "PROJECT_REQUIRED",
    )?;
    let mut report = Audit::default();
    let files = scan_files(&root, &mut report)?;
    audit_publication(&root, files, &mut report);
    audit_dashboards(&root, &mut report)?;
    report.findings.sort_by_cached_key(Value::to_string);
    let errors = report
        .findings
        .iter()
        .filter(|item| item["severity"] == "error")
        .count();
    let review = report.findings.len() - errors;
    Ok(json!({
        "projectRoot":root.to_string_lossy(),
        "status":if errors>0 {"issues"} else if review>0 {"review"} else {"clear"},
        "filesChecked":report.files,"dashboardsChecked":report.dashboards,
        "errors":errors,"review":review,"findings":report.findings
    }))
}

fn scan_files(root: &Path, report: &mut Audit) -> Result<BTreeMap<String, BTreeSet<PathBuf>>> {
    let mut batches = vec![PathBuf::new()];
    let mut publication_files = BTreeMap::<String, BTreeSet<PathBuf>>::new();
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
                    if directory == Path::new("publication") {
                        publication_files
                            .entry(name.to_string_lossy().into_owned())
                            .or_default();
                    }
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
                            "链接指向原项目外部。请核对文件归属。",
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
            if let Ok(path) = relative.strip_prefix("publication") {
                let mut parts = path.components();
                if let Some(board) = parts.next() {
                    let file = parts.as_path();
                    if !file.as_os_str().is_empty() && file != Path::new("publication.json") {
                        publication_files
                            .entry(board.as_os_str().to_string_lossy().into_owned())
                            .or_default()
                            .insert(file.to_path_buf());
                    }
                }
            }
        }
    }
    Ok(publication_files)
}

fn audit_publication(root: &Path, boards: BTreeMap<String, BTreeSet<PathBuf>>, report: &mut Audit) {
    for (board, files) in boards {
        let folder = PathBuf::from("publication").join(&board);
        let config_path = folder.join("publication.json");
        let config =
            model::check_identifier(&board).and_then(|_| publication::draft_config(root, &board));
        let declared = match config {
            Ok((path, config)) => {
                let mut declared = BTreeSet::new();
                for (index, name) in config.files.iter().enumerate() {
                    let location = format!("files[{index}]");
                    if publication::resolve_project_file(&path, name).is_err() {
                        report.file(
                            "error",
                            "INVALID_PUBLICATION_FILE",
                            &config_path,
                            "发布清单有缺失、越界或非常规文件。请检查相对路径。",
                        )["location"] = json!(location);
                    }
                    let file = Path::new(name);
                    if !declared.insert(file.to_owned()) {
                        report.file(
                            "error",
                            "DUPLICATE_PUBLICATION_FILE",
                            &config_path,
                            "发布清单重复声明了同一个文件。",
                        )["location"] = json!(location);
                    }
                    if credential_name(file) {
                        report.file(
                            "review",
                            "CREDENTIAL_FILE_IN_PUBLICATION",
                            &config_path,
                            "发布清单包含疑似凭据文件。请核对并通过发布环境传入凭据。",
                        )["location"] = json!(location);
                    }
                }
                if config
                    .collector
                    .as_ref()
                    .is_some_and(|collector| !declared.contains(Path::new(&collector.entry)))
                {
                    report.file(
                        "error",
                        "COLLECTOR_ENTRY_NOT_LISTED",
                        &config_path,
                        "采集入口未列入 files。",
                    );
                }
                declared
            }
            Err(error) => {
                report.file(
                    "error",
                    "INVALID_PUBLICATION_CONFIG",
                    &config_path,
                    if error.code == "INVALID_PATH" {
                        "发布配置不在项目允许的目录内。"
                    } else {
                        "无法读取发布配置。请核对文件和采集声明。"
                    },
                );
                BTreeSet::new()
            }
        };
        for file in files.difference(&declared) {
            report.file(
                "review",
                "UNLISTED_PUBLICATION_FILE",
                &folder.join(file),
                "文件未列入发布清单。请确认是否为多余文件，或补充正式声明。",
            );
        }
    }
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

fn audit_dashboards(root: &Path, report: &mut Audit) -> Result<()> {
    let Some(db) = read_catalog(root, DASHBOARDS, report) else {
        report.file(
            "review",
            "NO_LOCAL_DASHBOARDS",
            Path::new(DASHBOARDS),
            "未能读取本地看板清单。",
        );
        return Ok(());
    };
    let catalog = read_catalog(root, DATA_CATALOG, report);
    let mut aliases = None;
    let Ok(mut statement) = db.prepare("SELECT id, document FROM boards ORDER BY id") else {
        report.file(
            "error",
            "DASHBOARD_CATALOG_INVALID",
            Path::new(DASHBOARDS),
            "本地看板库缺少可读的项目声明。",
        );
        return Ok(());
    };
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let board: String = row.get(0)?;
        let raw: String = row.get(1)?;
        report.dashboards += 1;
        let Ok(doc) = serde_json::from_str::<Value>(&raw) else {
            report.data(
                "error",
                "INVALID_DASHBOARD_DOCUMENT",
                &board,
                "manifest",
                "无法解析看板声明。",
            );
            continue;
        };
        audit_dataset_sources(&doc, &board, &mut aliases, report);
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
                        &board,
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
                    Ok(Some(Some(entry))) if &entry == reference => {}
                    Ok(Some(Some(_))) => report.data(
                        "error",
                        "DATA_REFERENCE_MISMATCH",
                        &board,
                        &location,
                        "数据引用与已登记的版本不一致。",
                    ),
                    Ok(Some(None)) => report.data(
                        "error",
                        "DATA_VERSION_NOT_REGISTERED",
                        &board,
                        &location,
                        "本地数据目录没有登记该版本。请通过正式导入入口恢复。",
                    ),
                    Ok(None) | Err(_) => report.data(
                        "review",
                        "DATA_CATALOG_UNREADABLE",
                        &board,
                        &location,
                        "无法核对数据版本目录。",
                    ),
                }
            }
        }
    }
    Ok(())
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
                    !query[*name]
                        .as_str()
                        .is_some_and(|value| !value.trim().is_empty())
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
                || !query["connection"]
                    .as_str()
                    .is_some_and(|value| !value.trim().is_empty())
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
