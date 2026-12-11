//! Dedicated Dashboard-level publication workspace service.
//! Workspace root layout:
//!   current.sqlite3
//!   dashboards/<dashboardId>/{dashboard.json, pages/<pageId>/{page.json, annotations.sqlite3, ...}, collector/, data/{data.sqlite3, data.duckdb}}
//! Run root layout:
//!   operations.sqlite3
//!   publication-inbox/
use super::{
    assets, cloud,
    error::{require, Error, Result},
    exports, page_annotations, project_store,
    publication::{self, DashboardBundle},
    publication_collector::{self as collector, RunnerConfig},
    publication_schedule::{next_run_at, Schedule},
    serialization::{unix_seconds, utcnow},
    service::{has_live, string, Service},
    validation::is_lower_hex,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{header, Method, StatusCode},
    response::Response,
    Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use http_body_util::BodyExt;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Digest;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    env,
    fs::{self, File},
    io::Seek,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const WORKSPACE_DB_FILE: &str = "current.sqlite3";
const MAX_JSON_BODY: usize = 16 * 1024 * 1024;
const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;

type ReaderAccess = (String, String, String, Vec<u8>, Vec<u8>);
type DashboardAccessRow = (String, String, String, String, Vec<u8>, Vec<u8>);
type ManagementRow = (String, String, String, String, String, Option<i64>, Vec<u8>);
type CollectionStatusRow = (Vec<u8>, Option<i64>, String, Option<String>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub root: PathBuf,
    pub run_root: PathBuf,
    pub service_uid: u32,
    pub listen: SocketAddr,
    pub public_url: String,
    pub manager_token_env: Option<String>,
    pub manager_token: Option<String>,
    pub reader_token_env: Option<String>,
    pub runner: Option<RunnerConfig>,
}

pub struct Workspace {
    pub root: PathBuf,
    pub run_root: PathBuf,
    pub public_url: String,
    manager: String,
    reader: Option<String>,
    runner: Option<RunnerConfig>,
    inbox: Option<PathBuf>,
    collecting: Mutex<HashSet<String>>,
    /// One dedicated Service/LocalData per published Dashboard (`dashboards/<dashboardId>/data/`).
    services: Mutex<HashMap<String, Arc<Service>>>,
    _lock: File,
}

fn invalid(msg: &str) -> Error {
    Error::new("INVALID_CONFIG", msg)
}

fn not_found() -> Error {
    Error::new("NOT_FOUND", "页面不存在或没有访问权限").with_status(404)
}

fn secret(key: &str) -> Result<String> {
    let value = env::var(key).map_err(|_| invalid("工作区访问凭据未配置"))?;
    validate_secret(value)
}

fn validate_secret(value: String) -> Result<String> {
    require(
        value.len() >= 24,
        "工作区令牌至少需要 24 个字符",
        "INVALID_CONFIG",
    )?;
    Ok(value)
}

fn private_root(path: &Path, uid: u32, marker: &str) -> Result<PathBuf> {
    require(
        path.is_absolute(),
        "工作区目录必须是绝对路径",
        "INVALID_CONFIG",
    )?;
    if !path.exists() {
        exports::private_directory(path)?;
    }
    let path = path.canonicalize()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let meta = fs::metadata(&path)?;
        require(
            meta.is_dir() && meta.uid() == uid && meta.mode() & 0o077 == 0,
            "工作区目录必须由配置的服务账户持有，权限为 0700",
            "INVALID_CONFIG",
        )?;
    }
    let sentinel = path.join(marker);
    if !sentinel.is_file() {
        require(
            fs::read_dir(&path)?.next().is_none(),
            "工作区初始化需要专用空目录",
            "INVALID_CONFIG",
        )?;
        File::create_new(&sentinel)?;
    }
    Ok(path)
}

impl Workspace {
    pub fn open(settings: Settings) -> Result<Self> {
        publication::validate_workspace_url(&settings.public_url)?;
        require(
            !cloud::cloud_enabled()?,
            "发布服务使用独立本机存储",
            "INVALID_CONFIG",
        )?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let proof = tempfile::tempfile()?;
            require(
                settings.service_uid != 0 && proof.metadata()?.uid() == settings.service_uid,
                "请使用指定的非 root 发布服务账户启动",
                "INVALID_CONFIG",
            )?;
        }
        let root = super::server::absolute_path(&settings.root)?;
        let run_root = super::server::absolute_path(&settings.run_root)?;
        require(
            !root.starts_with(&run_root)
                && !run_root.starts_with(&root)
                && !root
                    .ancestors()
                    .chain(run_root.ancestors())
                    .any(|p| p.join("charts-project.json").exists()),
            "正式区、运行区和作者项目必须使用独立目录",
            "INVALID_CONFIG",
        )?;
        let root = private_root(&root, settings.service_uid, publication::MARKER)?;
        let run_root = private_root(&run_root, settings.service_uid, ".charts-publication-run")?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join("service.lock"))?;
        lock.try_lock()
            .map_err(|_| invalid("已有发布进程管理此目录"))?;
        let manager = match (
            settings.manager_token,
            settings.manager_token_env.as_deref(),
        ) {
            (Some(token), None) => validate_secret(token)?,
            (None, Some(env_name)) => secret(env_name)?,
            _ => return Err(invalid("工作区须配置 managerToken 或 managerTokenEnv 之一")),
        };
        let reader = settings
            .reader_token_env
            .as_deref()
            .map(secret)
            .transpose()?;
        if let Some(runner) = &settings.runner {
            require(
                runner.run_root.canonicalize().ok().as_deref() == Some(run_root.as_path()),
                "采集运行目录须与 runRoot 一致",
                "INVALID_CONFIG",
            )?;
            for env_name in &runner.environment {
                require(
                    Some(env_name.as_str()) != settings.manager_token_env.as_deref()
                        && Some(env_name.as_str()) != settings.reader_token_env.as_deref(),
                    "采集环境变量不能包含工作区管理或读取令牌",
                    "INVALID_CONFIG",
                )?;
            }
        }
        let inbox = if settings.listen.ip().is_loopback()
            && publication::local_publication_url(&settings.public_url)
        {
            let dir = run_root.join("publication-inbox");
            exports::private_directory(&dir)?;
            Some(dir)
        } else {
            None
        };

        let ws = Self {
            root,
            run_root,
            public_url: settings.public_url.trim_end_matches('/').to_owned(),
            manager,
            reader,
            runner: settings.runner,
            inbox,
            collecting: Mutex::new(HashSet::new()),
            services: Mutex::new(HashMap::new()),
            _lock: lock,
        };
        ws.init_databases()?;
        Ok(ws)
    }

    fn init_databases(&self) -> Result<()> {
        let db = self.open_workspace_db()?;
        db.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS dashboards (
                id TEXT PRIMARY KEY,
                access_key TEXT NOT NULL,
                current_version TEXT NOT NULL,
                generation TEXT NOT NULL,
                title TEXT NOT NULL,
                product TEXT NOT NULL,
                default_page TEXT NOT NULL,
                page_order TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                due INTEGER,
                bundle BLOB NOT NULL,
                pages_blob BLOB NOT NULL
            );
            CREATE TABLE IF NOT EXISTS refresh_schedules (
                dashboard_id TEXT PRIMARY KEY,
                seconds INTEGER NOT NULL,
                rule TEXT
            );
            CREATE TABLE IF NOT EXISTS saved_queries (
                dashboard_id TEXT NOT NULL,
                page_id TEXT NOT NULL,
                scope TEXT NOT NULL,
                name TEXT NOT NULL,
                conditions TEXT NOT NULL,
                PRIMARY KEY (dashboard_id, page_id, scope, name)
            );
            CREATE TABLE IF NOT EXISTS reader_table_settings (
                dashboard_id TEXT NOT NULL,
                page_id TEXT NOT NULL,
                component TEXT NOT NULL,
                settings TEXT NOT NULL,
                PRIMARY KEY (dashboard_id, page_id, component)
            );
            ",
        )?;
        let ops = self.open_ops_db()?;
        ops.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dashboard_id TEXT NOT NULL,
                started TEXT NOT NULL,
                duration_ms INTEGER NOT NULL,
                status TEXT NOT NULL,
                error TEXT,
                trigger_kind TEXT,
                data_version TEXT,
                error_code TEXT,
                full_run INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS runs_dashboard ON runs(dashboard_id, id);
            ",
        )?;
        let has_error_code: bool = ops.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('runs') WHERE name = 'error_code')",
            [],
            |row| row.get(0),
        )?;
        if !has_error_code {
            ops.execute_batch(
                "BEGIN;
                 ALTER TABLE runs ADD COLUMN error_code TEXT;
                 ALTER TABLE runs ADD COLUMN full_run INTEGER NOT NULL DEFAULT 0;
                 COMMIT;",
            )?;
        }
        Ok(())
    }

    fn open_workspace_db(&self) -> Result<Connection> {
        let db = Connection::open(self.root.join(WORKSPACE_DB_FILE))?;
        db.busy_timeout(Duration::from_secs(15))?;
        db.execute_batch("PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;")?;
        Ok(db)
    }

    fn open_ops_db(&self) -> Result<Connection> {
        let db = Connection::open(self.run_root.join("operations.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(15))?;
        Ok(db)
    }

    pub fn dashboard_dir(&self, dashboard_id: &str) -> PathBuf {
        self.root.join("dashboards").join(dashboard_id)
    }

    pub fn dashboard_service(&self, dashboard_id: &str) -> Result<Arc<Service>> {
        project_store::validate_id(dashboard_id, "dashboardId")?;
        let mut map = self
            .services
            .lock()
            .map_err(|_| Error::new("INTERNAL_ERROR", "Dashboard service lock failed"))?;
        if let Some(existing) = map.get(dashboard_id) {
            return Ok(existing.clone());
        }
        let data_dir = self.dashboard_dir(dashboard_id).join("data");
        fs::create_dir_all(&data_dir)?;
        let svc_run = self.run_root.join("services").join(dashboard_id);
        fs::create_dir_all(&svc_run)?;
        let service = Arc::new(Service::new_for_publication(&svc_run, &data_dir)?);
        map.insert(dashboard_id.to_owned(), service.clone());
        Ok(service)
    }

    fn view_url(&self, dashboard_id: &str, access_key: &str) -> String {
        format!("{}/dashboard/{dashboard_id}/{access_key}/", self.public_url)
    }

    #[allow(clippy::too_many_arguments)]
    fn record_run(
        &self,
        dashboard_id: &str,
        started: &str,
        duration_ms: u128,
        trigger_kind: &str,
        result: &Result<Value>,
        full_run: bool,
    ) {
        let (status, error, error_code, data_version) = match result {
            Ok(receipt) => ("succeeded", None, None, receipt["dataVersion"].as_str()),
            Err(error) => (
                "failed",
                Some(error.message.as_str()),
                Some(error.code.as_str()),
                None,
            ),
        };
        if let Ok(db) = self.open_ops_db() {
            let _ = db.execute(
                "INSERT INTO runs(dashboard_id, started, duration_ms, status, error, trigger_kind, data_version, error_code, full_run)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    dashboard_id,
                    started,
                    duration_ms as i64,
                    status,
                    error,
                    trigger_kind,
                    data_version,
                    error_code,
                    full_run,
                ],
            );
        }
    }

    fn recent_runs(&self, dashboard_id: &str, limit: i64) -> Result<Vec<Value>> {
        let db = self.open_ops_db()?;
        let mut stmt = db.prepare(
            "SELECT id, started, duration_ms, status, error, trigger_kind, data_version, error_code, full_run
             FROM runs WHERE dashboard_id = ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let mut rows = stmt.query(params![dashboard_id, limit])?;
        let mut list = Vec::new();
        while let Some(row) = rows.next()? {
            list.push(json!({
                "id": row.get::<_, i64>(0)?,
                "started": row.get::<_, String>(1)?,
                "durationMs": row.get::<_, i64>(2)?,
                "status": row.get::<_, String>(3)?,
                "error": row.get::<_, Option<String>>(4)?,
                "triggerKind": row.get::<_, Option<String>>(5)?,
                "dataVersion": row.get::<_, Option<String>>(6)?,
                "errorCode": row.get::<_, Option<String>>(7)?,
                "fullRun": row.get::<_, bool>(8)?,
            }));
        }
        Ok(list)
    }

    /// Materialize the published Dashboard tree under `<root>/dashboards/<dashboardId>/`.
    /// Preserves existing page `annotations.sqlite3` and `data/` while atomically updating declarations.
    fn materialize_dashboard_files(
        &self,
        bundle: &DashboardBundle,
        publication_version: &str,
    ) -> Result<()> {
        let dash_dir = self.dashboard_dir(&bundle.dashboard_id);
        fs::create_dir_all(&dash_dir)?;

        let dashboard_meta = json!({
            "schemaVersion": project_store::SCHEMA_VERSION,
            "dashboardId": bundle.dashboard_id,
            "title": bundle.title,
            "product": bundle.product,
            "defaultPage": bundle.default_page,
            "publicationVersion": publication_version,
            "pages": bundle.pages.iter().map(|p| json!({
                "id": p.page_id,
                "title": p.title
            })).collect::<Vec<_>>(),
            "collector": bundle.collector,
        });
        project_store::write_pretty_json(&dash_dir.join("dashboard.json"), &dashboard_meta)?;

        let pages_root = dash_dir.join("pages");
        fs::create_dir_all(&pages_root)?;
        for page in &bundle.pages {
            let pdir = pages_root.join(&page.page_id);
            fs::create_dir_all(&pdir)?;
            let disk_page = project_store::dehydrate_page_for_disk(&page.document);
            project_store::write_pretty_json(&pdir.join("page.json"), &disk_page)?;
            for (rel, b64) in &page.files_base64 {
                let target = pdir.join(rel);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                let bytes = STANDARD.decode(b64).map_err(|e| {
                    Error::new(
                        "INVALID_PACKAGE",
                        format!("Invalid base64 asset '{rel}': {e}"),
                    )
                })?;
                fs::write(&target, bytes)?;
            }
            // Merge public author annotations into page-level annotations.sqlite3 (preserving reader notes, idempotent).
            page_annotations::merge_author_for_publish(
                &pdir.join("annotations.sqlite3"),
                &page.public_annotations,
                publication_version,
            )?;
        }

        // Write collector files when collector is configured.
        if bundle.collector.is_some() {
            for (rel, content) in &bundle.collector_files {
                let target = dash_dir.join(rel);
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::write(&target, content)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let mode = if bundle.executable_files.contains(rel) {
                        0o755
                    } else {
                        0o644
                    };
                    let _ = fs::set_permissions(&target, fs::Permissions::from_mode(mode));
                }
            }
        }
        Ok(())
    }

    fn validate_and_build_pages(
        &self,
        service: &Service,
        bundle: &DashboardBundle,
        generation: &str,
        publication_version: &str,
    ) -> Result<BTreeMap<String, Value>> {
        project_store::validate_id(&bundle.dashboard_id, "dashboardId")?;
        require(
            !bundle.pages.is_empty(),
            "Dashboard bundle must contain at least one page",
            "INVALID_PACKAGE",
        )?;
        require(
            bundle
                .pages
                .iter()
                .any(|p| p.page_id == bundle.default_page),
            "defaultPage is missing from bundle pages",
            "INVALID_PACKAGE",
        )?;
        if let Some(spec) = &bundle.collector {
            if let Some(runner) = &self.runner {
                collector::validate(&bundle.collector_files, spec, runner)?;
            }
            if let Some(schedule) = spec.schedule()? {
                schedule.next_due(unix_seconds())?;
            }
        }
        let mut reader_pages = BTreeMap::new();
        for page in &bundle.pages {
            project_store::validate_id(&page.page_id, "pageId")?;
            if has_live(&page.document) {
                super::live_data::check_sources(&page.document)?;
            }
            publication::check_page_for_publication(service, &page.document)?;
            let reader_doc = publication::build_reader_page(
                service,
                bundle,
                page,
                generation,
                publication_version,
            )?;
            reader_pages.insert(page.page_id.clone(), reader_doc);
        }
        Ok(reader_pages)
    }

    /// Atomically publish or republish an entire Dashboard.
    /// If validation fails at any step, `current.sqlite3` is untouched and readers keep the last good version.
    pub fn publish_dashboard(
        &self,
        bundle: &DashboardBundle,
        expected_generation: Option<&str>,
    ) -> Result<Value> {
        let service = self.dashboard_service(&bundle.dashboard_id)?;
        let generation = Uuid::new_v4().simple().to_string();
        let now = utcnow();
        let mut db = self.open_workspace_db()?;

        // Determine next monotonically increasing publication version label (v1, v2, ...).
        let prev_info: Option<(String, String, String)> = db
            .query_row(
                "SELECT access_key, current_version, generation FROM dashboards WHERE id = ?1",
                [&bundle.dashboard_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;

        if let Some(expected) = expected_generation {
            require(
                prev_info.as_ref().is_some_and(|(_, _, g)| g == expected),
                "Dashboard was updated concurrently",
                "PUBLICATION_CHANGED",
            )
            .map_err(|e| e.with_status(409))?;
        }

        let next_num = prev_info
            .as_ref()
            .and_then(|(_, ver, _)| ver.strip_prefix('v'))
            .and_then(|n| n.parse::<u64>().ok())
            .unwrap_or(0)
            + 1;
        let publication_version = format!("v{next_num}");

        // Full validation & reader document construction BEFORE mutating disk or current.sqlite3.
        let reader_pages =
            self.validate_and_build_pages(&service, bundle, &generation, &publication_version)?;
        let packed_bundle = serde_json::to_vec(bundle)?;
        let packed_pages = serde_json::to_vec(&reader_pages)?;
        let page_order_json = serde_json::to_string(&bundle.page_order)?;

        // Compute schedule due time.
        let initial_schedule = match &bundle.collector {
            Some(spec) => spec.schedule()?,
            None => None,
        };
        let computed_due = match &initial_schedule {
            Some(sched) => sched.next_due(unix_seconds())?,
            None => None,
        };

        // Materialize Dashboard directory files and merge page annotations.
        self.materialize_dashboard_files(bundle, &publication_version)?;

        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(expected) = expected_generation {
            let current_gen: Option<String> = tx
                .query_row(
                    "SELECT generation FROM dashboards WHERE id = ?1",
                    [&bundle.dashboard_id],
                    |r| r.get(0),
                )
                .optional()?;
            require(
                current_gen.as_deref() == Some(expected),
                "Dashboard was updated concurrently",
                "PUBLICATION_CHANGED",
            )
            .map_err(|e| e.with_status(409))?;
        }

        let new_access_key = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let effective_key: String = tx.query_row(
            "INSERT INTO dashboards (id, access_key, current_version, generation, title, product, default_page, page_order, updated_at, due, bundle, pages_blob)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
               current_version = excluded.current_version,
               generation = excluded.generation,
               title = excluded.title,
               product = excluded.product,
               default_page = excluded.default_page,
               page_order = excluded.page_order,
               updated_at = excluded.updated_at,
               due = CASE WHEN EXISTS (SELECT 1 FROM refresh_schedules WHERE dashboard_id = excluded.id)
                          THEN dashboards.due ELSE COALESCE(dashboards.due, excluded.due) END,
               bundle = excluded.bundle,
               pages_blob = excluded.pages_blob
             RETURNING access_key",
            params![
                bundle.dashboard_id,
                new_access_key,
                publication_version,
                generation,
                bundle.title,
                bundle.product,
                bundle.default_page,
                page_order_json,
                now,
                computed_due,
                packed_bundle,
                packed_pages
            ],
            |r| r.get(0),
        )?;

        if let Some(sched) = &initial_schedule {
            tx.execute(
                "INSERT INTO refresh_schedules(dashboard_id, seconds, rule) VALUES (?1, ?2, ?3)
                 ON CONFLICT(dashboard_id) DO NOTHING",
                params![
                    bundle.dashboard_id,
                    sched.interval_seconds() as i64,
                    serde_json::to_string(sched)?
                ],
            )?;
        }
        tx.commit()?;

        Ok(json!({
            "ok": true,
            "dashboardId": bundle.dashboard_id,
            "title": bundle.title,
            "defaultPage": bundle.default_page,
            "pageOrder": bundle.page_order,
            "publicationVersion": publication_version,
            "generation": generation,
            "viewUrl": self.view_url(&bundle.dashboard_id, &effective_key),
            "directory": self.root,
        }))
    }

    pub fn list_dashboards(&self, include_keys: bool) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let mut stmt = db.prepare(
            "SELECT id, access_key, current_version, title, product, default_page, page_order, updated_at, due
             FROM dashboards ORDER BY title ASC, id ASC",
        )?;
        let mut rows = stmt.query([])?;
        let mut dashboards = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let key: String = row.get(1)?;
            let page_order: Vec<String> = serde_json::from_str(&row.get::<_, String>(6)?)?;
            let mut item = json!({
                "dashboardId": id,
                "publicationVersion": row.get::<_, String>(2)?,
                "title": row.get::<_, String>(3)?,
                "product": row.get::<_, String>(4)?,
                "defaultPage": row.get::<_, String>(5)?,
                "pageOrder": page_order,
                "updatedAt": row.get::<_, String>(7)?,
                "nextRunAt": next_run_at(row.get::<_, Option<i64>>(8)?),
            });
            if include_keys {
                item["viewUrl"] = json!(self.view_url(&id, &key));
            }
            dashboards.push(item);
        }
        Ok(json!({"dashboards": dashboards}))
    }

    fn verify_reader_access(
        &self,
        db: &Connection,
        dashboard_id: &str,
        key: &str,
    ) -> Result<ReaderAccess> {
        let row: Option<DashboardAccessRow> = db
            .query_row(
                "SELECT access_key, current_version, generation, default_page, bundle, pages_blob
                 FROM dashboards WHERE id = ?1",
                [dashboard_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((stored_key, pub_ver, gen, default_page, bundle, pages_blob)) = row else {
            return Err(not_found());
        };
        if !bool::from(stored_key.as_bytes().ct_eq(key.as_bytes())) {
            return Err(not_found());
        }
        Ok((pub_ver, gen, default_page, bundle, pages_blob))
    }

    fn reader_page(
        &self,
        dashboard_id: &str,
        key: &str,
        requested_page: Option<&str>,
    ) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let (_, generation, default_page, _, pages_blob) =
            self.verify_reader_access(&db, dashboard_id, key)?;
        let pages: BTreeMap<String, Value> = serde_json::from_slice(&pages_blob)?;
        let target_page = requested_page
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&default_page);
        let mut doc = pages.get(target_page).cloned().ok_or_else(not_found)?;
        // Attach current page annotations (author public + reader) so initial load has them.
        let ann_path = self
            .dashboard_dir(dashboard_id)
            .join("pages")
            .join(target_page)
            .join("annotations.sqlite3");
        let annotations = json!(page_annotations::list(&ann_path, None, None)?);
        doc["manifest"]["annotations"] = annotations.clone();
        doc["annotations"] = annotations;
        doc["annotationAccess"] =
            publication::reader_annotation_access(dashboard_id, target_page, &generation);
        doc["pageAssetsEndpoint"] = json!(format!("pages/{target_page}/assets"));
        let mut settings_stmt = db.prepare(
            "SELECT component, settings FROM reader_table_settings
             WHERE dashboard_id = ?1 AND page_id = ?2",
        )?;
        let mut settings_map = serde_json::Map::new();
        let mut s_rows = settings_stmt.query(params![dashboard_id, target_page])?;
        while let Some(row) = s_rows.next()? {
            let component: String = row.get(0)?;
            let raw: String = row.get(1)?;
            if let Ok(parsed @ Value::Object(_)) = serde_json::from_str::<Value>(&raw) {
                settings_map.insert(component, parsed);
            }
        }
        doc["readerTableSettings"] = Value::Object(settings_map);
        Ok(doc)
    }

    fn read_page_data(
        &self,
        dashboard_id: &str,
        key: &str,
        page_id: &str,
        generation: &str,
        tool: &str,
        args: &Value,
    ) -> Result<Response> {
        require(
            matches!(
                tool,
                "page_view" | "page_filter_options" | "component_data" | "dataset_export"
            ),
            "Unsupported reader query tool",
            "INVALID_REQUEST",
        )?;
        let db = self.open_workspace_db()?;
        let (_, current_gen, _, bundle_blob, _) =
            self.verify_reader_access(&db, dashboard_id, key)?;
        require(
            current_gen == generation,
            "看板已更新，请刷新页面",
            "PUBLICATION_CHANGED",
        )
        .map_err(|e| e.with_status(409))?;
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        let page = bundle
            .pages
            .iter()
            .find(|p| p.page_id == page_id)
            .ok_or_else(not_found)?;
        let service = self.dashboard_service(dashboard_id)?;
        let mut req = args.clone();
        if let Some(obj) = req.as_object_mut() {
            obj.insert("pageId".to_owned(), json!(page_id));
            obj.insert(
                "expectedRevision".to_owned(),
                page.document["revision"].clone(),
            );
            // Reader freshness is enforced by `generation` above; strip Dashboard-level
            // `dataVersion` so `Service::reading_document` does not compare it against
            // a single-page snapshot hash.
            obj.remove("dataVersion");
        }
        if tool == "dataset_export" {
            let result = service.execute(tool, &req, Some(&page.document))?;
            let path = Path::new(string(&result["export"], "path")?);
            let file = File::open(path);
            // This export belongs to this response. The open handle streams its contents.
            fs::remove_dir_all(path.parent().expect("dataset export directory"))?;
            let file = file?;
            return Ok(Response::builder()
                .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::CONTENT_LENGTH, file.metadata()?.len())
                .body(Body::from_stream(tokio_util::io::ReaderStream::new(
                    tokio::fs::File::from_std(file),
                )))
                .unwrap());
        }
        let mut result = service.execute(tool, &req, Some(&page.document))?;
        if tool == "page_view" && req["compactRecords"] == true {
            super::service::compact_records(&mut result);
        }
        Ok(json_response(result))
    }

    fn page_annotations_http(
        &self,
        dashboard_id: &str,
        key: &str,
        page_id: &str,
        generation: &str,
        body: Option<&Value>,
    ) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let (pub_ver, current_gen, _, bundle_blob, _) =
            self.verify_reader_access(&db, dashboard_id, key)?;
        require(
            current_gen == generation,
            "看板已更新，请刷新页面",
            "PUBLICATION_CHANGED",
        )
        .map_err(|e| e.with_status(409))?;
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        let page = bundle
            .pages
            .iter()
            .find(|p| p.page_id == page_id)
            .ok_or_else(not_found)?;
        let ann_path = self
            .dashboard_dir(dashboard_id)
            .join("pages")
            .join(page_id)
            .join("annotations.sqlite3");

        if let Some(payload) = body {
            if let Some(append) = payload.get("append") {
                let mut note = append.clone();
                if let Some(cid) = note.get("componentId").and_then(Value::as_str) {
                    require(
                        page.document["manifest"]["components"].get(cid).is_some(),
                        "Unknown componentId on published page",
                        "INVALID_ARGUMENT",
                    )?;
                }
                if let Some(obj) = note.as_object_mut() {
                    let author_name = payload["authorName"]
                        .as_str()
                        .or_else(|| obj.get("author").and_then(|a| a["name"].as_str()))
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("访客")
                        .to_owned();
                    obj.insert(
                        "author".to_owned(),
                        json!({"name": author_name, "verified": false}),
                    );
                }
                let saved = page_annotations::append(
                    &ann_path,
                    note,
                    "reader",
                    "public",
                    Some(&pub_ver),
                    Some(200),
                )?;
                let notes = page_annotations::list(&ann_path, None, None)?;
                return Ok(json!({
                    "pageId": page_id,
                    "publicationVersion": pub_ver,
                    "revision": page.document["revision"],
                    "annotation": saved,
                    "annotations": notes,
                }));
            }
            let expected = payload
                .get("expectedAnnotations")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    Error::new("INVALID_ARGUMENT", "expectedAnnotations must be an array")
                })?;
            let next = payload
                .get("annotations")
                .and_then(Value::as_array)
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "annotations must be an array"))?
                .clone();
            let notes = page_annotations::manage_published_notes(
                &ann_path,
                expected,
                next,
                &pub_ver,
                &page.document["manifest"]["components"],
            )?;
            return Ok(json!({
                "pageId": page_id,
                "publicationVersion": pub_ver,
                "revision": page.document["revision"],
                "annotations": notes
            }));
        }

        let notes = page_annotations::list(&ann_path, None, None)?;
        Ok(json!({
            "pageId": page_id,
            "publicationVersion": pub_ver,
            "revision": page.document["revision"],
            "annotations": notes,
            "count": notes.len()
        }))
    }

    pub fn page_reader_feedback(&self, dashboard_id: &str, page_id: &str) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM dashboards WHERE id = ?1)",
            [dashboard_id],
            |r| r.get(0),
        )?;
        require(exists, "Published Dashboard not found", "NOT_FOUND")
            .map_err(|e| e.with_status(404))?;
        let ann_path = self
            .dashboard_dir(dashboard_id)
            .join("pages")
            .join(page_id)
            .join("annotations.sqlite3");
        let reader_notes = page_annotations::list(&ann_path, Some("reader"), None)?;
        Ok(json!({
            "dashboardId": dashboard_id,
            "pageId": page_id,
            "annotations": reader_notes,
            "count": reader_notes.len()
        }))
    }

    fn management_info(&self, dashboard_id: &str) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let row: Option<ManagementRow> = db
            .query_row(
                "SELECT access_key, current_version, title, default_page, updated_at, due, bundle
                 FROM dashboards WHERE id = ?1",
                [dashboard_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((key, pub_ver, title, default_page, updated_at, due, bundle_blob)) = row else {
            return Err(not_found());
        };
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        let schedule: Option<Value> = db
            .query_row(
                "SELECT rule FROM refresh_schedules WHERE dashboard_id = ?1",
                [dashboard_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok());
        let runs = self.recent_runs(dashboard_id, 20)?;
        Ok(json!({
            "dashboardId": dashboard_id,
            "title": title,
            "defaultPage": default_page,
            "publicationVersion": pub_ver,
            "viewUrl": self.view_url(dashboard_id, &key),
            "updatedAt": updated_at,
            "nextRunAt": next_run_at(due),
            "schedule": schedule,
            "summary": bundle.summary(),
            "runs": runs,
        }))
    }

    fn collection_status(&self, dashboard_id: &str) -> Result<Value> {
        let db = self.open_workspace_db()?;
        let row: Option<CollectionStatusRow> = db
            .query_row(
                "SELECT d.bundle, d.due, d.updated_at, s.rule FROM dashboards d
                 LEFT JOIN refresh_schedules s ON s.dashboard_id = d.id WHERE d.id = ?1",
                [dashboard_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((bundle_blob, due, updated_at, rule)) = row else {
            return Err(
                Error::new("DASHBOARD_NOT_PUBLISHED", "此看板尚未发布到该工作区").with_status(404),
            );
        };
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        let runs = self.recent_runs(dashboard_id, 20)?;
        let logs: Vec<_> = runs
            .iter()
            .map(|run| {
                let full_run = run["fullRun"] == true;
                let error_code = run["errorCode"].as_str().or(match run["error"].as_str() {
                    Some("collector timed out") => Some("COLLECTOR_TIMEOUT"),
                    Some("container operation failed" | "collector did not exit successfully") => {
                        Some("COLLECTOR_FAILED")
                    }
                    _ => None,
                });
                json!({
                    "startedAt": full_run.then(|| &run["started"]),
                    "durationMs": full_run.then(|| &run["durationMs"]),
                    "trigger": run["triggerKind"],
                    "status": if run["status"] == "succeeded" { "success" } else { "failed" },
                    "error": run["error"],
                    "errorCode": error_code,
                })
            })
            .collect();
        let schedule: Option<Schedule> = rule.as_deref().map(serde_json::from_str).transpose()?;
        let data_updated_at = bundle
            .pages
            .iter()
            .filter_map(|page| page.document["snapshot"]["updatedAt"].as_str())
            .max();
        Ok(json!({
            "dashboardId": dashboard_id,
            "state": "published",
            "configured": bundle.collector.is_some(),
            "canCollect": bundle.collector.is_some() && self.runner.is_some(),
            "collector": bundle.collector,
            "schedule": schedule,
            "nextRunAt": next_run_at(due),
            "updatedAt": updated_at,
            "dataUpdatedAt": data_updated_at,
            "logs": logs,
            "runs": runs,
        }))
    }

    fn update_schedule(&self, dashboard_id: &str, body: &Value) -> Result<Value> {
        let enabled = body["enabled"]
            .as_bool()
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "enabled must be a boolean"))?;
        let mut db = self.open_workspace_db()?;
        let bundle_blob: Option<Vec<u8>> = db
            .query_row(
                "SELECT bundle FROM dashboards WHERE id = ?1",
                [dashboard_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(bundle_blob) = bundle_blob else {
            return Err(not_found());
        };
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        require(
            bundle.collector.is_some(),
            "该 Dashboard 未配置采集器",
            "INVALID_SCHEDULE",
        )?;

        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let saved_rule: Option<String> = tx
            .query_row(
                "SELECT rule FROM refresh_schedules WHERE dashboard_id = ?1",
                [dashboard_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();
        let schedule = if let Some(cron) = body.get("cron") {
            let spec: super::publication_schedule::CronSpec = serde_json::from_value(cron.clone())?;
            Schedule::cron(&spec)
        } else if let Some(seconds) = body["intervalSeconds"].as_u64() {
            Schedule::interval(seconds)
        } else if let Some(rule) = saved_rule {
            serde_json::from_str(&rule)?
        } else {
            bundle
                .collector
                .as_ref()
                .unwrap()
                .schedule()?
                .unwrap_or_else(|| Schedule::interval(3600))
        };
        let schedule = schedule.with_enabled(enabled);
        let due = schedule.next_due(unix_seconds())?;
        tx.execute(
            "INSERT INTO refresh_schedules(dashboard_id, seconds, rule) VALUES (?1, ?2, ?3)
             ON CONFLICT(dashboard_id) DO UPDATE SET seconds = excluded.seconds, rule = excluded.rule",
            params![
                dashboard_id,
                schedule.interval_seconds() as i64,
                serde_json::to_string(&schedule)?
            ],
        )?;
        tx.execute(
            "UPDATE dashboards SET due = ?1 WHERE id = ?2",
            params![due, dashboard_id],
        )?;
        tx.commit()?;
        Ok(json!({
            "ok": true,
            "dashboardId": dashboard_id,
            "schedule": schedule,
            "nextRunAt": next_run_at(due)
        }))
    }

    fn due(&self, at: i64) -> Result<Vec<String>> {
        let db = self.open_workspace_db()?;
        let mut stmt = db.prepare(
            "SELECT id FROM dashboards WHERE due IS NOT NULL AND due <= ?1 ORDER BY due ASC",
        )?;
        let mut rows = stmt.query([at])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            ids.push(row.get(0)?);
        }
        Ok(ids)
    }

    /// Apply collected NDJSON dataset outputs from `output_dir` to the entire Dashboard atomically.
    /// Every dataset declared across all pages is validated and imported into `dashboards/<id>/data/data.duckdb`.
    /// All pages switch together in a single transaction; any failure preserves the previous version untouched.
    pub fn apply_collected_output(
        &self,
        dashboard_id: &str,
        output_dir: &Path,
        trigger_kind: &str,
    ) -> Result<Value> {
        let started = utcnow();
        let timer = Instant::now();
        let result = self.apply_output(dashboard_id, output_dir, None);
        self.record_run(
            dashboard_id,
            &started,
            timer.elapsed().as_millis(),
            trigger_kind,
            &result,
            false,
        );
        result
    }

    fn apply_output(
        &self,
        dashboard_id: &str,
        output_dir: &Path,
        started_generation: Option<&str>,
    ) -> Result<Value> {
        let result = (|| -> Result<(Value, String)> {
            let db = self.open_workspace_db()?;
            let row: Option<(Vec<u8>, String)> = db
                .query_row(
                    "SELECT bundle, generation FROM dashboards WHERE id = ?1",
                    [dashboard_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((bundle_blob, expected_generation)) = row else {
                return Err(not_found());
            };
            require(
                started_generation.is_none_or(|generation| generation == expected_generation),
                "Dashboard was updated concurrently",
                "PUBLICATION_CHANGED",
            )
            .map_err(|error| error.with_status(409))?;
            let mut bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
            let service = self.dashboard_service(dashboard_id)?;

            // Collect union of all snapshot datasets required across every Page in the Dashboard.
            let mut required_datasets: BTreeMap<String, Value> = BTreeMap::new();
            for page in &bundle.pages {
                if let Some(datasets) = page.document["manifest"]["datasets"].as_object() {
                    for (ds_id, meta) in datasets {
                        if meta["mode"] == "live" {
                            continue;
                        }
                        if let Some(existing_fields) = required_datasets.get(ds_id) {
                            require(
                                existing_fields == &meta["fields"],
                                format!(
                                    "Dataset '{ds_id}' has conflicting field schemas across pages"
                                ),
                                "DATA_CONFLICT",
                            )?;
                        } else {
                            required_datasets.insert(ds_id.clone(), meta["fields"].clone());
                        }
                    }
                }
            }

            // Validate and import every required dataset into this Dashboard's dedicated DuckDB.
            let mut imported_refs: BTreeMap<String, Value> = BTreeMap::new();
            for (ds_id, fields) in &required_datasets {
                let file_path = output_dir.join(format!("dataset-{ds_id}.ndjson"));
                require(
                    file_path.is_file(),
                    format!("采集输出缺少必需的数据集文件 dataset-{ds_id}.ndjson"),
                    "COLLECTOR_OUTPUT_MISSING",
                )?;
                let reference =
                    collector::read_dataset_stream(&file_path, fields, &service.store.data)?;
                imported_refs.insert(ds_id.clone(), reference);
            }

            let updated_at = utcnow();
            let mut version_parts = Vec::new();
            for (ds_id, reference) in &imported_refs {
                version_parts.push(format!(
                    "{ds_id}:{}",
                    reference["version"].as_str().unwrap_or("")
                ));
            }
            let combined_data_version = format!(
                "{:x}",
                sha2::Sha256::digest(version_parts.join(",").as_bytes())
            );

            for page in &mut bundle.pages {
                if let Some(datasets) = page.document["manifest"]["datasets"].as_object() {
                    let ds_ids: Vec<String> = datasets.keys().cloned().collect();
                    for ds_id in ds_ids {
                        if let Some(reference) = imported_refs.get(&ds_id) {
                            page.document["snapshot"]["datasetRefs"][&ds_id] = reference.clone();
                        }
                    }
                }
                page.document["snapshot"]["updatedAt"] = json!(updated_at);
                page.document["dataVersion"] = json!(combined_data_version);
            }

            let receipt = self.publish_dashboard(&bundle, Some(&expected_generation))?;
            Ok((receipt, combined_data_version))
        })();

        let (mut receipt, data_version) = result?;
        receipt["dataVersion"] = json!(data_version);
        Ok(receipt)
    }

    pub fn collect(&self, dashboard_id: &str, scheduled_at: Option<i64>) -> Result<Value> {
        {
            let mut busy = self
                .collecting
                .lock()
                .map_err(|_| Error::new("INTERNAL_ERROR", "Collector lock failed"))?;
            require(
                busy.insert(dashboard_id.to_owned()),
                "该 Dashboard 正在采集中",
                "COLLECTOR_BUSY",
            )?;
        }
        struct Guard<'a>(&'a Workspace, String);
        impl Drop for Guard<'_> {
            fn drop(&mut self) {
                if let Ok(mut busy) = self.0.collecting.lock() {
                    busy.remove(&self.1);
                }
            }
        }
        let _guard = Guard(self, dashboard_id.to_owned());

        let started = utcnow();
        let timer = Instant::now();
        let trigger_kind = if scheduled_at.is_some() {
            "scheduled"
        } else {
            "manual"
        };

        let mut db = self.open_workspace_db()?;
        let row: Option<(Vec<u8>, String, Option<i64>)> = db
            .query_row(
                "SELECT bundle, generation, due FROM dashboards WHERE id = ?1",
                [dashboard_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((bundle_blob, generation, current_due)) = row else {
            return Err(not_found());
        };
        let bundle: DashboardBundle = serde_json::from_slice(&bundle_blob)?;
        let spec = bundle
            .collector
            .as_ref()
            .ok_or_else(|| Error::new("INVALID_COLLECTOR", "该 Dashboard 未配置采集器"))?;
        let runner = self
            .runner
            .as_ref()
            .ok_or_else(|| invalid("目标工作区尚未配置采集环境"))?;

        // Advance `due` before invoking collector so a failure never causes tight-loop retries.
        let schedule: Option<Schedule> = db
            .query_row(
                "SELECT rule FROM refresh_schedules WHERE dashboard_id = ?1",
                [dashboard_id],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
            .or_else(|| spec.schedule().ok().flatten());
        if let Some(at) = scheduled_at {
            if current_due.is_none_or(|d| d > at) {
                return Ok(json!({"skipped": true}));
            }
        }
        if let Some(sched) = &schedule {
            let next_due = sched.next_due(unix_seconds())?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let advanced = tx.execute(
                "UPDATE dashboards SET due = ?1 WHERE id = ?2 AND generation = ?3 AND due IS ?4",
                params![next_due, dashboard_id, generation, current_due],
            )?;
            tx.commit()?;
            if scheduled_at.is_some() && (advanced == 0 || next_due.is_none()) {
                return Ok(json!({"skipped": true}));
            }
        }

        let run_result = collector::collect(
            &bundle.collector_files,
            &bundle.executable_files,
            spec,
            runner,
            |output_dir| self.apply_output(dashboard_id, output_dir, Some(&generation)),
        );
        self.record_run(
            dashboard_id,
            &started,
            timer.elapsed().as_millis(),
            trigger_kind,
            &run_result,
            true,
        );
        run_result
    }

    fn saved_queries_http(
        &self,
        dashboard_id: &str,
        key: &str,
        page_id: &str,
        generation: &str,
        action: &str,
        body: &Value,
    ) -> Result<Value> {
        let mut db = self.open_workspace_db()?;
        let (_, current_gen, _, _, _) = self.verify_reader_access(&db, dashboard_id, key)?;
        require(
            current_gen == generation,
            "看板已更新，请刷新页面",
            "PUBLICATION_CHANGED",
        )
        .map_err(|e| e.with_status(409))?;
        let scope = body["tableId"].as_str().unwrap_or("");
        match action {
            "list" => {
                let mut stmt = db.prepare(
                    "SELECT name, conditions FROM saved_queries
                     WHERE dashboard_id = ?1 AND page_id = ?2 AND scope = ?3 ORDER BY name",
                )?;
                let mut rows = stmt.query(params![dashboard_id, page_id, scope])?;
                let mut queries = Vec::new();
                while let Some(row) = rows.next()? {
                    queries.push(json!({
                        "name": row.get::<_, String>(0)?,
                        "conditions": serde_json::from_str::<Value>(&row.get::<_, String>(1)?)?
                    }));
                }
                Ok(json!({"queries": queries}))
            }
            "save" | "overwrite" => {
                let name = string(body, "name")?.trim();
                require(!name.is_empty(), "请输入查询名称", "INVALID_ARGUMENT")?;
                let conditions = serde_json::to_string(&body["conditions"])?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if action == "save" {
                    let n = tx.execute(
                        "INSERT INTO saved_queries VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(dashboard_id, page_id, scope, name) DO NOTHING",
                        params![dashboard_id, page_id, scope, name, conditions],
                    )?;
                    require(n == 1, "已有同名查询，请换一个名称", "ALREADY_EXISTS")?;
                } else {
                    tx.execute(
                        "INSERT INTO saved_queries VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(dashboard_id, page_id, scope, name) DO UPDATE SET conditions = excluded.conditions",
                        params![dashboard_id, page_id, scope, name, conditions],
                    )?;
                }
                tx.commit()?;
                Ok(json!({"saved": true}))
            }
            "delete" => {
                let name = string(body, "name")?.trim();
                db.execute(
                    "DELETE FROM saved_queries WHERE dashboard_id = ?1 AND page_id = ?2 AND scope = ?3 AND name = ?4",
                    params![dashboard_id, page_id, scope, name],
                )?;
                Ok(json!({"saved": true, "deleted": true}))
            }
            "rename" => {
                let name = string(body, "name")?.trim();
                let new_name = string(body, "newName")?.trim();
                require(!new_name.is_empty(), "请输入查询名称", "INVALID_ARGUMENT")?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let name_taken: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM saved_queries WHERE dashboard_id = ?1
                     AND page_id = ?2 AND scope = ?3 AND name = ?4 AND name <> ?5)",
                    params![dashboard_id, page_id, scope, new_name, name],
                    |row| row.get(0),
                )?;
                require(!name_taken, "已有同名查询，请换一个名称", "ALREADY_EXISTS")?;
                let changed = tx.execute(
                    "UPDATE saved_queries SET name = ?5 WHERE dashboard_id = ?1
                     AND page_id = ?2 AND scope = ?3 AND name = ?4",
                    params![dashboard_id, page_id, scope, name, new_name],
                )?;
                require(changed == 1, "查询已不存在，请刷新历史", "NOT_FOUND")?;
                tx.commit()?;
                Ok(json!({"saved": true}))
            }
            _ => Err(Error::new(
                "INVALID_REQUEST",
                "Unsupported saved query action",
            )),
        }
    }

    fn save_table_settings(
        &self,
        dashboard_id: &str,
        key: &str,
        page_id: &str,
        generation: &str,
        body: &Value,
    ) -> Result<Value> {
        let mut db = self.open_workspace_db()?;
        let (_, current_gen, _, _, _) = self.verify_reader_access(&db, dashboard_id, key)?;
        require(
            current_gen == generation,
            "看板已更新，请刷新页面",
            "PUBLICATION_CHANGED",
        )
        .map_err(|e| e.with_status(409))?;
        let component = string(body, "componentId")?;
        let settings = body.get("settings").unwrap_or(body);
        let columns = super::service::array(settings, "columns")?;
        let visible = super::service::array(settings, "visible")?;
        require(
            (settings.get("columns").is_some() || settings.get("visible").is_some())
                && columns.iter().all(Value::is_string)
                && visible.iter().all(|col| {
                    col.is_string() && (settings.get("columns").is_none() || columns.contains(col))
                }),
            "列配置须包含有效的列顺序与可见列",
            "INVALID_ARGUMENT",
        )?;
        let settings = Value::Object(
            ["columns", "visible"]
                .into_iter()
                .filter_map(|key| {
                    settings
                        .get(key)
                        .map(|value| (key.to_owned(), value.clone()))
                })
                .collect(),
        )
        .to_string();
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO reader_table_settings VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(dashboard_id, page_id, component) DO UPDATE SET settings = excluded.settings",
            params![dashboard_id, page_id, component, settings],
        )?;
        tx.commit()?;
        Ok(json!({"saved": true}))
    }

    fn reader_asset(&self, bundle: &[u8], page_id: &str, segments: &[&str]) -> Result<Response> {
        let parts = segments
            .iter()
            .map(|part| {
                percent_encoding::percent_decode_str(part)
                    .decode_utf8()
                    .map_err(|_| not_found())
            })
            .collect::<Result<Vec<_>>>()?;
        require(
            !parts.is_empty()
                && parts.iter().all(|part| {
                    !matches!(part.as_ref(), "." | "..") && !part.contains(['/', '\\'])
                }),
            "资源路径无效",
            "INVALID_PATH",
        )?;
        let reference = format!("assets/{}", parts.join("/"));
        let bundle: DashboardBundle = serde_json::from_slice(bundle)?;
        let encoded = bundle
            .pages
            .iter()
            .find(|page| page.page_id == page_id)
            .and_then(|page| page.files_base64.get(&reference))
            .ok_or_else(not_found)?;
        let data = STANDARD
            .decode(encoded)
            .map_err(|error| Error::new("INVALID_PACKAGE", format!("发布资源无法读取: {error}")))?;
        Ok(Response::builder()
            .header(
                header::CONTENT_TYPE,
                mime_guess::from_path(&reference)
                    .first_or_octet_stream()
                    .as_ref(),
            )
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(
                header::CONTENT_SECURITY_POLICY,
                "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
            )
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(data))
            .unwrap())
    }

    fn publish_local(&self, dashboard_id: &str, entry_id: &str) -> Result<Value> {
        let inbox = self.inbox.as_ref().ok_or_else(not_found)?;
        require(
            is_lower_hex(entry_id, 32),
            "Invalid local handoff entry",
            "INVALID_ARGUMENT",
        )?;
        let dir = inbox.join(entry_id);
        let canonical = dir.canonicalize().map_err(|_| not_found())?;
        require(
            canonical.starts_with(inbox) && canonical.is_dir(),
            "Invalid local handoff directory",
            "INVALID_PATH",
        )?;
        let manifest_bytes = fs::read(canonical.join("manifest.json"))?;
        require(
            manifest_bytes.len() <= MAX_JSON_BODY,
            "Publication manifest too large",
            "PAYLOAD_TOO_LARGE",
        )?;
        let bundle: DashboardBundle = serde_json::from_slice(&manifest_bytes)?;
        require(
            bundle.dashboard_id == dashboard_id,
            "Dashboard ID mismatch in publication manifest",
            "INVALID_ARGUMENT",
        )?;
        let service = self.dashboard_service(dashboard_id)?;
        let imported = publication::import_dashboard_database(
            &service.store.data,
            bundle,
            &canonical.join("publication.duckdb"),
        )?;
        self.publish_dashboard(&imported, None)
    }

    fn publish_streamed(&self, dashboard_id: &str, raw_file: File, gzipped: bool) -> Result<Value> {
        let (bundle, temp_duck) =
            publication::unpack_database_package(&self.run_root, raw_file, gzipped)?;
        require(
            bundle.dashboard_id == dashboard_id,
            "Dashboard ID mismatch in publication package",
            "INVALID_ARGUMENT",
        )?;
        let service = self.dashboard_service(dashboard_id)?;
        let imported =
            publication::import_dashboard_database(&service.store.data, bundle, temp_duck.path())?;
        self.publish_dashboard(&imported, None)
    }
}

fn bearer_role(ws: &Workspace, headers: &axum::http::HeaderMap) -> Option<bool> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))?;
    if bool::from(token.as_bytes().ct_eq(ws.manager.as_bytes())) {
        return Some(true);
    }
    if ws
        .reader
        .as_deref()
        .is_some_and(|r| bool::from(token.as_bytes().ct_eq(r.as_bytes())))
    {
        return Some(false);
    }
    None
}

fn json_response(value: Value) -> Response {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(body))
        .unwrap()
}

fn bytes_response(data: Vec<u8>, content_type: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(data))
        .unwrap()
}

fn error_response(err: Error) -> Response {
    let status = StatusCode::from_u16(err.status).unwrap_or(StatusCode::BAD_REQUEST);
    let body = serde_json::to_vec(&err.json()).unwrap_or_else(|_| b"{}".to_vec());
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .body(Body::from(body))
        .unwrap()
}

async fn handle(State(ws): State<Arc<Workspace>>, req: Request) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let query = req.uri().query().unwrap_or("").to_owned();
    let headers = req.headers().clone();

    if method == Method::GET && path == "/health" {
        return json_response(json!({
            "ok": true,
            "role": "publication",
            "release": {"commit": env::var("CHARTS_IMAGE_COMMIT").ok()}
        }));
    }

    let role = bearer_role(&ws, &headers);
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let gzipped = headers
        .get(header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("gzip"));

    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    // Streamed DuckDB publication upload (`PUT /api/dashboards/<dashboardId>`).
    if method == Method::PUT
        && segments.len() == 3
        && segments[0] == "api"
        && segments[1] == "dashboards"
        && content_type == publication::DATABASE_PACKAGE
    {
        if role != Some(true) {
            return error_response(Error::new("FORBIDDEN", "需要工作区管理权限").with_status(403));
        }
        let dashboard_id = segments[2].to_owned();
        let temp_file = match tempfile::tempfile_in(&ws.run_root) {
            Ok(f) => f,
            Err(e) => return error_response(Error::from(e)),
        };
        let mut async_file = tokio::fs::File::from_std(temp_file);
        let mut body_stream = req.into_body();
        let mut written = 0u64;
        while let Some(frame) = body_stream.frame().await {
            let chunk = match frame {
                Ok(f) => match f.into_data() {
                    Ok(bytes) => bytes,
                    Err(_) => continue,
                },
                Err(e) => {
                    return error_response(
                        Error::new("INVALID_REQUEST", e.to_string()).with_status(400),
                    )
                }
            };
            written += chunk.len() as u64;
            if written > MAX_PACKAGE_BYTES {
                return error_response(
                    Error::new("PAYLOAD_TOO_LARGE", "发布包超出大小限制").with_status(413),
                );
            }
            if let Err(e) = async_file.write_all(&chunk).await {
                return error_response(Error::from(e));
            }
        }
        if let Err(e) = async_file.flush().await {
            return error_response(Error::from(e));
        }
        let mut std_file = async_file.into_std().await;
        if let Err(e) = std_file.rewind() {
            return error_response(Error::from(e));
        }
        let ws_clone = ws.clone();
        let res = tokio::task::spawn_blocking(move || {
            ws_clone.publish_streamed(&dashboard_id, std_file, gzipped)
        })
        .await;
        return match res {
            Ok(Ok(v)) => json_response(v),
            Ok(Err(e)) => error_response(e),
            Err(_) => error_response(
                Error::new("INTERNAL_ERROR", "Publication worker panicked").with_status(500),
            ),
        };
    }

    let body_bytes = match to_bytes(req.into_body(), MAX_JSON_BODY).await {
        Ok(b) => b,
        Err(_) => {
            return error_response(Error::new("PAYLOAD_TOO_LARGE", "请求体过大").with_status(413))
        }
    };

    let ws_clone = ws.clone();
    let res = tokio::task::spawn_blocking(move || {
        route(
            &ws_clone,
            &method,
            &path,
            &query,
            role,
            &content_type,
            &body_bytes,
        )
    })
    .await;
    match res {
        Ok(Ok(resp)) => resp,
        Ok(Err(err)) => error_response(err),
        Err(_) => {
            error_response(Error::new("INTERNAL_ERROR", "Request worker panicked").with_status(500))
        }
    }
}

fn parse_query_page(query: &str) -> Option<String> {
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(k, _)| k == "page")
        .map(|(_, v)| v.into_owned())
}

fn route(
    ws: &Workspace,
    method: &Method,
    path: &str,
    query: &str,
    role: Option<bool>,
    content_type: &str,
    body: &[u8],
) -> Result<Response> {
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();

    // Fixed Dashboard reader entrypoint: /dashboard/<dashboardId>/<accessKey>/...
    if segments.len() >= 3 && segments[0] == "dashboard" {
        let dashboard_id = segments[1];
        let key = segments[2];
        let rest = &segments[3..];

        // Verify key exists before serving static shell or sub-resources.
        let (_, _, _, bundle, _) = {
            let db = ws.open_workspace_db()?;
            ws.verify_reader_access(&db, dashboard_id, key)?
        };

        if rest.is_empty() && *method == Method::GET {
            if !path.ends_with('/') {
                let target = format!("{path}/");
                return Ok(Response::builder()
                    .status(StatusCode::TEMPORARY_REDIRECT)
                    .header(header::LOCATION, target)
                    .body(Body::empty())
                    .unwrap());
            }
            let html = format!(
                "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Charts Design</title>{}<link rel=\"stylesheet\" href=\"app.css\"><div id=\"root\"></div><script src=\"preview.js\"></script></html>",
                assets::favicon_link()
            );
            return Ok(bytes_response(
                html.into_bytes(),
                "text/html; charset=utf-8",
            ));
        }

        return match (method, rest) {
            (&Method::GET, ["preview.js"]) => Ok(bytes_response(
                fs::read(assets::dist().join("preview.js"))?,
                "application/javascript; charset=utf-8",
            )),
            (&Method::GET, ["app.css"]) => Ok(bytes_response(
                fs::read(assets::dist().join("app.css"))?,
                "text/css; charset=utf-8",
            )),
            (&Method::GET, ["page.json"]) => {
                let page_param = parse_query_page(query);
                let doc = ws.reader_page(dashboard_id, key, page_param.as_deref())?;
                Ok(json_response(doc))
            }
            (&Method::GET, ["pages", page_id, "page.json"]) => {
                let doc = ws.reader_page(dashboard_id, key, Some(page_id))?;
                Ok(json_response(doc))
            }
            (&Method::GET, ["pages", page_id, "assets", parts @ ..]) => {
                ws.reader_asset(&bundle, page_id, parts)
            }
            (&Method::POST, ["pages", page_id, "read", generation, tool]) => {
                let payload: Value = if body.is_empty() {
                    json!({})
                } else {
                    serde_json::from_slice(body)?
                };
                ws.read_page_data(dashboard_id, key, page_id, generation, tool, &payload)
            }
            (&Method::GET, ["pages", page_id, "annotations", generation]) => {
                let res = ws.page_annotations_http(dashboard_id, key, page_id, generation, None)?;
                Ok(json_response(res))
            }
            (&Method::POST, ["pages", page_id, "annotations", generation]) => {
                let payload: Value = serde_json::from_slice(body)?;
                let res = ws.page_annotations_http(
                    dashboard_id,
                    key,
                    page_id,
                    generation,
                    Some(&payload),
                )?;
                Ok(json_response(res))
            }
            (&Method::POST, ["pages", page_id, "queries", generation, action]) => {
                let payload: Value = if body.is_empty() {
                    json!({})
                } else {
                    serde_json::from_slice(body)?
                };
                let res = ws.saved_queries_http(
                    dashboard_id,
                    key,
                    page_id,
                    generation,
                    action,
                    &payload,
                )?;
                Ok(json_response(res))
            }
            (&Method::POST, ["pages", page_id, "table-settings", generation]) => {
                let payload: Value = serde_json::from_slice(body)?;
                let res =
                    ws.save_table_settings(dashboard_id, key, page_id, generation, &payload)?;
                Ok(json_response(res))
            }
            (&Method::GET, ["collection"]) => {
                Ok(json_response(ws.collection_status(dashboard_id)?))
            }
            (&Method::POST, ["collection"]) => Ok(json_response(ws.collect(dashboard_id, None)?)),
            _ => Err(not_found()),
        };
    }

    // Management & catalog APIs require Bearer token.
    let is_manager = role.ok_or_else(not_found)?;
    match (method, segments.as_slice()) {
        (&Method::GET, ["api", "dashboards"]) => Ok(json_response(ws.list_dashboards(is_manager)?)),
        _ if !is_manager => Err(Error::new("FORBIDDEN", "需要工作区管理权限").with_status(403)),
        (&Method::GET, ["api", "publication-inbox"]) => {
            let inbox = ws.inbox.as_ref().ok_or_else(not_found)?;
            Ok(json_response(json!({"path": inbox, "directory": inbox})))
        }
        (&Method::PUT, ["api", "dashboards", dashboard_id])
            if content_type == publication::LOCAL_PACKAGE =>
        {
            let payload: Value = serde_json::from_slice(body)?;
            let entry = string(&payload, "entry")?;
            Ok(json_response(ws.publish_local(dashboard_id, entry)?))
        }
        (&Method::GET, ["api", "dashboards", dashboard_id, "management"]) => {
            Ok(json_response(ws.management_info(dashboard_id)?))
        }
        (&Method::GET, ["api", "dashboards", dashboard_id, "collection"]) => {
            Ok(json_response(ws.collection_status(dashboard_id)?))
        }
        (&Method::PUT, ["api", "dashboards", dashboard_id, "schedule"]) => {
            let payload: Value = serde_json::from_slice(body)?;
            Ok(json_response(ws.update_schedule(dashboard_id, &payload)?))
        }
        (&Method::POST, ["api", "dashboards", dashboard_id, "collect"]) => {
            Ok(json_response(ws.collect(dashboard_id, None)?))
        }
        (&Method::GET, ["api", "dashboards", dashboard_id, "pages", page_id, "feedback"]) => Ok(
            json_response(ws.page_reader_feedback(dashboard_id, page_id)?),
        ),
        _ => Err(not_found()),
    }
}

pub fn serve(config: &Path) -> Result<()> {
    let settings: Settings = serde_json::from_slice(&fs::read(config)?)?;
    let listen = settings.listen;
    let ws = Arc::new(Workspace::open(settings)?);
    let runtime = tokio::runtime::Runtime::new()?;
    runtime.block_on(async move {
        let listener = tokio::net::TcpListener::bind(listen).await?;
        eprintln!(
            "Charts Design publication workspace listening on {}",
            listener.local_addr()?
        );
        let scheduler = ws.clone();
        let shutdown = super::server::shutdown_signal()?;
        let scheduler_task = tokio::spawn(async move {
            loop {
                let workspace = scheduler.clone();
                let result = tokio::task::spawn_blocking(move || {
                    let at = unix_seconds();
                    for id in workspace.due(at)? {
                        if let Err(e) = workspace.collect(&id, Some(at)) {
                            eprintln!("scheduled collection ({id}): {}", e.code);
                        }
                    }
                    Ok::<_, Error>(())
                })
                .await;
                if !matches!(result, Ok(Ok(()))) {
                    eprintln!("Publication scheduler unavailable");
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let result = axum::serve(listener, Router::new().fallback(handle).with_state(ws))
            .with_graceful_shutdown(shutdown)
            .await;
        scheduler_task.abort();
        result.map_err(Error::from)
    })
}

#[cfg(test)]
#[path = "../../tests/unit/publication_server.rs"]
mod tests;
