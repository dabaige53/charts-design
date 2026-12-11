//! Dashboard-level publication client, packaging, DuckDB handoff, and feedback sync.
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::IpAddr;
use std::path::Path;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{read::MultiGzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::{
    data::LocalData,
    duck_data::table_name,
    error::{require, Error, Result},
    live_data,
    project_store::{self, ProjectManifest},
    publication_collector::CollectorSpec,
    service::{string, Service},
    statistics,
    validation::is_lower_hex,
};

pub(super) const MARKER: &str = ".charts-publication";
pub(super) const DATABASE_PACKAGE: &str = "application/x-charts-duckdb";
pub(super) const LOCAL_PACKAGE: &str = "application/x-charts-local-publication";
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;
pub const READER_COLLECT: &str = "workspace_reader_collect";

pub const TOOLS: &[&str] = &[
    "workspace_targets",
    "workspace_catalog",
    "workspace_preview",
    "workspace_publish",
    "workspace_inspect",
    "workspace_collection_status",
    "workspace_collect",
    "workspace_schedule",
];

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBundle {
    pub page_id: String,
    pub title: String,
    pub document: Value,
    /// Explicitly declared page-local files (`datasets/...`, `sql/...`, `metrics/...`, `assets/...`)
    /// encoded as base64 strings so binary assets (e.g. geojson/images) are preserved losslessly.
    #[serde(default)]
    pub files_base64: BTreeMap<String, String>,
    /// Public author annotations from `pages/<pageId>/annotations.sqlite3`.
    #[serde(default)]
    pub public_annotations: Vec<Value>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardBundle {
    pub dashboard_id: String,
    pub title: String,
    pub default_page: String,
    pub page_order: Vec<String>,
    pub product: String,
    pub pages: Vec<PageBundle>,
    pub collector: Option<CollectorSpec>,
    #[serde(default)]
    pub collector_files: BTreeMap<String, String>,
    #[serde(default)]
    pub executable_files: BTreeSet<String>,
}

impl DashboardBundle {
    pub fn preview_token(&self) -> Result<String> {
        let bytes = serde_json::to_vec(self)?;
        Ok(format!("{:x}", Sha256::digest(bytes)))
    }

    pub fn summary(&self) -> Value {
        let pages: Vec<Value> = self
            .pages
            .iter()
            .map(|p| {
                json!({
                    "pageId": p.page_id,
                    "title": p.title,
                    "revision": p.document["revision"],
                    "files": p.files_base64.keys().collect::<Vec<_>>(),
                    "publicAnnotations": p.public_annotations.len(),
                    "datasets": p.document["manifest"]["datasets"]
                        .as_object()
                        .map(|m| m.keys().cloned().collect::<Vec<_>>())
                        .unwrap_or_default(),
                })
            })
            .collect();
        json!({
            "dashboardId": self.dashboard_id,
            "title": self.title,
            "defaultPage": self.default_page,
            "pageOrder": self.page_order,
            "product": self.product,
            "pages": pages,
            "collector": self.collector,
            "collectorFiles": self.collector_files.keys().collect::<Vec<_>>(),
        })
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TargetsConfig {
    default_workspace: Option<String>,
    workspaces: BTreeMap<String, WorkspaceTarget>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorkspaceTarget {
    url: String,
    token_env: Option<String>,
    token: Option<String>,
}

struct Targets {
    default_workspace: Option<String>,
    workspaces: BTreeMap<String, WorkspaceTarget>,
}

impl Targets {
    fn load(project_root: Option<&Path>) -> Result<Self> {
        let path = std::env::var("CHARTS_PUBLICATION_TARGETS").map_err(|_| {
            Error::new(
                "PUBLICATION_NOT_CONFIGURED",
                "未配置 CHARTS_PUBLICATION_TARGETS 发布目标文件",
            )
        })?;
        let raw = fs::read(&path).map_err(|_| {
            Error::new(
                "PUBLICATION_NOT_CONFIGURED",
                format!("无法读取发布目标配置: {path}"),
            )
        })?;
        let config: TargetsConfig = serde_json::from_slice(&raw)?;
        for target in config.workspaces.values() {
            validate_workspace_url(&target.url)?;
        }
        let mut default_workspace = config.default_workspace;
        if let Some(root) = project_root {
            if let Ok(manifest) = project_store::read_manifest(root) {
                if let Some(ws) = manifest
                    .publication
                    .as_ref()
                    .and_then(|p| p.target_workspace.clone())
                {
                    default_workspace = Some(ws);
                }
            }
        }
        Ok(Self {
            default_workspace,
            workspaces: config.workspaces,
        })
    }

    fn resolve(&self, requested: Option<&str>) -> Result<(String, Target)> {
        let name = requested
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| self.default_workspace.clone())
            .ok_or_else(|| {
                Error::new(
                    "TARGET_WORKSPACE_REQUIRED",
                    "请指定 targetWorkspace 或在配置中设置 defaultWorkspace",
                )
            })?;
        let entry = self.workspaces.get(&name).ok_or_else(|| {
            Error::new("UNKNOWN_WORKSPACE", format!("未找到发布工作区配置: {name}"))
        })?;
        let token = if let Some(value) = &entry.token {
            value.clone()
        } else if let Some(env_name) = &entry.token_env {
            std::env::var(env_name).map_err(|_| {
                Error::new(
                    "PUBLICATION_TOKEN_MISSING",
                    format!("环境变量 {env_name} 未设置发布凭据"),
                )
            })?
        } else {
            return Err(Error::new(
                "PUBLICATION_TOKEN_MISSING",
                format!("发布工作区 {name} 缺少 token 或 tokenEnv"),
            ));
        };
        require(
            !token.trim().is_empty(),
            format!("发布工作区 {name} 凭据为空"),
            "PUBLICATION_TOKEN_MISSING",
        )?;
        Ok((
            name,
            Target {
                url: entry.url.trim_end_matches('/').to_owned(),
                token,
            },
        ))
    }
}

struct Target {
    url: String,
    token: String,
}

impl Target {
    fn client(&self) -> Result<reqwest::blocking::Client> {
        let mut builder = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none());
        if local_publication_url(&self.url) {
            builder = builder.no_proxy();
        }
        builder
            .build()
            .map_err(|e| Error::new("HTTP_CLIENT_ERROR", e.to_string()).with_status(500))
    }

    fn request(&self, method: reqwest::Method, path: &str, body: Option<&Value>) -> Result<Value> {
        let client = self.client()?;
        let url = format!("{}{path}", self.url);
        let mut req = client
            .request(method, &url)
            .header("Authorization", format!("Bearer {}", self.token));
        if let Some(payload) = body {
            req = req.json(payload);
        }
        let response = req
            .send()
            .map_err(|e| Error::new("WORKSPACE_UNREACHABLE", e.to_string()).with_status(502))?;
        parse_http_json(response)
    }

    fn publish(
        &self,
        service: &Service,
        bundle: &DashboardBundle,
        encoding: Option<&str>,
    ) -> Result<Value> {
        let tables = dashboard_tables(bundle)?;
        let endpoint = format!("/api/dashboards/{}", bundle.dashboard_id);
        let manifest_bytes = serde_json::to_vec(bundle)?;
        let client = self.client()?;

        let local_inbox = if local_publication_url(&self.url) {
            self.request(reqwest::Method::GET, "/api/publication-inbox", None)
                .ok()
                .and_then(|v| v["path"].as_str().map(std::path::PathBuf::from))
        } else {
            None
        };

        let temp_parent = local_inbox
            .clone()
            .unwrap_or_else(|| service.store.runtime_root.clone());
        fs::create_dir_all(&temp_parent)?;
        let staging = tempfile::Builder::new()
            .prefix("")
            .rand_bytes(16)
            .tempdir_in(&temp_parent)?;
        // Rename to strict 32-char lowercase hex when handing off via local inbox.
        if let Some(inbox) = local_inbox {
            let entry_id = uuid::Uuid::new_v4().simple().to_string();
            let handoff_dir = inbox.join(&entry_id);
            fs::create_dir(&handoff_dir)?;
            let cleanup = || {
                let _ = fs::remove_dir_all(&handoff_dir);
            };
            let send_result = (|| -> Result<Value> {
                export_tables_duckdb(service, &tables, &handoff_dir.join("publication.duckdb"))?;
                fs::write(handoff_dir.join("manifest.json"), &manifest_bytes)?;
                let url = format!("{}{endpoint}", self.url);
                let response = client
                    .put(&url)
                    .header("Authorization", format!("Bearer {}", self.token))
                    .header("Content-Type", LOCAL_PACKAGE)
                    .json(&json!({"entry": entry_id}))
                    .send()
                    .map_err(|e| {
                        Error::new("WORKSPACE_UNREACHABLE", e.to_string()).with_status(502)
                    })?;
                parse_http_json(response)
            })();
            cleanup();
            return send_result;
        }

        let duckdb_path = staging.path().join("publication.duckdb");
        export_tables_duckdb(service, &tables, &duckdb_path)?;
        let duckdb_bytes = fs::read(&duckdb_path)?;
        let mut raw_body = Vec::with_capacity(manifest_bytes.len() + 1 + duckdb_bytes.len());
        raw_body.extend_from_slice(&manifest_bytes);
        raw_body.push(b'\n');
        raw_body.extend_from_slice(&duckdb_bytes);

        let url = format!("{}{endpoint}", self.url);
        let mut req = client
            .put(&url)
            .header("Authorization", format!("Bearer {}", self.token))
            .header("Content-Type", DATABASE_PACKAGE);
        if encoding == Some("gzip") {
            let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
            encoder.write_all(&raw_body)?;
            let compressed = encoder.finish()?;
            req = req.header("Content-Encoding", "gzip").body(compressed);
        } else {
            req = req.body(raw_body);
        }
        let response = req
            .send()
            .map_err(|e| Error::new("WORKSPACE_UNREACHABLE", e.to_string()).with_status(502))?;
        parse_http_json(response)
    }
}

fn parse_http_json(response: reqwest::blocking::Response) -> Result<Value> {
    let status = response.status();
    let text = response
        .text()
        .map_err(|e| Error::new("WORKSPACE_ERROR", e.to_string()).with_status(502))?;
    let parsed: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({"error": {"code": "WORKSPACE_ERROR", "message": text}}));
    if status.is_success() {
        return Ok(parsed);
    }
    let code = parsed["error"]["code"]
        .as_str()
        .unwrap_or("WORKSPACE_ERROR");
    let message = parsed["error"]["message"]
        .as_str()
        .unwrap_or("Publication workspace rejected the request");
    Err(Error::new(code, message).with_status(status.as_u16()))
}

pub(super) fn check_draft_path(path: &Path) -> Result<()> {
    for ancestor in path.ancestors() {
        require(
            !ancestor.join(MARKER).exists(),
            "作者项目目录不能位于发布工作区内部",
            "INVALID_PATH",
        )?;
    }
    Ok(())
}

pub(super) fn validate_workspace_url(raw: &str) -> Result<()> {
    let url = url::Url::parse(raw)
        .map_err(|_| Error::new("INVALID_CONFIG", format!("Invalid workspace URL: {raw}")))?;
    require(
        url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Workspace URL cannot contain credentials, query, or fragment",
        "INVALID_CONFIG",
    )?;
    match url.scheme() {
        "https" => Ok(()),
        "http" => {
            let host = url.host_str().unwrap_or("");
            let allowed = host == "localhost"
                || host.parse::<IpAddr>().is_ok_and(|ip| match ip {
                    IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
                    IpAddr::V6(v6) => v6.is_loopback(),
                });
            require(allowed, "非本机/局域网地址必须使用 HTTPS", "INVALID_CONFIG")
        }
        _ => Err(Error::new(
            "INVALID_CONFIG",
            "Workspace URL must use http or https",
        )),
    }
}

pub(super) fn local_publication_url(raw: &str) -> bool {
    url::Url::parse(raw).ok().is_some_and(|url| {
        url.scheme() == "http"
            && url.host_str().is_some_and(|host| {
                host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
            })
    })
}

/// Read a single `\n`-terminated line up to 16 MiB without unbounded memory allocation.
pub(super) fn stream_line<R: BufRead>(reader: &mut R, buffer: &mut Vec<u8>) -> Result<bool> {
    buffer.clear();
    let mut total = 0usize;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(total > 0);
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            total += pos;
            require(
                total <= MAX_LINE_BYTES,
                "Manifest or NDJSON line exceeds 16 MiB limit",
                "PAYLOAD_TOO_LARGE",
            )?;
            buffer.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            if buffer.last() == Some(&b'\r') {
                buffer.pop();
            }
            return Ok(true);
        }
        let len = available.len();
        total += len;
        require(
            total <= MAX_LINE_BYTES,
            "Manifest or NDJSON line exceeds 16 MiB limit",
            "PAYLOAD_TOO_LARGE",
        )?;
        buffer.extend_from_slice(available);
        reader.consume(len);
    }
}

/// Collect all distinct DuckDB tables referenced by every Page in a DashboardBundle.
pub(super) fn dashboard_tables(bundle: &DashboardBundle) -> Result<BTreeMap<String, Value>> {
    let mut tables: BTreeMap<String, Value> = BTreeMap::new();
    for page in &bundle.pages {
        for group in ["datasetRefs", "componentDataRefs"] {
            for (_, reference) in page.document["snapshot"][group]
                .as_object()
                .into_iter()
                .flatten()
            {
                let version = reference["version"].as_str().ok_or_else(|| {
                    Error::new("INVALID_DOCUMENT", "Missing immutable dataset version")
                })?;
                let table = reference["table"].as_str().ok_or_else(|| {
                    Error::new("QUERY_DATA_REQUIRED", "Dataset must be stored in DuckDB")
                })?;
                require(
                    is_lower_hex(version, 64) && is_lower_hex(table, 32),
                    "Invalid DuckDB dataset reference",
                    "INVALID_DOCUMENT",
                )?;
                if let Some(prev) = tables.get(table) {
                    require(
                        prev == reference,
                        "Conflicting DuckDB table metadata across pages",
                        "DATA_CONFLICT",
                    )?;
                } else {
                    tables.insert(table.to_owned(), reference.clone());
                }
            }
        }
    }
    Ok(tables)
}

fn export_tables_duckdb(
    service: &Service,
    tables: &BTreeMap<String, Value>,
    destination: &Path,
) -> Result<()> {
    if tables.is_empty() {
        // Create an empty valid DuckDB file so the receiver can uniformly ATTACH it.
        let _ = duckdb::Connection::open(destination)?;
        return Ok(());
    }
    service
        .store
        .data
        .publication_database()?
        .with_attached(destination, false, |db, alias| {
            for table_id in tables.keys() {
                let name = table_name(table_id)?;
                db.execute_batch(&format!(
                    "CREATE TABLE {alias}.main.{name} AS SELECT * FROM main.{name}"
                ))?;
            }
            Ok(())
        })
}

/// Receiver-side import of `manifest.json + publication.duckdb` into a Dashboard's dedicated LocalData.
pub(super) fn import_dashboard_database(
    target_data: &LocalData,
    mut bundle: DashboardBundle,
    duckdb_file: &Path,
) -> Result<DashboardBundle> {
    let tables = dashboard_tables(&bundle)?;
    let mut version_to_new_ref: BTreeMap<String, Value> = BTreeMap::new();
    let mut newly_registered: Vec<Value> = Vec::new();

    if !tables.is_empty() {
        let query_db = target_data.publication_database()?;
        query_db.with_attached(duckdb_file, true, |db, alias| {
            let tx = db.unchecked_transaction()?;
            for (src_table_id, reference) in &tables {
                let version = reference["version"].as_str().unwrap_or_default();
                let expected_rows = reference["rowCount"].as_u64().ok_or_else(|| {
                    Error::new("INVALID_DOCUMENT", "Missing rowCount in dataset reference")
                })?;
                let src_name = table_name(src_table_id)?;
                let actual_rows: i64 = tx.query_row(
                    &format!("SELECT count(*) FROM {alias}.main.{src_name}"),
                    [],
                    |r| r.get(0),
                )?;
                require(
                    actual_rows as u64 == expected_rows,
                    format!(
                        "Published DuckDB table rowCount mismatch: expected {expected_rows}, got {actual_rows}"
                    ),
                    "DATA_CONFLICT",
                )?;

                if let Some(existing) = target_data.find_local_reference(version)? {
                    let mut left = existing.clone();
                    let mut right = reference.clone();
                    if let Some(m) = left.as_object_mut() {
                        m.remove("table");
                    }
                    if let Some(m) = right.as_object_mut() {
                        m.remove("table");
                    }
                    require(
                        left == right,
                        "Published dataset metadata conflicts with existing immutable version",
                        "DATA_CONFLICT",
                    )?;
                    version_to_new_ref.insert(version.to_owned(), existing);
                } else {
                    let new_id = uuid::Uuid::new_v4().simple().to_string();
                    let dst_name = table_name(&new_id)?;
                    tx.execute_batch(&format!(
                        "CREATE TABLE main.{dst_name} AS SELECT * FROM {alias}.main.{src_name}"
                    ))?;
                    let mut updated_ref = reference.clone();
                    updated_ref["table"] = json!(new_id);
                    newly_registered.push(updated_ref.clone());
                    version_to_new_ref.insert(version.to_owned(), updated_ref);
                }
            }
            tx.commit()?;
            Ok(())
        })?;
        if !newly_registered.is_empty() {
            target_data.register_publication_data(&newly_registered)?;
        }
    }

    // Rewrite every page's datasetRefs/componentDataRefs to point at the workspace's local table IDs.
    for page in &mut bundle.pages {
        for group in ["datasetRefs", "componentDataRefs"] {
            if let Some(map) = page.document["snapshot"][group].as_object_mut() {
                for reference in map.values_mut() {
                    if let Some(version) = reference["version"].as_str() {
                        if let Some(local_ref) = version_to_new_ref.get(version) {
                            *reference = local_ref.clone();
                        }
                    }
                }
            }
        }
    }
    Ok(bundle)
}

/// Parse streamed `manifest_json + '\n' + duckdb_bytes` (optionally gzipped) into `(DashboardBundle, TempFile)`.
pub(super) fn unpack_database_package(
    run_root: &Path,
    raw_file: File,
    gzipped: bool,
) -> Result<(DashboardBundle, tempfile::NamedTempFile)> {
    let reader: Box<dyn Read> = if gzipped {
        Box::new(MultiGzDecoder::new(raw_file))
    } else {
        Box::new(raw_file)
    };
    let mut buf = BufReader::new(reader);
    let mut line = Vec::new();
    require(
        stream_line(&mut buf, &mut line)?,
        "Empty publication package",
        "INVALID_PACKAGE",
    )?;
    let bundle: DashboardBundle = serde_json::from_slice(&line).map_err(|e| {
        Error::new(
            "INVALID_PACKAGE",
            format!("Invalid Dashboard publication manifest: {e}"),
        )
    })?;
    let mut temp_duck = tempfile::NamedTempFile::new_in(run_root)?;
    io::copy(&mut buf, &mut temp_duck)?;
    temp_duck.flush()?;
    Ok((bundle, temp_duck))
}

pub(super) fn prepare_dashboard(service: &Service) -> Result<DashboardBundle> {
    let project_root = service.store.require_project_root()?;
    let manifest: ProjectManifest = service.store.manifest()?;
    let mut pages = Vec::with_capacity(manifest.pages.len());

    for entry in &manifest.pages {
        let doc = service.store.get(&entry.id, false)?;
        check_page_for_publication(service, &doc)?;
        let mut compacted = service.store.compact(&doc)?;
        if let Some(m) = compacted["manifest"].as_object_mut() {
            m.remove("annotations");
        }
        let resolved_refs =
            project_store::validate_declared_page_references(project_root, &entry.id, &compacted)?;
        let mut files_base64 = BTreeMap::new();
        for (rel, full) in resolved_refs {
            let bytes = fs::read(&full)?;
            files_base64.insert(rel, STANDARD.encode(bytes));
        }
        let public_annotations = service.store.public_author_annotations(&entry.id)?;
        pages.push(PageBundle {
            page_id: entry.id.clone(),
            title: entry.title.clone(),
            document: compacted,
            files_base64,
            public_annotations,
        });
    }

    let mut collector_spec = None;
    let mut collector_files = BTreeMap::new();
    let mut executable_files = BTreeSet::new();
    if let Some(col_cfg) = &manifest.collector {
        let spec = col_cfg.to_collector_spec();
        spec.schedule()?;
        let resolved = project_store::resolve_collector_files(project_root, col_cfg)?;
        for (rel, full) in resolved {
            let content = fs::read_to_string(&full).map_err(|e| {
                Error::new(
                    "INVALID_COLLECTOR",
                    format!("Collector file '{rel}' must be readable UTF-8: {e}"),
                )
            })?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if fs::metadata(&full)?.permissions().mode() & 0o111 != 0 {
                    executable_files.insert(rel.clone());
                }
            }
            collector_files.insert(rel, content);
        }
        collector_spec = Some(spec);
    }

    let product = manifest
        .publication
        .as_ref()
        .and_then(|p| p.product.clone())
        .unwrap_or_else(|| manifest.title.clone());

    Ok(DashboardBundle {
        dashboard_id: manifest.dashboard_id,
        title: manifest.title,
        default_page: manifest.default_page,
        page_order: manifest.pages.into_iter().map(|p| p.id).collect(),
        product,
        pages,
        collector: collector_spec,
        collector_files,
        executable_files,
    })
}

pub(super) fn check_page_for_publication(service: &Service, doc: &Value) -> Result<()> {
    if super::service::has_live(doc) {
        live_data::check_sources(doc)?;
    }
    let report = service.doctor(doc, "full", true)?;
    require(
        report["passed"] == true,
        format!(
            "Page '{}' failed publication checks (DOCTOR_FAILED)",
            doc["id"].as_str().unwrap_or("")
        ),
        "DOCTOR_FAILED",
    )
}

pub(super) fn build_reader_page(
    service: &Service,
    bundle: &DashboardBundle,
    page: &PageBundle,
    generation: &str,
    publication_version: &str,
) -> Result<Value> {
    let mut doc = service.store.compact(&page.document)?;
    if let Some(m) = doc["manifest"].as_object_mut() {
        m.remove("annotations");
        m.remove("sources");
    }
    if let Some(snap) = doc["snapshot"].as_object_mut() {
        snap.remove("datasets");
    }
    doc["dashboardId"] = json!(bundle.dashboard_id);
    doc["dashboardTitle"] = json!(bundle.title);
    doc["defaultPage"] = json!(bundle.default_page);
    doc["publicationVersion"] = json!(publication_version);
    doc["generation"] = json!(generation);
    doc["pages"] = json!(bundle
        .pages
        .iter()
        .map(|p| json!({"id": p.page_id, "title": p.title}))
        .collect::<Vec<_>>());
    doc["dataQueryEndpoint"] = json!(format!("pages/{}/read/{generation}", page.page_id));
    doc["savedQueriesEndpoint"] = json!(format!("pages/{}/queries/{generation}", page.page_id));
    doc["tableSettingsEndpoint"] = json!(format!(
        "pages/{}/table-settings/{generation}",
        page.page_id
    ));
    doc["collectionEndpoint"] = json!("collection");
    doc["annotationAccess"] =
        reader_annotation_access(&bundle.dashboard_id, &page.page_id, generation);
    doc["pageAssetsEndpoint"] = json!(format!("pages/{}/assets", page.page_id));
    doc["statisticalArtifacts"] =
        statistics::statistical_artifacts(&service.store.statistical_document(&doc)?);
    Ok(doc)
}

pub(super) fn reader_annotation_access(
    dashboard_id: &str,
    page_id: &str,
    generation: &str,
) -> Value {
    json!({
        "mode": "comment",
        "canRead": true,
        "canAnnotate": true,
        "canManageAnnotations": true,
        "scope": format!("published:{dashboard_id}:{page_id}"),
        "author": {"name": "访客", "verified": false},
        "endpoint": format!("pages/{page_id}/annotations/{generation}"),
    })
}

pub(super) fn sync_page_feedback(
    service: &Service,
    page_id: &str,
    target_workspace: Option<&str>,
) -> Result<Value> {
    let manifest = service.store.manifest()?;
    let targets = Targets::load(service.project_root.as_deref())?;
    let (workspace_name, target) = targets.resolve(target_workspace)?;
    let path = format!(
        "/api/dashboards/{}/pages/{page_id}/feedback",
        manifest.dashboard_id
    );
    let response = target.request(reqwest::Method::GET, &path, None)?;
    let reader_notes = response["annotations"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut receipt = service.store.sync_reader_feedback(page_id, &reader_notes)?;
    receipt["targetWorkspace"] = json!(workspace_name);
    receipt["dashboardId"] = json!(manifest.dashboard_id);
    Ok(receipt)
}

pub(super) fn reader_collection(service: &Service, tool: &str, args: &Value) -> Result<Value> {
    let manifest = service.store.manifest()?;
    let targets = Targets::load(service.project_root.as_deref())?;
    let (workspace_name, target) = targets.resolve(args["targetWorkspace"].as_str())?;
    if tool == READER_COLLECT {
        target.request(
            reqwest::Method::POST,
            &format!("/api/dashboards/{}/collect", manifest.dashboard_id),
            None,
        )
    } else {
        let mut status = target.request(
            reqwest::Method::GET,
            &format!("/api/dashboards/{}/collection", manifest.dashboard_id),
            None,
        )?;
        status["targetWorkspace"] = json!(workspace_name);
        Ok(status)
    }
}

pub(super) fn call(service: &Service, tool: &str, args: &Value) -> Result<Value> {
    match tool {
        "workspace_targets" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let list: Vec<Value> = targets
                .workspaces
                .iter()
                .map(|(name, cfg)| {
                    json!({
                        "name": name,
                        "url": cfg.url,
                    })
                })
                .collect();
            Ok(json!({
                "defaultWorkspace": targets.default_workspace,
                "workspaces": list
            }))
        }
        "workspace_catalog" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let requested = args["targetWorkspace"].as_str();
            let mut dashboards = Vec::new();
            let mut unavailable = Vec::new();
            for name in targets.workspaces.keys() {
                if requested.is_some_and(|r| r != name) {
                    continue;
                }
                match targets.resolve(Some(name)) {
                    Ok((_, target)) => {
                        match target.request(reqwest::Method::GET, "/api/dashboards", None) {
                            Ok(res) => {
                                for mut item in
                                    res["dashboards"].as_array().cloned().unwrap_or_default()
                                {
                                    item["targetWorkspace"] = json!(name);
                                    dashboards.push(item);
                                }
                            }
                            Err(err) => unavailable
                                .push(json!({"targetWorkspace": name, "error": err.message})),
                        }
                    }
                    Err(err) => {
                        unavailable.push(json!({"targetWorkspace": name, "error": err.message}))
                    }
                }
            }
            Ok(json!({
                "dashboards": dashboards,
                "unavailable": unavailable
            }))
        }
        "workspace_preview" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (workspace_name, _) = targets.resolve(args["targetWorkspace"].as_str())?;
            let bundle = prepare_dashboard(service)?;
            let token = bundle.preview_token()?;
            Ok(json!({
                "ok": true,
                "targetWorkspace": workspace_name,
                "previewToken": token,
                "dashboard": bundle.summary(),
            }))
        }
        "workspace_publish" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (workspace_name, target) = targets.resolve(args["targetWorkspace"].as_str())?;
            let bundle = prepare_dashboard(service)?;
            let current_token = bundle.preview_token()?;
            let expected_token = string(args, "previewToken")?;
            require(
                current_token == expected_token,
                "待发布内容已变化，请重新执行 workspace_preview 后再发布",
                "PREVIEW_CHANGED",
            )?;
            let mut receipt = target.publish(service, &bundle, args["encoding"].as_str())?;
            receipt["targetWorkspace"] = json!(workspace_name);
            Ok(receipt)
        }
        "workspace_inspect" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (_, target) = targets.resolve(args["targetWorkspace"].as_str())?;
            let dashboard_id = resolve_dashboard_id(service, args)?;
            target.request(
                reqwest::Method::GET,
                &format!("/api/dashboards/{dashboard_id}/management"),
                None,
            )
        }
        "workspace_collection_status" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (workspace_name, target) = targets.resolve(args["targetWorkspace"].as_str())?;
            let dashboard_id = resolve_dashboard_id(service, args)?;
            let mut status = match target.request(
                reqwest::Method::GET,
                &format!("/api/dashboards/{dashboard_id}/collection"),
                None,
            ) {
                Ok(status) => status,
                Err(error) if error.code == "DASHBOARD_NOT_PUBLISHED" => {
                    let manifest = service.store.manifest()?;
                    let collector = (dashboard_id == manifest.dashboard_id)
                        .then_some(manifest.collector)
                        .flatten()
                        .map(|config| config.to_collector_spec());
                    json!({
                        "state": "unpublished",
                        "collector": collector,
                        "canCollect": false,
                        "dataUpdatedAt": null,
                        "schedule": null,
                        "nextRunAt": null,
                        "logs": [],
                    })
                }
                Err(error) => return Err(error),
            };
            status["dashboardId"] = json!(dashboard_id);
            status["targetWorkspace"] = json!(workspace_name);
            Ok(status)
        }
        "workspace_collect" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (_, target) = targets.resolve(args["targetWorkspace"].as_str())?;
            let dashboard_id = resolve_dashboard_id(service, args)?;
            target.request(
                reqwest::Method::POST,
                &format!("/api/dashboards/{dashboard_id}/collect"),
                None,
            )
        }
        "workspace_schedule" => {
            let targets = Targets::load(service.project_root.as_deref())?;
            let (_, target) = targets.resolve(args["targetWorkspace"].as_str())?;
            let dashboard_id = resolve_dashboard_id(service, args)?;
            let mut payload = Map::new();
            payload.insert("enabled".to_owned(), args["enabled"].clone());
            if let Some(interval) = args.get("intervalSeconds") {
                payload.insert("intervalSeconds".to_owned(), interval.clone());
            }
            if let Some(cron) = args.get("cron") {
                payload.insert("cron".to_owned(), cron.clone());
            }
            target.request(
                reqwest::Method::PUT,
                &format!("/api/dashboards/{dashboard_id}/schedule"),
                Some(&Value::Object(payload)),
            )
        }
        _ => Err(Error::new(
            "UNKNOWN_TOOL",
            format!("Unsupported workspace tool: {tool}"),
        )),
    }
}

fn resolve_dashboard_id(service: &Service, args: &Value) -> Result<String> {
    if let Some(id) = args["dashboardId"].as_str().filter(|s| !s.is_empty()) {
        return Ok(id.to_owned());
    }
    Ok(service.store.manifest()?.dashboard_id)
}
