//! Standard author project working tree (`charts-project.json` + `pages/<pageId>/page.json`).
//! One standard author directory maps 1:1 to a single Dashboard (the MCP `projectRoot`).
use super::{
    error::{require, Error, Result},
    model,
    publication_collector::CollectorSpec,
    serialization::{canonical_json, utcnow},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
};

pub const PROJECT_FILE: &str = "charts-project.json";
pub const PAGES_DIR: &str = "pages";
pub const PAGE_FILE: &str = "page.json";
pub const ANNOTATIONS_DB: &str = "annotations.sqlite3";
pub const SCHEMA_VERSION: u32 = 3;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PageEntry {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectCollectorConfig {
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contract: Option<String>,
    pub interpreter: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cron: Option<super::publication_schedule::CronSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<String>,
}

impl ProjectCollectorConfig {
    pub fn to_collector_spec(&self) -> CollectorSpec {
        CollectorSpec {
            entry: self.entry.clone(),
            interpreter: self.interpreter.clone(),
            interval_seconds: self.interval_seconds,
            cron: self.cron.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectPublicationConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub product: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectManifest {
    pub schema_version: u32,
    pub dashboard_id: String,
    pub title: String,
    pub default_page: String,
    pub pages: Vec<PageEntry>,
    #[serde(default = "default_loading")]
    pub loading: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publication: Option<ProjectPublicationConfig>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collector: Option<ProjectCollectorConfig>,
}

pub fn default_loading() -> Value {
    json!({"debounceMs": 150, "maxConcurrent": 4, "pageSize": 50})
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectFormat {
    Empty,
    Standard,
    Invalid(String),
}

pub fn validate_id(id: &str, label: &str) -> Result<()> {
    let valid = !id.is_empty()
        && id.len() <= 80
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    require(
        valid,
        format!("Invalid {label} '{id}': use 1..=80 ASCII letters, digits, '-' or '_'"),
        "INVALID_ARGUMENT",
    )
}

/// Detect whether `project_root` is empty (ready for `dashboard_init`), a valid standard v3 tree,
/// or an unsupported / legacy directory. Never modifies files on disk.
pub fn detect_format(project_root: &Path) -> ProjectFormat {
    if !project_root.exists() {
        return ProjectFormat::Empty;
    }
    if !project_root.is_dir() {
        return ProjectFormat::Invalid(format!(
            "projectRoot '{}' is not a directory",
            project_root.display()
        ));
    }
    if project_root.join("dashboards/dashboards.sqlite3").exists()
        || project_root.join("publication").is_dir()
    {
        return ProjectFormat::Invalid(
            "检测到旧格式作者项目目录（存在 dashboards/dashboards.sqlite3 或 publication/）。新版仅支持标准工作树（charts-project.json + pages/<pageId>/page.json）。".to_owned(),
        );
    }
    let manifest_path = project_root.join(PROJECT_FILE);
    if !manifest_path.exists() {
        // An empty directory (or directory with only .git/.gitignore/scripts/docs/README.md) is ready for init.
        let Ok(entries) = fs::read_dir(project_root) else {
            return ProjectFormat::Invalid("无法读取 projectRoot 目录".to_owned());
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if matches!(
                name.as_ref(),
                ".git"
                    | ".gitignore"
                    | ".DS_Store"
                    | "README.md"
                    | "scripts"
                    | "docs"
                    | "collector"
            ) {
                continue;
            }
            if name == "dashboards" {
                return ProjectFormat::Invalid(
                    "检测到旧目录 dashboards/，不属于标准作者项目工作树。".to_owned(),
                );
            }
        }
        return ProjectFormat::Empty;
    }
    match read_manifest(project_root) {
        Ok(_) => ProjectFormat::Standard,
        Err(err) => ProjectFormat::Invalid(format!(
            "charts-project.json 不符合新版标准工作树格式（schemaVersion=3，须含 dashboardId、defaultPage 和 pages 清单）: {}",
            err.message
        )),
    }
}

pub fn validate_manifest(manifest: &ProjectManifest) -> Result<()> {
    require(
        manifest.schema_version == SCHEMA_VERSION,
        format!(
            "Unsupported charts-project.json schemaVersion {}, expected {SCHEMA_VERSION}",
            manifest.schema_version
        ),
        "INVALID_PROJECT_FORMAT",
    )?;
    validate_id(&manifest.dashboard_id, "dashboardId")?;
    if let Some(palette) = &manifest.palette {
        require(
            super::contract::valid_palette(&json!(palette)),
            "Unknown palette. See chart_declarations.chartPalettes",
            "INVALID_PROJECT_FORMAT",
        )?;
    }
    require(
        !manifest.title.trim().is_empty(),
        "Dashboard title must not be empty",
        "INVALID_PROJECT_FORMAT",
    )?;
    require(
        !manifest.pages.is_empty(),
        "Dashboard must declare at least one page in charts-project.json",
        "INVALID_PROJECT_FORMAT",
    )?;
    let mut ids = BTreeSet::new();
    for page in &manifest.pages {
        validate_id(&page.id, "pageId")?;
        require(
            !page.title.trim().is_empty(),
            format!("Page '{}' title must not be empty", page.id),
            "INVALID_PROJECT_FORMAT",
        )?;
        require(
            ids.insert(page.id.clone()),
            format!("Duplicate pageId '{}' in charts-project.json", page.id),
            "INVALID_PROJECT_FORMAT",
        )?;
    }
    require(
        ids.contains(&manifest.default_page),
        format!(
            "defaultPage '{}' is not listed in pages",
            manifest.default_page
        ),
        "INVALID_PROJECT_FORMAT",
    )?;
    require(
        manifest.loading.is_object(),
        "charts-project.json loading must be a JSON object",
        "INVALID_PROJECT_FORMAT",
    )?;
    if let Some(collector) = &manifest.collector {
        validate_relative_under(&collector.entry, "collector")?;
        if let Some(contract) = &collector.contract {
            validate_relative_under(contract, "collector")?;
        }
        for extra in &collector.files {
            validate_relative_under(extra, "collector")?;
        }
    }
    Ok(())
}

pub fn read_manifest(project_root: &Path) -> Result<ProjectManifest> {
    let path = project_root.join(PROJECT_FILE);
    require(
        path.is_file(),
        "项目缺少 charts-project.json，请先初始化空白 Dashboard。",
        "INVALID_PROJECT_FORMAT",
    )?;
    let bytes = fs::read(&path)?;
    let manifest: ProjectManifest = serde_json::from_slice(&bytes).map_err(|e| {
        Error::new(
            "INVALID_PROJECT_FORMAT",
            format!("无法解析标准 charts-project.json: {e}"),
        )
    })?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

pub fn write_manifest(project_root: &Path, manifest: &ProjectManifest) -> Result<()> {
    validate_manifest(manifest)?;
    let value = serde_json::to_value(manifest)?;
    write_pretty_json(&project_root.join(PROJECT_FILE), &value)
}

pub fn page_dir(project_root: &Path, page_id: &str) -> PathBuf {
    project_root.join(PAGES_DIR).join(page_id)
}

pub fn page_file(project_root: &Path, page_id: &str) -> PathBuf {
    page_dir(project_root, page_id).join(PAGE_FILE)
}

pub fn page_annotations_path(project_root: &Path, page_id: &str) -> PathBuf {
    page_dir(project_root, page_id).join(ANNOTATIONS_DB)
}

/// Atomic file write via temp file + rename.
pub fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("INVALID_PATH", "File needs a parent directory"))?;
    fs::create_dir_all(parent)?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let temp = parent.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o644);
        }
        let mut file = options.open(&temp)?;
        file.write_all(bytes)?;
        file.flush()?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

/// Deterministic pretty JSON write via temp file + rename (clean git diffs, atomic update).
pub fn write_pretty_json(path: &Path, value: &Value) -> Result<()> {
    let mut buf = serde_json::to_vec_pretty(value)?;
    buf.push(b'\n');
    write_atomic_bytes(path, &buf)
}

pub fn document_hash(doc: &Value) -> Result<String> {
    let raw = canonical_json(doc)?;
    Ok(format!("{:x}", Sha256::digest(raw.as_bytes())))
}

/// Initialize a blank standard Dashboard directory.
/// Only creates `charts-project.json` and the initial `pages/<pageId>/page.json`.
pub fn init_dashboard(
    project_root: &Path,
    dashboard_id: &str,
    title: &str,
    initial_page_id: &str,
    initial_page_title: &str,
    view_mode: Option<&str>,
    palette: Option<&str>,
) -> Result<(ProjectManifest, Value)> {
    match detect_format(project_root) {
        ProjectFormat::Empty => {}
        ProjectFormat::Standard => {
            return Err(Error::new(
                "ALREADY_EXISTS",
                "该目录已包含标准 Dashboard（charts-project.json），新增页面请使用 page_create。",
            ));
        }
        ProjectFormat::Invalid(msg) => {
            return Err(Error::new("INVALID_PROJECT_FORMAT", msg));
        }
    }
    validate_id(dashboard_id, "dashboardId")?;
    validate_id(initial_page_id, "pageId")?;
    let dash_title = title.trim();
    let page_title = initial_page_title.trim();
    require(
        !dash_title.is_empty() && !page_title.is_empty(),
        "Dashboard title and initial page title must not be empty",
        "INVALID_ARGUMENT",
    )?;
    fs::create_dir_all(project_root)?;

    let mut page_doc = model::new_document(initial_page_id, page_title)?;
    if let Some(mode) = view_mode {
        page_doc["viewMode"] = json!(mode);
    }
    if let Some(manifest_obj) = page_doc["manifest"].as_object_mut() {
        manifest_obj.remove("annotations");
    }
    page_doc["revision"] = json!(1);
    page_doc["updatedAt"] = json!(utcnow());

    let manifest = ProjectManifest {
        schema_version: SCHEMA_VERSION,
        dashboard_id: dashboard_id.to_owned(),
        title: dash_title.to_owned(),
        default_page: initial_page_id.to_owned(),
        pages: vec![PageEntry {
            id: initial_page_id.to_owned(),
            title: page_title.to_owned(),
        }],
        loading: default_loading(),
        palette: palette.map(str::to_owned),
        publication: None,
        collector: None,
    };

    validate_manifest(&manifest)?;
    write_pretty_json(&page_file(project_root, initial_page_id), &page_doc)?;
    write_manifest(project_root, &manifest)?;
    apply_dashboard_palette(&mut page_doc, &manifest);
    Ok((manifest, page_doc))
}

pub fn create_page(
    project_root: &Path,
    page_id: &str,
    title: &str,
    view_mode: Option<&str>,
    initial_document: Option<Value>,
) -> Result<(ProjectManifest, Value)> {
    validate_id(page_id, "pageId")?;
    let mut manifest = read_manifest(project_root)?;
    require(
        !manifest.pages.iter().any(|p| p.id == page_id),
        format!("Page '{page_id}' already exists"),
        "ALREADY_EXISTS",
    )?;
    let title = title.trim();
    require(
        !title.is_empty(),
        "Page title must not be empty",
        "INVALID_ARGUMENT",
    )?;
    let mut doc = match initial_document {
        Some(mut supplied) => {
            supplied["id"] = json!(page_id);
            supplied["title"] = json!(title);
            supplied["revision"] = json!(1);
            supplied
        }
        None => {
            let mut empty = model::new_document(page_id, title)?;
            empty["revision"] = json!(1);
            empty
        }
    };
    if let Some(mode) = view_mode {
        doc["viewMode"] = json!(mode);
    }
    if let Some(manifest_obj) = doc["manifest"].as_object_mut() {
        manifest_obj.remove("annotations");
    }
    doc["updatedAt"] = json!(utcnow());
    model::validate(&doc)?;

    let disk_doc = externalize_page_to_disk(project_root, page_id, &mut doc)?;
    write_pretty_json(&page_file(project_root, page_id), &disk_doc)?;
    validate_declared_page_references(project_root, page_id, &doc)?;
    manifest.pages.push(PageEntry {
        id: page_id.to_owned(),
        title: title.to_owned(),
    });
    write_manifest(project_root, &manifest)?;
    apply_dashboard_palette(&mut doc, &manifest);
    Ok((manifest, doc))
}

pub fn delete_page(project_root: &Path, page_id: &str) -> Result<ProjectManifest> {
    validate_id(page_id, "pageId")?;
    let mut manifest = read_manifest(project_root)?;
    require(
        manifest.pages.len() > 1,
        "Dashboard must keep at least one page",
        "INVALID_ARGUMENT",
    )?;
    let before = manifest.pages.len();
    manifest.pages.retain(|p| p.id != page_id);
    require(
        manifest.pages.len() < before,
        format!("Unknown page '{page_id}'"),
        "NOT_FOUND",
    )?;
    if manifest.default_page == page_id {
        manifest.default_page = manifest.pages[0].id.clone();
    }
    write_manifest(project_root, &manifest)?;
    // Only remove the managed `page.json` declaration; never clean up user-maintained optional directories.
    let file = page_file(project_root, page_id);
    if file.is_file() {
        let _ = fs::remove_file(&file);
    }
    Ok(manifest)
}

pub fn resolve_page_id(project_root: &Path, requested: Option<&str>) -> Result<String> {
    let manifest = read_manifest(project_root)?;
    match requested.map(str::trim).filter(|s| !s.is_empty()) {
        Some(id) => {
            require(
                manifest.pages.iter().any(|p| p.id == id),
                format!("Unknown page '{id}'"),
                "NOT_FOUND",
            )?;
            Ok(id.to_owned())
        }
        None => Ok(manifest.default_page),
    }
}

pub fn read_page(project_root: &Path, page_id: &str) -> Result<Value> {
    let manifest = read_manifest(project_root)?;
    require(
        manifest.pages.iter().any(|p| p.id == page_id),
        format!("Unknown page '{page_id}'"),
        "NOT_FOUND",
    )?;
    let path = page_file(project_root, page_id);
    require(
        path.is_file(),
        format!("Missing page declaration '{}'", path.display()),
        "NOT_FOUND",
    )?;
    let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
    doc["id"] = json!(page_id);
    if !doc["revision"].is_i64() {
        doc["revision"] = json!(1);
    }
    if let Some(m) = doc["manifest"].as_object_mut() {
        m.remove("annotations");
    }
    apply_dashboard_palette(&mut doc, &manifest);
    hydrate_page_references(project_root, page_id, &mut doc)?;
    Ok(doc)
}

/// Load standalone `metrics/<id>.json`, `datasets/<id>.json`, and `sql/<id>.sql` referenced by `page.json`.
fn hydrate_page_references(project_root: &Path, page_id: &str, doc: &mut Value) -> Result<()> {
    if let Some(metrics) = doc["manifest"]["metrics"].as_object_mut() {
        for (metric_id, metric) in metrics.iter_mut() {
            if let Some(rel) = metric
                .get("definitionFile")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                validate_relative_under(&rel, "metrics")?;
                let (norm, full) = resolve_page_local_file(project_root, page_id, &rel)?;
                let mut loaded: Value = serde_json::from_slice(&fs::read(&full)?).map_err(|e| {
                    Error::new(
                        "INVALID_DOCUMENT",
                        format!("Failed to parse metric file 'pages/{page_id}/{norm}' for '{metric_id}': {e}"),
                    )
                })?;
                let obj = loaded.as_object_mut().ok_or_else(|| {
                    Error::new(
                        "INVALID_DOCUMENT",
                        format!("Metric file 'pages/{page_id}/{norm}' must be a JSON object"),
                    )
                })?;
                obj.insert("definitionFile".to_owned(), json!(norm));
                *metric = loaded;
            }
        }
    }
    if let Some(datasets) = doc["manifest"]["datasets"].as_object_mut() {
        for (dataset_id, ds) in datasets.iter_mut() {
            if let Some(rel) = ds
                .get("definitionFile")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                validate_relative_under(&rel, "datasets")?;
                let (norm, full) = resolve_page_local_file(project_root, page_id, &rel)?;
                let mut loaded: Value = serde_json::from_slice(&fs::read(&full)?).map_err(|e| {
                    Error::new(
                        "INVALID_DOCUMENT",
                        format!("Failed to parse dataset file 'pages/{page_id}/{norm}' for '{dataset_id}': {e}"),
                    )
                })?;
                let obj = loaded.as_object_mut().ok_or_else(|| {
                    Error::new(
                        "INVALID_DOCUMENT",
                        format!("Dataset file 'pages/{page_id}/{norm}' must be a JSON object"),
                    )
                })?;
                obj.insert("definitionFile".to_owned(), json!(norm));
                *ds = loaded;
            }
        }
    }
    if let Some(sources) = doc["manifest"]["sources"].as_object_mut() {
        for (source_id, source) in sources.iter_mut() {
            if let Some(rel) = source
                .pointer("/query/sqlFile")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                validate_relative_under(&rel, "sql")?;
                let (norm, full) = resolve_page_local_file(project_root, page_id, &rel)?;
                let sql = fs::read_to_string(&full).map_err(|e| {
                    Error::new(
                        "INVALID_DOCUMENT",
                        format!("Failed to read SQL file 'pages/{page_id}/{norm}' for source '{source_id}': {e}"),
                    )
                })?;
                if let Some(query) = source.get_mut("query").and_then(Value::as_object_mut) {
                    query.insert(
                        "sql".to_owned(),
                        json!(sql.trim_end_matches(&['\r', '\n'][..])),
                    );
                    query.insert("sqlFile".to_owned(), json!(norm));
                }
            }
        }
    }
    Ok(())
}

/// Write metrics, dataset definitions, and SQL queries as standalone files under `pages/<pageId>/`
/// (`metrics/<id>.json`, `datasets/<id>.json`, `sql/<id>.sql`) and return the slim `page.json`
/// holding explicit `definitionFile` / `sqlFile` pointers.
fn externalize_page_to_disk(
    project_root: &Path,
    page_id: &str,
    clean: &mut Value,
) -> Result<Value> {
    let pdir = page_dir(project_root, page_id);

    if let Some(metrics) = clean["manifest"]["metrics"].as_object_mut() {
        for (metric_id, metric) in metrics.iter_mut() {
            let rel = match metric.get("definitionFile").and_then(Value::as_str) {
                Some(existing) if !existing.trim().is_empty() => {
                    validate_relative_under(existing.trim(), "metrics")?;
                    existing.trim().to_owned()
                }
                _ => format!("metrics/{metric_id}.json"),
            };
            let mut standalone = metric.clone();
            if let Some(obj) = standalone.as_object_mut() {
                obj.remove("definitionFile");
            }
            write_pretty_json(&pdir.join(&rel), &standalone)?;
            if let Some(obj) = metric.as_object_mut() {
                obj.insert("definitionFile".to_owned(), json!(rel));
            }
        }
    }

    if let Some(datasets) = clean["manifest"]["datasets"].as_object_mut() {
        for (dataset_id, ds) in datasets.iter_mut() {
            let rel = match ds.get("definitionFile").and_then(Value::as_str) {
                Some(existing) if !existing.trim().is_empty() => {
                    validate_relative_under(existing.trim(), "datasets")?;
                    existing.trim().to_owned()
                }
                _ => format!("datasets/{dataset_id}.json"),
            };
            let mut standalone = ds.clone();
            if let Some(obj) = standalone.as_object_mut() {
                obj.remove("definitionFile");
            }
            write_pretty_json(&pdir.join(&rel), &standalone)?;
            if let Some(obj) = ds.as_object_mut() {
                obj.insert("definitionFile".to_owned(), json!(rel));
            }
        }
    }

    if let Some(sources) = clean["manifest"]["sources"].as_object_mut() {
        for (source_id, source) in sources.iter_mut() {
            if source["kind"] != "query" {
                continue;
            }
            let Some(sql) = source
                .pointer("/query/sql")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
            else {
                continue;
            };
            let rel = match source.pointer("/query/sqlFile").and_then(Value::as_str) {
                Some(existing) if !existing.trim().is_empty() => {
                    validate_relative_under(existing.trim(), "sql")?;
                    existing.trim().to_owned()
                }
                _ => format!("sql/{source_id}.sql"),
            };
            let mut sql_bytes = sql.into_bytes();
            if !sql_bytes.ends_with(b"\n") {
                sql_bytes.push(b'\n');
            }
            write_atomic_bytes(&pdir.join(&rel), &sql_bytes)?;
            if let Some(query) = source.get_mut("query").and_then(Value::as_object_mut) {
                query.insert("sqlFile".to_owned(), json!(rel));
            }
        }
    }

    // Author pages inherit the Dashboard setting at read time. Published pages
    // keep the resolved value because readers do not have the author manifest.
    let mut disk = dehydrate_page_for_disk(clean);
    if let Some(page) = disk.as_object_mut() {
        page.remove("dashboardPalette");
    }
    Ok(disk)
}

/// Produce the slim on-disk `page.json` replacing externalized metrics/datasets/SQL with their file pointers.
pub fn dehydrate_page_for_disk(doc: &Value) -> Value {
    let mut disk = doc.clone();
    if let Some(metrics) = disk["manifest"]["metrics"].as_object_mut() {
        for metric in metrics.values_mut() {
            if let Some(rel) = metric
                .get("definitionFile")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                *metric = json!({"definitionFile": rel});
            }
        }
    }
    if let Some(datasets) = disk["manifest"]["datasets"].as_object_mut() {
        for ds in datasets.values_mut() {
            if let Some(rel) = ds
                .get("definitionFile")
                .and_then(Value::as_str)
                .map(str::to_owned)
            {
                *ds = json!({"definitionFile": rel});
            }
        }
    }
    if let Some(sources) = disk["manifest"]["sources"].as_object_mut() {
        for source in sources.values_mut() {
            if source
                .pointer("/query/sqlFile")
                .and_then(Value::as_str)
                .is_some()
            {
                if let Some(query) = source.get_mut("query").and_then(Value::as_object_mut) {
                    query.remove("sql");
                }
            }
        }
    }
    disk
}

pub fn write_page(project_root: &Path, page_id: &str, doc: &Value) -> Result<Value> {
    let mut manifest = read_manifest(project_root)?;
    let entry = manifest
        .pages
        .iter_mut()
        .find(|p| p.id == page_id)
        .ok_or_else(|| Error::new("NOT_FOUND", format!("Unknown page '{page_id}'")))?;

    let mut clean = doc.clone();
    clean["id"] = json!(page_id);
    clean["updatedAt"] = json!(utcnow());
    if let Some(m) = clean["manifest"].as_object_mut() {
        m.remove("annotations");
    }
    let synced_title = clean["manifest"]["title"]
        .as_str()
        .or_else(|| clean["title"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    if let Some(title) = &synced_title {
        clean["title"] = json!(title);
    }
    let disk_doc = externalize_page_to_disk(project_root, page_id, &mut clean)?;
    // Validate all explicitly declared page-local file references before persisting page.json.
    validate_declared_page_references(project_root, page_id, &clean)?;

    write_pretty_json(&page_file(project_root, page_id), &disk_doc)?;
    if let Some(title) = synced_title {
        if entry.title != title {
            entry.title = title;
            write_manifest(project_root, &manifest)?;
        }
    }
    apply_dashboard_palette(&mut clean, &manifest);
    Ok(clean)
}

fn apply_dashboard_palette(doc: &mut Value, manifest: &ProjectManifest) {
    if let Some(palette) = &manifest.palette {
        doc["dashboardPalette"] = json!(palette);
    } else if let Some(page) = doc.as_object_mut() {
        page.remove("dashboardPalette");
    }
}

/// Normalize and verify a relative path stays strictly inside `allowed_prefix/` without `..` or `shared/`.
pub fn validate_relative_under(relative: &str, allowed_prefix: &str) -> Result<PathBuf> {
    require(
        !relative.trim().is_empty() && !relative.contains('\\'),
        format!("Invalid relative path '{relative}'"),
        "INVALID_PATH",
    )?;
    let path = Path::new(relative);
    require(
        !path.is_absolute(),
        format!("Path '{relative}' must be relative"),
        "INVALID_PATH",
    )?;
    let mut components = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) => components.push(part.to_string_lossy().into_owned()),
            _ => {
                return Err(Error::new(
                    "INVALID_PATH",
                    format!("Path '{relative}' cannot contain '.' or '..'"),
                ))
            }
        }
    }
    require(
        components
            .first()
            .is_some_and(|first| first == allowed_prefix)
            && components.len() >= 2,
        format!("Path '{relative}' must stay under '{allowed_prefix}/'"),
        "INVALID_PATH",
    )?;
    require(
        !components.iter().any(|c| c == "shared"),
        format!("Path '{relative}' cannot use a shared/ directory; each page keeps its own files"),
        "INVALID_PATH",
    )?;
    Ok(path.to_path_buf())
}

/// Resolve a page-relative reference (e.g. `sql/monthly-sales.sql`, `datasets/sales.json`,
/// `metrics/net-revenue.json`, `assets/region.geojson`) strictly inside `pages/<pageId>/`.
pub fn resolve_page_local_file(
    project_root: &Path,
    page_id: &str,
    relative: &str,
) -> Result<(String, PathBuf)> {
    let trimmed = relative.trim();
    require(
        !trimmed.is_empty() && !trimmed.contains('\\'),
        format!("Invalid page file reference '{relative}'"),
        "INVALID_PATH",
    )?;
    let path = Path::new(trimmed);
    require(
        !path.is_absolute(),
        format!("Page reference '{relative}' must be relative to pages/{page_id}/"),
        "INVALID_PATH",
    )?;
    let mut parts = Vec::new();
    for comp in path.components() {
        match comp {
            Component::Normal(part) => parts.push(part.to_string_lossy().into_owned()),
            _ => {
                return Err(Error::new(
                    "INVALID_PATH",
                    format!("Page reference '{relative}' cannot contain '.' or '..'"),
                ))
            }
        }
    }
    let allowed_dirs = ["datasets", "sql", "metrics", "assets"];
    require(
        parts.len() >= 2 && allowed_dirs.contains(&parts[0].as_str()),
        format!("Page reference '{relative}' must be under datasets/, sql/, metrics/, or assets/"),
        "INVALID_PATH",
    )?;
    require(
        !parts.iter().any(|p| p == "shared"),
        format!("Page reference '{relative}' cannot reference shared/"),
        "INVALID_PATH",
    )?;
    let base = page_dir(project_root, page_id).canonicalize()?;
    let target = base.join(path);
    require(
        target.exists(),
        format!("Declared page reference 'pages/{page_id}/{trimmed}' does not exist"),
        "FILE_NOT_FOUND",
    )?;
    let canonical = target.canonicalize()?;
    require(
        canonical.starts_with(&base) && canonical.is_file(),
        format!("Declared page reference 'pages/{page_id}/{trimmed}' escapes page directory"),
        "INVALID_PATH",
    )?;
    Ok((parts.join("/"), canonical))
}

/// Extract all explicitly declared page-local file references (`datasets/`, `sql/`, `metrics/`, `assets/`).
/// Does NOT scan directories or invent implicit references.
pub fn declared_page_references(doc: &Value) -> Vec<String> {
    let mut refs = BTreeSet::new();
    let manifest = &doc["manifest"];
    if let Some(sources) = manifest["sources"].as_object() {
        for source in sources.values() {
            if let Some(sql_file) = source.pointer("/query/sqlFile").and_then(Value::as_str) {
                refs.insert(sql_file.to_owned());
            }
            if let Some(sql_file) = source.get("sqlFile").and_then(Value::as_str) {
                refs.insert(sql_file.to_owned());
            }
        }
    }
    if let Some(datasets) = manifest["datasets"].as_object() {
        for ds in datasets.values() {
            for key in ["definitionFile", "sqlFile", "file"] {
                if let Some(rel) = ds.get(key).and_then(Value::as_str) {
                    if rel.starts_with("datasets/") || rel.starts_with("sql/") {
                        refs.insert(rel.to_owned());
                    }
                }
            }
        }
    }
    if let Some(metrics) = manifest["metrics"].as_object() {
        for metric in metrics.values() {
            if let Some(rel) = metric.get("definitionFile").and_then(Value::as_str) {
                refs.insert(rel.to_owned());
            }
        }
    }
    if let Some(assets) = manifest["assets"].as_array() {
        for asset in assets {
            if let Some(rel) = asset.as_str() {
                refs.insert(rel.to_owned());
            } else if let Some(rel) = asset.get("path").and_then(Value::as_str) {
                refs.insert(rel.to_owned());
            }
        }
    }
    if let Some(components) = manifest["components"].as_object() {
        for comp in components.values() {
            for ptr in [
                "/asset",
                "/config/asset",
                "/config/geoAsset",
                "/config/mapAsset",
            ] {
                if let Some(rel) = comp.pointer(ptr).and_then(Value::as_str) {
                    refs.insert(rel.to_owned());
                }
            }
        }
    }
    refs.into_iter().collect()
}

pub fn validate_declared_page_references(
    project_root: &Path,
    page_id: &str,
    doc: &Value,
) -> Result<Vec<(String, PathBuf)>> {
    let mut resolved = Vec::new();
    for rel in declared_page_references(doc) {
        resolved.push(resolve_page_local_file(project_root, page_id, &rel)?);
    }
    Ok(resolved)
}

/// Resolve all explicitly declared collector files under `collector/`.
pub fn resolve_collector_files(
    project_root: &Path,
    collector: &ProjectCollectorConfig,
) -> Result<Vec<(String, PathBuf)>> {
    let base = project_root.canonicalize()?;
    let collector_root = base.join("collector");
    require(
        collector_root.is_dir(),
        "Collector configured in charts-project.json but collector/ directory is missing",
        "FILE_NOT_FOUND",
    )?;
    let collector_canonical = collector_root.canonicalize()?;
    require(
        collector_canonical.starts_with(&base),
        "collector/ escapes projectRoot",
        "INVALID_PATH",
    )?;

    let mut rels = BTreeSet::new();
    rels.insert(collector.entry.clone());
    if let Some(contract) = &collector.contract {
        rels.insert(contract.clone());
    }
    for extra in &collector.files {
        rels.insert(extra.clone());
    }

    let mut out = Vec::new();
    for rel in rels {
        let checked = validate_relative_under(&rel, "collector")?;
        let full = base.join(&checked);
        require(
            full.exists(),
            format!("Declared collector file '{rel}' does not exist"),
            "FILE_NOT_FOUND",
        )?;
        let canonical = full.canonicalize()?;
        require(
            canonical.starts_with(&collector_canonical) && canonical.is_file(),
            format!("Declared collector file '{rel}' escapes collector/"),
            "INVALID_PATH",
        )?;
        out.push((rel, canonical));
    }
    Ok(out)
}
