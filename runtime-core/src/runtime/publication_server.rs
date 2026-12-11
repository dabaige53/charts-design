//! Dedicated publication service. SQLite activates immutable package generations.
use super::{
    assets, cloud, contract, dashboard_package,
    data::LocalData,
    error::{require, Error, Result},
    exports,
    publication::{self, Bundle},
    publication_collector::{self as collector, RunnerConfig},
    publication_schedule::{next_run_at, Schedule},
    serialization::{unix_seconds, utcnow},
    service::{has_live, string, Service},
    store::{init_sqlite_saved_queries, sqlite_saved_queries},
    validation::validate_filters,
};
use axum::{
    body::{to_bytes, Body},
    extract::{Request, State},
    http::{header, Method, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use http_body_util::BodyExt;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env,
    fs::{self, File},
    io::Seek,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tempfile::TempDir;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

const WORKSPACE_DB_FILE: &str = "current.sqlite3";
const PACKAGES_DIRECTORY: &str = "packages";

struct PreparedPublication {
    preview: String,
    updated: String,
    generation: String,
    page: Vec<u8>,
    package_path: PathBuf,
}

struct WritablePackage {
    service: Service,
    _scratch: TempDir,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DirectoryPublication {
    entry: String,
    packages: Vec<String>,
}

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
enum ScheduleUpdate {
    Rule { schedule: Schedule },
    Interval { interval_seconds: u64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    root: PathBuf,
    run_root: PathBuf,
    service_uid: u32,
    listen: SocketAddr,
    public_url: String,
    manager_token_env: Option<String>,
    manager_token: Option<String>,
    reader_token_env: Option<String>,
    runner: Option<RunnerConfig>,
}
pub struct Workspace {
    root: PathBuf,
    run_root: PathBuf,
    public_url: String,
    manager: String,
    reader: Option<String>,
    runner: Option<RunnerConfig>,
    inbox: Option<PathBuf>,
    collecting: Mutex<HashSet<String>>,
    package_access: RwLock<()>,
    query_service: Service,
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
    fn open(settings: Settings) -> Result<Self> {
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
            "正式区、运行区和原项目必须使用独立目录",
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
            (None, Some(name)) => secret(name)?,
            _ => {
                return Err(invalid(
                    "工作区必须配置 managerToken 或 managerTokenEnv 中的一项",
                ))
            }
        };
        let reader = settings
            .reader_token_env
            .as_deref()
            .map(secret)
            .transpose()?;
        require(
            reader.as_ref() != Some(&manager),
            "读者和管理令牌必须分开配置",
            "INVALID_CONFIG",
        )?;
        if let Some(runner) = &settings.runner {
            require(
                runner.environment.iter().all(|name| {
                    Some(name) != settings.manager_token_env.as_ref()
                        && Some(name) != settings.reader_token_env.as_ref()
                }),
                "采集脚本不能接收工作区访问令牌",
                "INVALID_CONFIG",
            )?;
            require(
                super::server::absolute_path(&runner.run_root)? == run_root,
                "采集运行目录必须匹配服务配置",
                "INVALID_CONFIG",
            )?;
        }
        let data = root.join("data");
        let legacy_data = data
            .join("data.duckdb")
            .try_exists()?
            .then_some(data.as_path());
        let query_service = Service::new_for_publication(&run_root, legacy_data)?;
        let inbox = if settings.listen.ip().is_loopback() {
            let directory = run_root.join("publication-inbox");
            exports::private_directory(&directory)?;
            Some(directory.canonicalize()?)
        } else {
            None
        };
        let value = Self {
            root,
            run_root,
            public_url: settings.public_url.trim_end_matches('/').into(),
            manager,
            reader,
            runner: settings.runner,
            inbox,
            collecting: Mutex::new(HashSet::new()),
            package_access: RwLock::new(()),
            query_service,
            _lock: lock,
        };
        value.initialize()?;
        value.clean_unreferenced_packages()?;
        for entry in fs::read_dir(&value.run_root)? {
            let entry = entry?;
            if entry.file_type()?.is_dir()
                && entry.file_name().to_string_lossy().starts_with("validate-")
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(value)
    }
    fn initialize(&self) -> Result<()> {
        let publication_db = self.db()?;
        init_sqlite_saved_queries(&publication_db)?;
        publication_db.execute_batch("CREATE TABLE IF NOT EXISTS current_boards(
          id TEXT PRIMARY KEY,access_key TEXT NOT NULL,generation TEXT NOT NULL, product TEXT NOT NULL,title TEXT NOT NULL,
          preview TEXT NOT NULL,updated TEXT NOT NULL,bundle BLOB NOT NULL,page BLOB NOT NULL,due INTEGER,package_path TEXT); CREATE TABLE IF NOT EXISTS board_projects(board TEXT PRIMARY KEY,origin TEXT NOT NULL,name TEXT); CREATE TABLE IF NOT EXISTS board_notes(board TEXT NOT NULL,id TEXT NOT NULL,note TEXT NOT NULL,PRIMARY KEY(board,id)); CREATE TABLE IF NOT EXISTS refresh_schedules(board TEXT PRIMARY KEY, seconds INTEGER NOT NULL, rule TEXT)")?;
        publication_db.execute_batch(
            "CREATE TABLE IF NOT EXISTS board_navigation(
                board TEXT PRIMARY KEY, origin TEXT NOT NULL, audience TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS board_navigation_audience ON board_navigation(origin,audience);
             CREATE TABLE IF NOT EXISTS current_dashboard_shares(
                id TEXT PRIMARY KEY, access_key TEXT NOT NULL, entry_board TEXT NOT NULL,
                origin TEXT NOT NULL, audience TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS reader_table_settings(
                board TEXT NOT NULL, component TEXT NOT NULL, settings TEXT NOT NULL,
                PRIMARY KEY(board,component));",
        )?;
        if !publication_db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('current_boards') WHERE name='package_path')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            publication_db.execute_batch("ALTER TABLE current_boards ADD COLUMN package_path TEXT")?;
        }
        if !publication_db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('refresh_schedules') WHERE name='rule')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            publication_db.execute_batch("ALTER TABLE refresh_schedules ADD COLUMN rule TEXT")?;
        }
        let logs = self.logs()?;
        logs.execute_batch("CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY,board TEXT NOT NULL,started TEXT NOT NULL,
          duration_ms INTEGER NOT NULL,status TEXT NOT NULL,error TEXT);CREATE INDEX IF NOT EXISTS runs_board ON runs(board,id)")?;
        if !logs.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('runs') WHERE name='trigger_kind')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            logs.execute_batch("ALTER TABLE runs ADD COLUMN trigger_kind TEXT")?;
        }
        Ok(())
    }
    fn db(&self) -> Result<Connection> {
        let db = Connection::open(self.root.join(WORKSPACE_DB_FILE))?;
        db.busy_timeout(Duration::from_secs(15))?;
        db.execute_batch("PRAGMA secure_delete=ON;PRAGMA synchronous=FULL")?;
        Ok(db)
    }
    fn logs(&self) -> Result<Connection> {
        let db = Connection::open(self.run_root.join("operations.sqlite3"))?;
        db.busy_timeout(Duration::from_secs(15))?;
        Ok(db)
    }
    fn role(&self, auth: &str) -> Result<bool> {
        let token = auth.strip_prefix("Bearer ").unwrap_or("");
        if self.manager.as_bytes().ct_eq(token.as_bytes()).into() {
            return Ok(true);
        }
        if self
            .reader
            .as_ref()
            .is_some_and(|s| bool::from(s.as_bytes().ct_eq(token.as_bytes())))
        {
            return Ok(false);
        }
        Err(Error::new("UNAUTHORIZED", "需要工作区访问权限").with_status(401))
    }
    fn view_url(&self, id: &str, key: &str) -> String {
        format!("{}/view/{id}/{key}/", self.public_url)
    }
    fn list(&self, manager: bool) -> Result<Value> {
        let db = self.db()?;
        let mut stmt = db.prepare(
            "SELECT b.id,b.access_key,b.product,b.title,b.preview,
                json_extract(CAST(b.page AS TEXT),'$.snapshot.updatedAt'),
                COALESCE(p.origin,json_extract(CAST(b.bundle AS TEXT),'$.origin')),p.name,b.updated
             FROM current_boards AS b LEFT JOIN board_projects AS p ON p.board=b.id
             ORDER BY b.product,b.title,b.id",
        )?;
        let mut rows = stmt.query([])?;
        let mut dashboards = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let preview: Value = serde_json::from_str(&row.get::<_, String>(4)?)?;
            dashboards.push(json!({"dashboardId":id,"viewUrl":self.view_url(&id,&row.get::<_,String>(1)?),
                "product":row.get::<_,String>(2)?,"title":row.get::<_,String>(3)?,"preview":preview,"updatedAt":row.get::<_,Option<String>>(5)?,"canManage":manager,
                "projectId":row.get::<_,Option<String>>(6)?,"projectName":row.get::<_,Option<String>>(7)?,
                "contentUpdatedAt":row.get::<_,String>(8)?}));
        }
        let mut workspace = json!({"canManage":manager});
        if manager {
            workspace["directory"] = json!(self.root);
            workspace["file"] = json!(WORKSPACE_DB_FILE);
        }
        Ok(json!({"dashboards":dashboards,"workspace":workspace}))
    }
    fn current(&self, id: &str) -> Result<(Bundle, String)> {
        let _access = self
            .package_access
            .read()
            .map_err(|_| invalid("发布目录锁不可用"))?;
        let (bundle, generation, _) = self.current_with_directory(id)?;
        Ok((bundle, generation))
    }
    fn current_with_directory(&self, id: &str) -> Result<(Bundle, String, Option<PathBuf>)> {
        let (bytes, generation, path): (Vec<u8>, String, Option<String>) = self
            .db()?
            .query_row(
                "SELECT bundle,generation,package_path FROM current_boards WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
            .ok_or_else(not_found)?;
        let directory = path.map(|path| self.root.join(path));
        let bundle = Self::load_current(id, &bytes, directory.as_deref())?;
        Ok((bundle, generation, directory))
    }
    fn load_current(id: &str, legacy: &[u8], directory: Option<&Path>) -> Result<Bundle> {
        match directory {
            Some(path) => {
                let bundle = dashboard_package::load(path)?;
                require(bundle.key()? == id, "页面身份不一致", "INVALID_DOCUMENT")?;
                Ok(bundle)
            }
            None => Ok(serde_json::from_slice(legacy)?),
        }
    }
    #[cfg(test)]
    fn publish(&self, id: &str, bundle: &Bundle, expected: Option<&str>) -> Result<Value> {
        self.publish_collected(id, bundle, expected, &self.query_service)
    }
    fn publish_collected(
        &self,
        id: &str,
        bundle: &Bundle,
        expected: Option<&str>,
        service: &Service,
    ) -> Result<Value> {
        let directory = self.new_package_directory()?;
        require_query_document(&bundle.document)?;
        let bundle = bundle.with_document(service.store.compact(&bundle.document)?);
        dashboard_package::write(directory.path(), &bundle, &service.store.data)?;
        let prepared = self.prepare_staged(&bundle, directory.path())?;
        let receipt = self.activate_publication(id, &bundle, &prepared, expected)?;
        let _ = directory.keep();
        Ok(receipt)
    }
    fn activate_publication(
        &self,
        id: &str,
        bundle: &Bundle,
        prepared: &PreparedPublication,
        expected: Option<&str>,
    ) -> Result<Value> {
        require(bundle.key()? == id, "看板身份不一致", "INVALID_ARGUMENT")?;
        let _access = self
            .package_access
            .write()
            .map_err(|_| invalid("发布目录锁不可用"))?;
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let superseded = Self::current_package_roots(&tx, std::iter::once(id))?;
        if let Some(expected) = expected {
            let current: Option<String> = tx
                .query_row(
                    "SELECT generation FROM current_boards WHERE id=?",
                    [id],
                    |r| r.get(0),
                )
                .optional()?;
            require(
                current.as_deref() == Some(expected),
                "采集期间看板已更新，本次结果已丢弃",
                "PUBLICATION_CHANGED",
            )?;
        }
        let receipt = self.write_publication(&tx, id, bundle, prepared, expected.is_some())?;
        let retained = self.relocate_retained_pages(&tx, &superseded)?;
        tx.commit()?;
        self.finish_replacement(retained, superseded);
        Ok(receipt)
    }
    fn publish_batch(
        &self,
        bundles: &[Bundle],
        items: &[PreparedPublication],
        whole_dashboard: bool,
        package_entry: bool,
    ) -> Result<Value> {
        let ids = if whole_dashboard {
            publication::group_keys(bundles)?
        } else {
            publication::batch_keys(bundles)?
        };
        let _access = self
            .package_access
            .write()
            .map_err(|_| invalid("发布目录锁不可用"))?;
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let superseded = Self::current_package_roots(&tx, ids.iter().map(String::as_str))?;
        let mut dashboards = Vec::with_capacity(bundles.len());
        for ((id, bundle), item) in ids.iter().zip(bundles).zip(items) {
            let mut receipt = self.write_publication(&tx, id, bundle, item, false)?;
            receipt["sourceDashboardId"] = bundle.document["id"].clone();
            receipt["title"] = bundle.document["manifest"]["title"].clone();
            dashboards.push(receipt);
        }
        let mut receipt = json!({"ok":true,"directory":self.root,"navigationGroup":bundles[0].navigation_group,"dashboards":dashboards});
        if whole_dashboard {
            let bundle = &bundles[0];
            let group = bundle.navigation_group.as_deref().expect("checked group");
            let first_page = &items[0].package_path;
            let directory = first_page
                .parent()
                .and_then(Path::parent)
                .expect("prepared group package");
            receipt["packageDirectory"] = json!(self.root.join(directory));
            let id = publication::publication_key(&bundle.origin, group)?;
            let origin = Uuid::parse_str(&bundle.origin).expect("checked origin");
            let members = serde_json::to_string(&ids)?;
            tx.execute(
                "DELETE FROM board_navigation WHERE origin=? AND audience=?
                 AND board NOT IN (SELECT value FROM json_each(?))",
                params![origin.simple().to_string(), group, members],
            )?;
            let (key, entry): (String, String) = tx.query_row(
                "INSERT INTO current_dashboard_shares(id,access_key,entry_board,origin,audience) VALUES(?,?,?,?,?)
                 ON CONFLICT(id) DO UPDATE SET entry_board=CASE
                   WHEN NOT ? AND current_dashboard_shares.entry_board IN (SELECT value FROM json_each(?))
                   THEN current_dashboard_shares.entry_board ELSE excluded.entry_board END
                 RETURNING access_key,entry_board",
                params![id, Uuid::new_v4().simple().to_string(), ids[0], origin.simple().to_string(), group, package_entry, members],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            if !directory.is_absolute() {
                let index = ids
                    .iter()
                    .position(|id| id == &entry)
                    .expect("entry belongs to group");
                dashboard_package::set_group_entry(
                    &self.root.join(directory),
                    string(&bundles[index].document, "id")?,
                )?;
            }
            receipt["viewUrl"] = json!(format!("{}/dashboard/{id}/{key}/", self.public_url));
        }
        let retained = self.relocate_retained_pages(&tx, &superseded)?;
        tx.commit()?;
        self.finish_replacement(retained, superseded);
        Ok(receipt)
    }

    fn package_root(path: &str) -> Option<&str> {
        let root = Path::new(path)
            .strip_prefix(PACKAGES_DIRECTORY)
            .ok()?
            .components()
            .next()?
            .as_os_str()
            .to_str()?;
        super::validation::is_lower_hex(root, 32).then_some(root)
    }

    fn current_package_roots<'a>(
        db: &Connection,
        ids: impl Iterator<Item = &'a str>,
    ) -> Result<HashSet<String>> {
        let mut statement = db.prepare("SELECT package_path FROM current_boards WHERE id=?")?;
        let mut roots = HashSet::new();
        for id in ids {
            let path: Option<String> = statement
                .query_row([id], |row| row.get(0))
                .optional()?
                .flatten();
            if let Some(root) = path.as_deref().and_then(Self::package_root) {
                roots.insert(root.to_owned());
            }
        }
        Ok(roots)
    }

    fn relocate_retained_pages(
        &self,
        tx: &Connection,
        roots: &HashSet<String>,
    ) -> Result<Vec<TempDir>> {
        let mut retained = Vec::new();
        let mut read =
            tx.prepare("SELECT id, package_path FROM current_boards WHERE package_path LIKE ?")?;
        for root in roots {
            let rows = read
                .query_map([format!("{PACKAGES_DIRECTORY}/{root}/pages/%")], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, path) in rows {
                let directory = self.new_package_directory()?;
                dashboard_package::link_workspace_page(&self.root.join(path), directory.path())?;
                let relative = directory
                    .path()
                    .strip_prefix(&self.root)
                    .expect("workspace package");
                tx.execute(
                    "UPDATE current_boards SET package_path=? WHERE id=?",
                    params![relative.to_str().expect("UTF-8 package path"), id],
                )?;
                retained.push(directory);
            }
        }
        Ok(retained)
    }

    fn finish_replacement(&self, retained: Vec<TempDir>, roots: HashSet<String>) {
        for directory in retained {
            let _ = directory.keep();
        }
        for root in roots {
            if let Err(error) = fs::remove_dir_all(self.root.join(PACKAGES_DIRECTORY).join(&root)) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("Could not retire publication package {root}: {error}");
                }
            }
        }
    }

    fn clean_unreferenced_packages(&self) -> Result<()> {
        let directory = self.root.join(PACKAGES_DIRECTORY);
        if !directory.try_exists()? {
            return Ok(());
        }
        require(
            fs::symlink_metadata(&directory)?.is_dir(),
            "发布包目录无效",
            "INVALID_PATH",
        )?;
        let db = self.db()?;
        let mut statement =
            db.prepare("SELECT package_path FROM current_boards WHERE package_path IS NOT NULL")?;
        let paths = statement.query_map([], |row| row.get::<_, String>(0))?;
        let roots = paths.collect::<rusqlite::Result<Vec<_>>>()?;
        let referenced: HashSet<_> = roots
            .iter()
            .filter_map(|path| Self::package_root(path))
            .collect();
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let name = entry.file_name();
            if entry.file_type()?.is_dir()
                && name.to_str().is_some_and(|name| {
                    super::validation::is_lower_hex(name, 32) && !referenced.contains(name)
                })
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        Ok(())
    }
    fn new_package_directory(&self) -> Result<TempDir> {
        let parent = self.root.join(PACKAGES_DIRECTORY);
        fs::create_dir_all(&parent)?;
        Ok(tempfile::Builder::new()
            .prefix(&Uuid::new_v4().simple().to_string())
            .rand_bytes(0)
            .tempdir_in(parent)?)
    }
    fn prepare_staged(&self, bundle: &Bundle, directory: &Path) -> Result<PreparedPublication> {
        if let Some(spec) = &bundle.collector {
            collector::validate(
                &bundle.files,
                spec,
                self.runner
                    .as_ref()
                    .ok_or_else(|| invalid("目标工作区尚未配置采集环境"))?,
            )?;
            if let Some(schedule) = spec.schedule()? {
                schedule.next_due(unix_seconds())?;
            }
        }
        let page = dashboard_package::page_directory(directory, string(&bundle.document, "id")?)?;
        let package_path = page.strip_prefix(&self.root).unwrap().to_owned();
        let generation = directory.file_name().unwrap().to_str().unwrap().to_owned();
        self.prepare_reader(bundle, package_path, generation)
    }
    fn prepare_reader(
        &self,
        bundle: &Bundle,
        package_path: PathBuf,
        generation: String,
    ) -> Result<PreparedPublication> {
        let id = bundle.key()?;
        if let Some(group) = &bundle.navigation_group {
            super::model::check_identifier(group)?;
        }
        require(
            !bundle.product.trim().is_empty() && bundle.product.chars().count() <= 240,
            "产品名称无效",
            "INVALID_ARGUMENT",
        )?;
        require(
            bundle
                .executable_files
                .iter()
                .all(|name| bundle.files.contains_key(name)),
            "可执行文件必须位于发布文件清单中",
            "INVALID_ARGUMENT",
        )?;
        let doc = &bundle.document;
        require_query_document(doc)?;
        for resource in ["preview.js", "app.css"] {
            require(
                assets::dist().join(resource).is_file(),
                "工作区预览资源未安装",
                "UI_UNAVAILABLE",
            )?;
        }
        if has_live(doc) {
            super::live_data::check_sources(doc)?;
        }
        let service = self
            .query_service
            .for_dashboard_package(&self.root.join(&package_path), doc)?;
        let mut compact = doc.clone();
        // Reader requests are tied to the publication generation in their route.
        compact["revision"] = json!(1);
        publication::check_dashboard(&service, &compact)?;
        let mut page = publication::reader_document(&service, bundle, &compact)?;
        let preview: Vec<_> = doc["manifest"]["components"]
            .as_object()
            .unwrap()
            .values()
            .filter_map(|v| v["title"].as_str())
            .collect();
        let updated = utcnow();
        page["dataQueryEndpoint"] = json!(format!("read/{generation}"));
        page["annotationAccess"] = json!({"endpoint":format!("annotations/{generation}"),"scope":id,
            "canRead":true,"canAnnotate":true,"canManageAnnotations":true,"author":{"name":"访客","verified":false}});
        Ok(PreparedPublication {
            preview: serde_json::to_string(&preview)?,
            updated,
            generation,
            page: serde_json::to_vec(&page)?,
            package_path,
        })
    }

    fn read_data(
        &self,
        db: &Connection,
        id: &str,
        key: &str,
        generation: &str,
        tool: &str,
        body: &[u8],
    ) -> Result<Value> {
        let _access = self
            .package_access
            .read()
            .map_err(|_| invalid("发布目录锁不可用"))?;
        let (stored, path): (Vec<u8>, Option<String>) = db
            .query_row(
                "SELECT bundle,package_path FROM current_boards WHERE id=? AND access_key=? AND generation=?",
                params![id, key, generation],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| {
                Error::new("PUBLICATION_CHANGED", "看板数据已更新，请刷新页面").with_status(409)
            })?;
        let directory = path.map(|path| self.root.join(path));
        let mut bundle = Self::load_current(id, &stored, directory.as_deref())?;
        require_query_document(&bundle.document)?;
        bundle.document["revision"] = json!(1);
        let mut args: Value = serde_json::from_slice(body)?;
        require(args.is_object(), "查询参数必须是对象", "INVALID_ARGUMENT")?;
        args["dashboardId"] = bundle.document["id"].clone();
        if tool == "dashboard_view" {
            args["responseMode"] = json!("patch");
            args.as_object_mut().unwrap().remove("includeEvidence");
        }
        if tool == "dataset_export" {
            require_view_component(&bundle.document, &args)?;
            args.as_object_mut().unwrap().remove("datasetId");
        }
        let doc = &bundle.document;
        let mut result = match directory.as_deref() {
            Some(directory) if has_live(doc) => {
                let writable = self.writable_package(directory, std::slice::from_ref(&bundle))?;
                writable.service.execute(tool, &args, Some(doc))
            }
            Some(directory) => self
                .query_service
                .for_dashboard_package(directory, doc)?
                .execute(tool, &args, Some(doc)),
            None => self.query_service.execute(tool, &args, Some(doc)),
        }?;
        if let Some(artifacts) = result["statisticalArtifacts"].as_object_mut() {
            for group in artifacts.values_mut().filter_map(Value::as_object_mut) {
                for artifact in group.values_mut().filter_map(Value::as_object_mut) {
                    artifact.remove("provenance");
                }
            }
        }
        Ok(result)
    }
    fn writable_package(&self, directory: &Path, bundles: &[Bundle]) -> Result<WritablePackage> {
        let scratch = tempfile::tempdir_in(&self.run_root)?;
        let database = scratch.path().join("data.duckdb");
        fs::copy(directory.join("data.duckdb"), &database)?;
        exports::private_file(&database)?;
        let data = LocalData::new_query_store(scratch.path())?;
        let references: Vec<_> = publication::publication_tables(bundles)?
            .into_values()
            .collect();
        data.register_publication_data(&references)?;
        Ok(WritablePackage {
            service: self.query_service.with_dashboard_package_data(data)?,
            _scratch: scratch,
        })
    }

    fn incoming_package(&self) -> Result<WritablePackage> {
        let scratch = tempfile::tempdir_in(&self.run_root)?;
        let data = LocalData::new_query_store(scratch.path())?;
        Ok(WritablePackage {
            service: self.query_service.with_dashboard_package_data(data)?,
            _scratch: scratch,
        })
    }
    fn write_publication(
        &self,
        tx: &Connection,
        id: &str,
        bundle: &Bundle,
        prepared: &PreparedPublication,
        collecting: bool,
    ) -> Result<Value> {
        let PreparedPublication {
            preview,
            updated,
            generation,
            page,
            package_path,
        } = prepared;
        // Existing collectors also read the page definition from the workspace index.
        let metadata = serde_json::to_vec(bundle)?;
        let package_path = package_path
            .to_str()
            .ok_or_else(|| Error::new("INVALID_PATH", "看板包路径无效"))?;
        if bundle.collector.is_none() {
            tx.execute("DELETE FROM refresh_schedules WHERE board=?", [id])?;
        }
        let previous_group: Option<String> = tx
            .query_row(
                "SELECT audience FROM board_navigation WHERE board=?",
                [id],
                |r| r.get(0),
            )
            .optional()?;
        let rotate_key = !collecting && previous_group != bundle.navigation_group;
        let preserve_due = bundle.navigation_group.is_some()
            && !rotate_key
            && (collecting
                || tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM refresh_schedules WHERE board=?)",
                    [id],
                    |row| row.get::<_, bool>(0),
                )?);
        let due = if preserve_due {
            None
        } else {
            Self::effective_schedule(tx, id, bundle.collector.as_ref())?
                .map(|rule| rule.next_due(unix_seconds()))
                .transpose()?
                .flatten()
        };
        let key:String=tx.query_row("INSERT INTO current_boards(id,access_key,generation,product,title,preview,updated,bundle,page,due,package_path)
            VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET generation=excluded.generation,product=excluded.product,
            title=excluded.title,preview=excluded.preview,updated=excluded.updated,bundle=excluded.bundle,page=excluded.page,
            package_path=excluded.package_path,
            due=CASE WHEN ? THEN current_boards.due ELSE excluded.due END,
            access_key=CASE WHEN ? THEN excluded.access_key ELSE current_boards.access_key END
            RETURNING access_key",params![id,Uuid::new_v4().simple().to_string(),generation,bundle.product,
            string(&bundle.document["manifest"],"title")?,preview,updated,metadata,page,due,package_path,preserve_due,rotate_key],|r|r.get(0))?;
        if let Some(group) = bundle.navigation_group.as_ref().filter(|_| !collecting) {
            tx.execute(
                "INSERT INTO board_navigation VALUES(?,?,?)
                 ON CONFLICT(board) DO UPDATE SET origin=excluded.origin,audience=excluded.audience",
                params![id, Uuid::parse_str(&bundle.origin).expect("validated by bundle.key").simple().to_string(), group],
            )?;
        } else if rotate_key {
            tx.execute("DELETE FROM board_navigation WHERE board=?", [id])?;
        }
        tx.execute(
            "INSERT INTO board_projects(board,origin,name) VALUES(?,?,?)
             ON CONFLICT(board) DO UPDATE SET origin=excluded.origin,name=excluded.name",
            params![id, bundle.origin, bundle.project_name],
        )?;
        Ok(
            json!({"ok":true,"dashboardId":id,"viewUrl":self.view_url(id,&key),"updatedAt":updated,
            "packageDirectory":self.root.join(package_path)}),
        )
    }
    fn reader_page(&self, db: &mut Connection, id: &str, key: &str) -> Result<Value> {
        let tx = db.transaction()?;
        let (page, generation): (Vec<u8>, String) = tx
            .query_row(
                "SELECT page,generation FROM current_boards WHERE id=? AND access_key=?",
                params![id, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or_else(not_found)?;
        // A signed page link grants access to peers only through an explicit
        // shared audience claim from the same author project.
        let mut stmt = tx.prepare(
            "SELECT b.id,b.title,b.access_key FROM board_navigation source
             JOIN board_navigation peer ON peer.origin=source.origin AND peer.audience=source.audience
             JOIN current_boards b ON b.id=peer.board
             WHERE source.board=? AND b.id<>source.board ORDER BY b.title,b.id",
        )?;
        let peers = stmt.query_map([id], |r| {
            let peer: String = r.get(0)?;
            let key: String = r.get(2)?;
            Ok(json!({"id":peer,"title":r.get::<_, String>(1)?,"viewUrl":self.view_url(&peer,&key)}))
        })?.collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);
        let mut settings =
            tx.prepare("SELECT component, settings FROM reader_table_settings WHERE board=?")?;
        let mut entries = settings.query([id])?;
        let mut tables = serde_json::Map::new();
        while let Some(entry) = entries.next()? {
            tables.insert(
                entry.get(0)?,
                serde_json::from_str(&entry.get::<_, String>(1)?)?,
            );
        }
        drop(entries);
        drop(settings);
        tx.commit()?;
        let mut page: Value = serde_json::from_slice(&page)?;
        require(
            page["dataQueryEndpoint"]
                .as_str()
                .is_some_and(|endpoint| endpoint == format!("read/{generation}")),
            "看板需要通过当前发布流程发布",
            "QUERY_DATA_REQUIRED",
        )?;
        page["annotationAccess"]["canManageAnnotations"] = json!(true);
        page["savedQueriesEndpoint"] = json!(format!("queries/{generation}"));
        page["readerTableSettings"] = tables.into();
        page["readerTableSettingsEndpoint"] = json!(format!("table-settings/{generation}"));
        if !peers.is_empty() {
            page["publishedPeers"] = json!(peers);
        }
        Ok(page)
    }
    fn save_table_settings(
        &self,
        db: &mut Connection,
        id: &str,
        key: &str,
        generation: &str,
        args: &Value,
    ) -> Result<Value> {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let page: Vec<u8> = tx
            .query_row(
                "SELECT page FROM current_boards WHERE id=? AND access_key=? AND generation=?",
                params![id, key, generation],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(not_found)?;
        let page: Value = serde_json::from_slice(&page)?;
        let component_id = string(args, "componentId")?;
        let component = &page["manifest"]["components"][component_id];
        require(
            component["kind"] == "table"
                || (component["kind"] == "legacy" && component["family"] == "table"),
            "找不到此表格",
            "INVALID_ARGUMENT",
        )?;
        let configured = [
            &page["computed"]["components"][component_id]["columns"],
            &component["config"]["columns"],
            &component["presentation"]["columns"],
        ];
        let available: HashSet<&str> =
            if let Some(columns) = configured.iter().find_map(|value| value.as_array()) {
                columns
                    .iter()
                    .filter_map(|column| column["key"].as_str())
                    .collect()
            } else {
                let dataset = component["datasetId"]
                    .as_str()
                    .or(component["binding"]["datasetId"].as_str())
                    .unwrap_or("");
                page["manifest"]["datasets"][dataset]["fields"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .map(|(key, _)| key.as_str())
                    .collect()
            };
        for field in ["columns", "visible"] {
            let values = args[field]
                .as_array()
                .ok_or_else(|| invalid("列配置必须是数组"))?;
            let mut unique = HashSet::new();
            require(
                values.iter().all(|value| {
                    value
                        .as_str()
                        .is_some_and(|name| available.contains(name) && unique.insert(name))
                }),
                "列配置包含未知或重复的列，请重新打开页面",
                "INVALID_ARGUMENT",
            )?;
        }
        let settings = json!({"columns":args["columns"],"visible":args["visible"]});
        tx.execute(
            "INSERT INTO reader_table_settings VALUES (?1,?2,?3)
                    ON CONFLICT(board,component) DO UPDATE SET settings=excluded.settings",
            params![id, component_id, settings.to_string()],
        )?;
        tx.commit()?;
        Ok(json!({"saved":true}))
    }
    fn saved_queries(
        &self,
        db: &mut Connection,
        id: &str,
        key: &str,
        generation: &str,
        args: &Value,
        action: &str,
    ) -> Result<Value> {
        let save = matches!(action, "save" | "overwrite");
        let manage = matches!(action, "rename" | "delete");
        let mut validated = args.clone();
        if manage {
            validated
                .as_object_mut()
                .ok_or_else(|| invalid("查询参数无效"))?
                .remove("newName");
            validated["conditions"] = json!({});
        }
        contract::validate_args(
            if save || manage {
                "dashboard_save_query"
            } else {
                "dashboard_saved_queries"
            },
            &validated,
        )?;
        let tx = db.transaction_with_behavior(if save || manage {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })?;
        let (manifest, current_generation, draft_id): (String, String, String) = tx.query_row(
            "SELECT json_extract(CAST(page AS TEXT),'$.manifest'),generation,json_extract(CAST(page AS TEXT),'$.id')
             FROM current_boards WHERE id=? AND access_key=?",
            params![id,key], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
        ).optional()?.ok_or_else(not_found)?;
        require(
            current_generation == generation,
            "页面已更新，请重新打开后使用查询历史。",
            "PUBLICATION_CHANGED",
        )?;
        let manifest: Value = serde_json::from_str(&manifest)?;
        require(
            args["dashboardId"] == draft_id,
            "查询所属看板无效",
            "INVALID_ARGUMENT",
        )?;
        let table = args["tableId"].as_str();
        let report = matches!(
            manifest["viewMode"].as_str(),
            Some("report" | "filtered-report")
        );
        let filters: BTreeMap<_, _> = manifest["filters"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|filter| match table {
                Some(table) => {
                    report && filter["scope"] == "table" && filter["componentIds"][0] == table
                }
                None => !report || filter["scope"] != "table",
            })
            .map(|filter| (filter["id"].as_str().unwrap(), filter))
            .collect();
        require(
            !filters.is_empty(),
            "此筛选栏已不可用。",
            "INVALID_ARGUMENT",
        )?;
        if manage {
            let name = string(args, "name")?.trim();
            let scope = table.unwrap_or("");
            let changed = if action == "rename" {
                let target = string(args, "newName")?.trim();
                require(
                    !target.is_empty() && target.chars().count() <= 160,
                    "查询名称须为 1 到 160 字",
                    "INVALID_ARGUMENT",
                )?;
                if target == name {
                    return Ok(json!({"saved":true}));
                }
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM saved_queries WHERE board=? AND scope=? AND name=?)",
                    params![id, scope, target], |row| row.get(0),
                )?;
                require(!exists, "已有同名查询，请换一个名称。", "ALREADY_EXISTS")?;
                tx.execute(
                    "UPDATE saved_queries SET name=?4 WHERE board=?1 AND scope=?2 AND name=?3",
                    params![id, scope, name, target],
                )?
            } else {
                tx.execute(
                    "DELETE FROM saved_queries WHERE board=?1 AND scope=?2 AND name=?3",
                    params![id, scope, name],
                )?
            };
            require(changed == 1, "查询已不存在，请刷新历史。", "NOT_FOUND")?;
            tx.commit()?;
            return Ok(json!({"saved":true}));
        }
        let rules: BTreeMap<_, _> = filters
            .iter()
            .map(|(id, filter)| {
                let field = filter["field"].as_str().unwrap();
                let targets: BTreeMap<_, _> = filter["componentIds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|target| {
                        let target = target.as_str().unwrap();
                        let component = &manifest["components"][target];
                        let dataset = component["datasetId"]
                            .as_str()
                            .or(component["binding"]["datasetId"].as_str())
                            .unwrap();
                        (
                            target,
                            (
                                dataset,
                                &manifest["datasets"][dataset]["fields"][field]["type"],
                            ),
                        )
                    })
                    .collect();
                (
                    id,
                    (
                        field,
                        &filter["op"],
                        filter["scope"].as_str().unwrap_or("report"),
                        filter["selectionMode"].as_str().unwrap_or("multiple"),
                        filter["required"] == true,
                        targets,
                    ),
                )
            })
            .collect();
        let signature = format!("{:x}", Sha256::digest(serde_json::to_vec(&rules)?));
        if save {
            require(
                !string(args, "name")?.trim().is_empty(),
                "请输入查询名称。",
                "INVALID_ARGUMENT",
            )?;
            let values = args["conditions"].as_object().unwrap();
            require(
                values.keys().all(|id| filters.contains_key(id.as_str())),
                "查询包含此筛选栏以外的条件。",
                "INVALID_ARGUMENT",
            )?;
            let selected: Vec<_> = filters
                .into_iter()
                .map(|(id, filter)| {
                    let mut filter = filter.clone();
                    filter["values"] = values.get(id).cloned().unwrap_or_else(|| json!([]));
                    filter
                })
                .collect();
            validate_filters(&manifest, &json!(selected))?;
            require(
                !selected.iter().any(super::model::required_filter_is_empty),
                "请填写必填筛选条件。",
                "INVALID_ARGUMENT",
            )?;
            let mut stored = args.clone();
            stored["conditions"] = json!({"values":values,"signature":signature});
            let result = if action == "overwrite" {
                let changed = tx.execute("UPDATE saved_queries SET conditions=?4 WHERE board=?1 AND scope=?2 AND name=?3",
                    params![id, table.unwrap_or(""), string(args, "name")?.trim(), stored["conditions"].to_string()])?;
                require(changed == 1, "查询已不存在，请刷新历史。", "NOT_FOUND")?;
                json!({"saved":true})
            } else {
                sqlite_saved_queries(&tx, id, &stored, true)?
            };
            tx.commit()?;
            return Ok(result);
        }
        let mut result = sqlite_saved_queries(&tx, id, args, false)?;
        for query in result["queries"].as_array_mut().unwrap() {
            let stored = query["conditions"].take();
            query["conditions"] = stored["values"].clone();
            query["stale"] = json!(stored["signature"] != signature);
        }
        Ok(result)
    }
    fn effective_schedule(
        db: &Connection,
        id: &str,
        collector: Option<&collector::CollectorSpec>,
    ) -> Result<Option<Schedule>> {
        let Some(collector) = collector else {
            return Ok(None);
        };
        let configured: Option<(i64, Option<String>)> = db
            .query_row(
                "SELECT seconds,rule FROM refresh_schedules WHERE board=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        match configured {
            Some((_, Some(rule))) => Ok(Some(serde_json::from_str(&rule)?)),
            Some((0, None)) => Ok(Some(
                collector
                    .schedule()?
                    .unwrap_or_else(|| Schedule::interval(3600))
                    .disabled(),
            )),
            Some((seconds, None)) => Ok(Some(Schedule::interval(
                u64::try_from(seconds).map_err(|_| invalid("存储的采集间隔无效"))?,
            ))),
            None => collector.schedule(),
        }
    }
    fn schedule(&self, id: &str, body: &[u8]) -> Result<Value> {
        let setting: ScheduleUpdate = serde_json::from_slice(body)?;
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let pages = {
            let mut stmt = tx.prepare(
                "SELECT b.id,COALESCE(json_extract(CAST(b.bundle AS TEXT),'$.collector'),'null')
                 FROM current_boards b
                 WHERE b.id=?1 OR b.id IN (
                     SELECT peer.board FROM board_navigation source
                     JOIN board_navigation peer ON peer.origin=source.origin AND peer.audience=source.audience
                     WHERE source.board=?1
                 )
                 ORDER BY b.id<>?1,b.id",
            )?;
            let rows = stmt.query_map([id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };
        if pages.is_empty() {
            return Err(not_found());
        }
        let grouped = pages.len() > 1;
        let legacy = matches!(setting, ScheduleUpdate::Interval { .. });
        let now = unix_seconds();
        let mut dashboards = Vec::new();
        let mut skipped = Vec::new();
        for (page, spec) in pages {
            let Some(collector) = serde_json::from_str::<Option<collector::CollectorSpec>>(&spec)?
            else {
                skipped.push(page);
                continue;
            };
            let rule = match &setting {
                ScheduleUpdate::Rule { schedule } => schedule.clone(),
                ScheduleUpdate::Interval {
                    interval_seconds: 0,
                } => Self::effective_schedule(&tx, &page, Some(&collector))?
                    .unwrap_or_else(|| Schedule::interval(3600))
                    .disabled(),
                ScheduleUpdate::Interval { interval_seconds } => {
                    Schedule::interval(*interval_seconds)
                }
            };
            let due = rule.next_due(now)?;
            let seconds = rule.interval_seconds();
            tx.execute("INSERT INTO refresh_schedules(board,seconds,rule) VALUES(?,?,?) ON CONFLICT(board) DO UPDATE SET seconds=excluded.seconds,rule=excluded.rule",
                params![page,seconds as i64,serde_json::to_string(&rule)?])?;
            tx.execute(
                "UPDATE current_boards SET due=? WHERE id=?",
                params![due, page],
            )?;
            dashboards.push(json!({"dashboardId":page,"schedule":rule,"intervalSeconds":seconds,"nextRunAt":next_run_at(due)}));
        }
        let first = dashboards
            .first()
            .ok_or_else(|| Error::new("NO_COLLECTOR", "没有配置采集脚本的发布看板"))?;
        let mut result = if legacy {
            json!({"intervalSeconds":first["intervalSeconds"]})
        } else {
            json!({"schedule":first["schedule"],"intervalSeconds":first["intervalSeconds"],"nextRunAt":first["nextRunAt"]})
        };
        if grouped {
            result["dashboards"] = json!(dashboards);
            result["skippedDashboardIds"] = json!(skipped);
        }
        tx.commit()?;
        Ok(result)
    }
    fn history(&self, id: &str) -> Result<Vec<Value>> {
        let db = self.logs()?;
        let mut stmt=db.prepare("SELECT started,duration_ms,status,error,trigger_kind FROM runs WHERE board=? ORDER BY id DESC LIMIT 100")?;
        let logs = stmt
            .query_map([id], |r| {
                Ok(
                    json!({"startedAt":r.get::<_,String>(0)?,"durationMs":r.get::<_,i64>(1)?,
            "status":r.get::<_,String>(2)?,"error":r.get::<_,Option<String>>(3)?,"trigger":r.get::<_,Option<String>>(4)?}),
                )
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(logs)
    }
    fn collection_status(&self, id: &str) -> Result<Value> {
        let mut db = self.db()?;
        let tx = db.transaction()?;
        let (spec, due, updated): (String, Option<i64>, Option<String>) = tx.query_row(
            "SELECT COALESCE(json_extract(CAST(bundle AS TEXT),'$.collector'),'null'),due,json_extract(CAST(page AS TEXT),'$.snapshot.updatedAt') FROM current_boards WHERE id=?",
            [id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?.ok_or_else(not_found)?;
        let spec: Option<collector::CollectorSpec> = serde_json::from_str(&spec)?;
        let schedule = Self::effective_schedule(&tx, id, spec.as_ref())?;
        let interval = schedule.as_ref().map_or(0, Schedule::interval_seconds);
        tx.commit()?;
        Ok(
            json!({"canCollect":spec.is_some() && self.runner.is_some(),"collector":spec,"schedule":schedule,"intervalSeconds":interval,"nextRunAt":next_run_at(due),
            "dataUpdatedAt":updated,"logs":self.history(id)?}),
        )
    }
    fn annotations(&self, id: &str, generation: &str, body: Option<&[u8]>) -> Result<Value> {
        let mut db = self.db()?;
        let tx = db.transaction_with_behavior(if body.is_some() {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })?;
        let current: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM current_boards WHERE id=? AND generation=?)",
            params![id, generation],
            |row| row.get(0),
        )?;
        require(
            current,
            "页面已更新，请重新打开后批注",
            "PUBLICATION_CHANGED",
        )?;
        let input: Option<Value> = body.map(serde_json::from_slice).transpose()?;
        if let Some(input) = input.as_ref().filter(|input| input.get("append").is_some()) {
            require(
                input.get("annotations").is_none() && input.get("expectedAnnotations").is_none(),
                "请单独提交新增批注",
                "INVALID_ARGUMENT",
            )?;
            let source = &input["append"];
            let mut note = json!({});
            for field in ["id", "componentId", "anchor", "text", "createdAt", "view"] {
                if let Some(value) = source.get(field) {
                    note[field] = value.clone();
                }
            }
            require(
                note["anchor"].is_object(),
                "批注缺少位置",
                "INVALID_ARGUMENT",
            )?;
            super::model::validate_annotations(&json!([note]), None)?;
            let author = input["authorName"].as_str().unwrap_or("").trim();
            require(
                author.chars().count() <= 80,
                "署名最多 80 字",
                "INVALID_ARGUMENT",
            )?;
            note["author"] =
                json!({"name":if author.is_empty() {"访客"} else {author},"verified":false});
            let note_id = string(&note, "id")?;
            let existing: Option<String> = tx
                .query_row(
                    "SELECT note FROM board_notes WHERE board=? AND id=?",
                    params![id, note_id],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(existing) = existing {
                require(
                    serde_json::from_str::<Value>(&existing)? == note,
                    "批注已存在",
                    "CONFLICT",
                )?;
            } else {
                if let Some(component) = note["componentId"].as_str() {
                    let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM current_boards,json_each(CAST(current_boards.page AS TEXT),'$.manifest.components') AS c WHERE current_boards.id=? AND c.key=?)",
                        params![id,component], |r| r.get(0))?;
                    require(exists, "组件已不存在", "INVALID_ARGUMENT")?;
                }
                let count: i64 = tx.query_row(
                    "SELECT count(*) FROM board_notes WHERE board=?",
                    [id],
                    |r| r.get(0),
                )?;
                require(count < 100, "此看板的批注已满", "INVALID_ARGUMENT")?;
                tx.execute(
                    "INSERT INTO board_notes(board,id,note) VALUES(?,?,?)",
                    params![id, note_id, serde_json::to_string(&note)?],
                )?;
            }
            tx.commit()?;
            return Ok(json!({"revision":1,"annotation":note,"independentSave":true}));
        }
        let mut stmt = tx.prepare("SELECT note FROM board_notes WHERE board=? ORDER BY rowid")?;
        let mut notes = Vec::<Value>::new();
        for row in stmt.query_map([id], |r| r.get::<_, String>(0))? {
            notes.push(serde_json::from_str(&row?)?);
        }
        drop(stmt);
        if let Some(input) = input {
            require(
                input["expectedAnnotations"].is_array(),
                "缺少原批注列表",
                "INVALID_ARGUMENT",
            )?;
            require(
                input["expectedAnnotations"] == json!(notes),
                "批注已更新，请重新打开批注",
                "ANNOTATION_CONFLICT",
            )
            .map_err(|error| error.with_status(409))?;
            let mut replacements = input["annotations"].clone();
            super::model::validate_annotations(&replacements, None)?;
            let replacement_list = replacements.as_array_mut().unwrap();
            let originals: BTreeMap<_, _> = notes
                .iter()
                .map(|note| (note["id"].as_str().unwrap(), note))
                .collect();
            for note in replacement_list.iter_mut() {
                let note_id = string(note, "id")?.to_owned();
                let original = originals
                    .get(note_id.as_str())
                    .ok_or_else(|| invalid("新增批注需要单独提交"))?;
                require(
                    note["anchor"].is_object(),
                    "批注缺少位置",
                    "INVALID_ARGUMENT",
                )?;
                require(
                    note.get("status")
                        .is_none_or(|status| status == "open" || status == "resolved"),
                    "批注状态无效",
                    "INVALID_ARGUMENT",
                )?;
                if let Some(replies) = note.get("replies") {
                    let replies = replies
                        .as_array()
                        .ok_or_else(|| invalid("回复必须是数组"))?;
                    let mut ids = HashSet::new();
                    for reply in replies {
                        let id = super::model::identifier(&reply["id"], "reply id")?;
                        let message = string(reply, "text")?;
                        let created_at = string(reply, "createdAt")?;
                        require(
                            ids.insert(id)
                                && !message.trim().is_empty()
                                && message.chars().count() <= 4000
                                && !created_at.is_empty()
                                && created_at.chars().count() <= 100,
                            "批注回复无效",
                            "INVALID_ARGUMENT",
                        )?;
                    }
                }
                for field in ["author", "createdAt", "view"] {
                    let fields = note.as_object_mut().unwrap();
                    if let Some(value) = original.get(field) {
                        fields.insert(field.to_owned(), value.clone());
                    } else {
                        fields.remove(field);
                    }
                }
                tx.execute(
                    "UPDATE board_notes SET note=?3 WHERE board=?1 AND id=?2",
                    params![id, note_id, note.to_string()],
                )?;
            }
            for note in &notes {
                if !replacement_list.iter().any(|next| next["id"] == note["id"]) {
                    tx.execute(
                        "DELETE FROM board_notes WHERE board=?1 AND id=?2",
                        params![id, string(note, "id")?],
                    )?;
                }
            }
            tx.commit()?;
            return Ok(json!({"revision":1,"annotations":replacements,"independentSave":true}));
        }
        Ok(
            json!({"revision":1,"annotations":notes,"independentSave":true,"canAnnotate":true,"canManageAnnotations":true}),
        )
    }
    fn inspect(&self, id: &str) -> Result<Value> {
        let (bundle, _) = self.current(id)?;
        let schedule = Self::effective_schedule(&self.db()?, id, bundle.collector.as_ref())?;
        let interval = schedule.as_ref().map_or(0, Schedule::interval_seconds);
        let logs = self.history(id)?;
        Ok(
            json!({"schedule":schedule,"intervalSeconds":interval,"dataUpdatedAt":bundle.document["snapshot"]["updatedAt"],"files":bundle.files,"collector":bundle.collector,"sources":bundle.document["manifest"]["sources"],"logs":logs}),
        )
    }
    fn collect(&self, id: &str, scheduled_at: Option<i64>) -> Result<Value> {
        {
            let mut running = self
                .collecting
                .lock()
                .map_err(|_| invalid("采集锁不可用"))?;
            require(
                running.insert(id.to_owned()),
                "该看板正在采集",
                "COLLECTOR_BUSY",
            )?;
        }
        let start = Instant::now();
        let at = utcnow();
        let result = (|| {
            let access = self
                .package_access
                .read()
                .map_err(|_| invalid("发布目录锁不可用"))?;
            let (mut bundle, generation, directory) = self.current_with_directory(id)?;
            let spec = bundle
                .collector
                .as_ref()
                .ok_or_else(|| Error::new("NO_COLLECTOR", "此看板未配置采集脚本"))?;
            {
                let mut db = self.db()?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if let Some(at) = scheduled_at {
                    let due:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM current_boards WHERE id=? AND generation=? AND due<=?)",params![id,generation,at],|r|r.get(0))?;
                    if !due {
                        return Ok(json!({"skipped":true}));
                    }
                }
                let after = if bundle.navigation_group.is_some() {
                    scheduled_at
                } else {
                    Some(unix_seconds())
                };
                if let Some(after) = after {
                    let due = Self::effective_schedule(&tx, id, Some(spec))?
                        .map(|rule| rule.next_due(after))
                        .transpose()?
                        .flatten();
                    tx.execute(
                        "UPDATE current_boards SET due=? WHERE id=? AND generation=?",
                        params![due, id, generation],
                    )?;
                }
                tx.commit()?;
            }
            let writable = directory
                .as_deref()
                .map(|directory| self.writable_package(directory, std::slice::from_ref(&bundle)))
                .transpose()?;
            drop(access);
            let service = writable
                .as_ref()
                .map_or(&self.query_service, |writable| &writable.service);
            let data = collector::collect(
                &bundle.files,
                &bundle.executable_files,
                spec,
                self.runner
                    .as_ref()
                    .ok_or_else(|| invalid("缺少采集环境"))?,
                |output| {
                    let datasets = bundle.document["manifest"]["datasets"]
                        .as_object()
                        .ok_or_else(|| invalid("缺少数据集声明"))?;
                    let mut references = serde_json::Map::new();
                    for (key, definition) in datasets {
                        let path = output.join(format!("dataset-{key}.ndjson"));
                        let reference = collector::read_dataset_stream(
                            &path,
                            &definition["fields"],
                            &service.store.data,
                        )?;
                        references.insert(key.to_owned(), reference);
                    }
                    Ok(Value::Object(references))
                },
            )?;
            bundle.document["snapshot"]["datasetRefs"] = data;
            bundle.document["snapshot"]["updatedAt"] = json!(utcnow());
            self.publish_collected(id, &bundle, Some(&generation), service)
        })();
        self.collecting
            .lock()
            .map_err(|_| invalid("采集锁不可用"))?
            .remove(id);
        if result.as_ref().is_ok_and(|v| v["skipped"] == true) {
            return result;
        }
        self.logs()?.execute(
            "INSERT INTO runs(board,started,duration_ms,status,error,trigger_kind) VALUES(?,?,?,?,?,?)",
            params![
                id,
                at,
                start.elapsed().as_millis() as i64,
                if result.is_ok() { "success" } else { "failed" },
                result.as_ref().err().map(|e| &e.code),
                if scheduled_at.is_some() { "scheduled" } else { "manual" }
            ],
        )?;
        result
    }
    fn due(&self, at: i64) -> Result<Vec<String>> {
        let db = self.db()?;
        let mut stmt = db.prepare("SELECT id FROM current_boards WHERE due<=? ORDER BY due")?;
        let rows = stmt
            .query_map([at], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(rows)
    }
}

fn require_query_document(doc: &Value) -> Result<()> {
    require(
        doc["snapshot"]["datasets"]
            .as_object()
            .is_some_and(serde_json::Map::is_empty)
            && doc["manifest"]["components"].is_object()
            && ["datasetRefs", "componentDataRefs"].iter().all(|group| {
                doc["snapshot"][group]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .all(|(_, reference)| reference["table"].is_string())
            }),
        "发布内容必须引用 DuckDB 查询数据",
        "QUERY_DATA_REQUIRED",
    )
}

fn bytes(body: Vec<u8>, mime: &str) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "private, no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        body,
    )
        .into_response()
}
fn json_response(value: Value) -> Response {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(value)).into_response()
}
fn require_view_origin(
    ws: &Workspace,
    headers: &axum::http::HeaderMap,
    message: &str,
) -> Result<()> {
    let origin = url::Url::parse(&ws.public_url)
        .map_err(|_| invalid("工作区地址无效"))?
        .origin()
        .ascii_serialization();
    if headers.get(header::ORIGIN).and_then(|h| h.to_str().ok()) != Some(origin.as_str()) {
        return Err(Error::new("FORBIDDEN", message).with_status(403));
    }
    Ok(())
}
fn route(
    ws: &Workspace,
    method: Method,
    path: &str,
    role: Option<bool>,
    body: &[u8],
    headers: &axum::http::HeaderMap,
) -> Result<Response> {
    let segments: Vec<_> = path.trim_matches('/').split('/').collect();
    if let ["dashboard", id, key] = segments.as_slice() {
        require(method == Method::GET, "需要 GET", "INVALID_REQUEST")?;
        let target: Option<(String, String)> = ws.db()?.query_row(
            "SELECT b.id,b.access_key FROM current_dashboard_shares s
             JOIN board_navigation n ON n.board=s.entry_board AND n.origin=s.origin AND n.audience=s.audience
             JOIN current_boards b ON b.id=n.board WHERE s.id=? AND s.access_key=?",
            params![id, key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()?;
        let (board, access_key) = target.ok_or_else(not_found)?;
        return Ok((
            StatusCode::SEE_OTHER,
            [
                (header::LOCATION, ws.view_url(&board, &access_key)),
                (header::CACHE_CONTROL, "private, no-store".into()),
                (header::REFERRER_POLICY, "no-referrer".into()),
            ],
        )
            .into_response());
    }
    if let ["view", id, key, rest @ ..] = segments.as_slice() {
        if rest.is_empty() && !path.ends_with('/') {
            return Err(not_found());
        }
        // Link access is scoped to this dashboard. The service never maps URL paths to project files.
        let mut db = ws.db()?;
        let valid: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM current_boards WHERE id=? AND access_key=?)",
            params![id, key],
            |r| r.get(0),
        )?;
        if !valid {
            return Err(not_found());
        }
        if let ["read", generation, tool @ ("dashboard_view"
        | "dashboard_filter_options"
        | "component_data"
        | "dataset_export")] = rest
        {
            require(method == Method::POST, "需要 POST", "INVALID_REQUEST")?;
            let result = ws.read_data(&db, id, key, generation, tool, body)?;
            if *tool == "dataset_export" {
                return export_response(&result);
            }
            return Ok(json_response(result));
        }
        if let ["collection"] = rest {
            return match method {
                Method::GET => Ok(json_response(publication::reader_collection_summary(
                    &ws.collection_status(id)?,
                ))),
                Method::POST => {
                    require_view_origin(ws, headers, "立即更新需要同源访问")?;
                    ws.collect(id, None)?;
                    Ok(json_response(json!({"ok": true})))
                }
                _ => Err(not_found()),
            };
        }
        if let ["annotations", generation] = rest {
            if method == Method::POST {
                require_view_origin(ws, headers, "批注需要同源访问")?;
            }
            require(
                method == Method::GET || method == Method::POST,
                "需要 GET 或 POST",
                "INVALID_REQUEST",
            )?;
            return Ok(json_response(ws.annotations(
                id,
                generation,
                (method == Method::POST).then_some(body),
            )?));
        }
        if let ["queries", generation, action @ ("list" | "save" | "overwrite" | "rename" | "delete")] =
            rest
        {
            require(method == Method::POST, "需要 POST", "INVALID_REQUEST")?;
            require_view_origin(ws, headers, "查询历史需要同源访问")?;
            return Ok(json_response(ws.saved_queries(
                &mut db,
                id,
                key,
                generation,
                &serde_json::from_slice(body)?,
                action,
            )?));
        }
        if let ["table-settings", generation] = rest {
            require(method == Method::POST, "需要 POST", "INVALID_REQUEST")?;
            require_view_origin(ws, headers, "表格配置需同源保存")?;
            return Ok(json_response(ws.save_table_settings(
                &mut db,
                id,
                key,
                generation,
                &serde_json::from_slice(body)?,
            )?));
        }
        require(method == Method::GET, "需要 GET", "INVALID_REQUEST")?;
        return match rest{
            []=>Ok(bytes(format!("<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Charts Design</title>{}<link rel=\"stylesheet\" href=\"app.css\"><div id=\"root\"></div><script src=\"preview.js\"></script></html>",assets::favicon_link()).into_bytes(),"text/html; charset=utf-8")),
            ["document.json"]=>Ok(bytes(serde_json::to_vec(&ws.reader_page(&mut db,id,key)?)?,"application/json")),
            ["preview.js"]=>Ok(bytes(fs::read(assets::dist().join("preview.js"))?,"application/javascript")),
            ["app.css"]=>Ok(bytes(fs::read(assets::dist().join("app.css"))?,"text/css")),
            _=>Err(not_found()),
        };
    }
    let manager = role.ok_or_else(not_found)?;
    let answer = match (method, segments.as_slice()) {
        (Method::GET, ["api", "boards"]) => ws.list(manager)?,
        (_, _) if !manager => {
            return Err(Error::new("FORBIDDEN", "需要工作区管理权限").with_status(403))
        }
        (Method::GET, ["api", "publication-inbox"]) => {
            json!({"directory":ws.inbox.as_ref().ok_or_else(not_found)?,"formatVersion":1})
        }
        (Method::PUT, ["api", "dashboard"] | ["api", "boards"] | ["api", "boards", _])
            if headers
                .get(header::CONTENT_TYPE)
                .is_some_and(|value| value == publication::DIRECTORY_PACKAGE) =>
        {
            ws.publish_directory(path, body, package_entry(headers))?
        }
        (Method::PUT, ["api", "dashboard"] | ["api", "boards"] | ["api", "boards", _])
            if headers
                .get(header::CONTENT_TYPE)
                .is_some_and(|value| value == publication::LOCAL_PACKAGE) =>
        {
            ws.publish_local(path, body, package_entry(headers))?
        }
        (Method::PUT, ["api", "dashboard"] | ["api", "boards"] | ["api", "boards", _]) => {
            return Err(
                Error::new("UNSUPPORTED_MEDIA_TYPE", "发布需要 DuckDB 数据包").with_status(415),
            );
        }
        (Method::GET, ["api", "boards", id, "collection"]) => ws.collection_status(id)?,
        (Method::GET, ["api", "boards", id, "management"]) => ws.inspect(id)?,
        (Method::PUT, ["api", "boards", id, "schedule"]) => ws.schedule(id, body)?,
        (Method::POST, ["api", "boards", id, "collect"]) => ws.collect(id, None)?,
        _ => return Err(not_found()),
    };
    Ok(json_response(answer))
}

fn failure(e: Error) -> Response {
    (
        StatusCode::from_u16(e.status).unwrap_or(StatusCode::BAD_REQUEST),
        Json(e.json()),
    )
        .into_response()
}

fn require_view_component(document: &Value, args: &Value) -> Result<()> {
    let id = string(args, "componentId")?;
    require(
        document["manifest"]["components"].get(id).is_some(),
        "页面没有这个组件",
        "INVALID_ARGUMENT",
    )
}

fn export_response(result: &Value) -> Result<Response> {
    let path = Path::new(string(&result["export"], "path")?);
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    #[cfg(unix)]
    {
        fs::remove_file(path)?;
        if let Some(directory) = path.parent() {
            fs::remove_dir(directory)?;
        }
    }
    let stream = tokio_util::io::ReaderStream::new(tokio::fs::File::from_std(file));
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"data.csv\"".to_owned(),
            ),
            (header::CACHE_CONTROL, "private, no-store".to_owned()),
            (header::CONTENT_LENGTH, length.to_string()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

async fn handle(State(ws): State<Arc<Workspace>>, req: Request<Body>) -> Response {
    let path = req.uri().path().to_owned();
    let method = req.method().clone();
    if path == "/health" && method == Method::GET {
        return json_response(
            json!({"ok":true,"role":"publication","release":{"commit":env::var("CHARTS_IMAGE_COMMIT").ok()}}),
        );
    }
    let headers = req.headers().clone();
    let role = if path.starts_with("/api/") {
        match ws.role(
            req.headers()
                .get(header::AUTHORIZATION)
                .and_then(|s| s.to_str().ok())
                .unwrap_or(""),
        ) {
            Ok(manage) => Some(manage),
            Err(e) => return failure(e),
        }
    } else {
        None
    };
    if method == Method::PUT
        && role == Some(true)
        && (path == "/api/dashboard"
            || path == "/api/boards"
            || matches!(
                path.split('/').collect::<Vec<_>>().as_slice(),
                ["", "api", "boards", _]
            ))
        && headers
            .get(header::CONTENT_TYPE)
            .is_some_and(|header| header == publication::DATABASE_PACKAGE)
    {
        return match receive_publication(ws, &path, &headers, req.into_body()).await {
            Ok(value) => json_response(value),
            Err(error) => failure(error),
        };
    }
    let reader_write = method == Method::POST
        && path.starts_with("/view/")
        && (path.contains("/annotations/")
            || path.contains("/queries/")
            || path.contains("/read/")
            || path.contains("/table-settings/"));
    let body = if reader_write
        || (method == Method::PUT
            && role == Some(true)
            && (path.ends_with("/schedule")
                || headers.get(header::CONTENT_TYPE).is_some_and(|value| {
                    value == publication::LOCAL_PACKAGE || value == publication::DIRECTORY_PACKAGE
                })))
    {
        let limit = if reader_write && path.contains("/annotations/") {
            16 * 1024 * 1024
        } else {
            32 * 1024
        };
        match to_bytes(req.into_body(), limit).await {
            Ok(b) => b,
            Err(_) => {
                return failure(
                    Error::new("PAYLOAD_TOO_LARGE", "请求内容超过限制").with_status(413),
                )
            }
        }
    } else {
        Default::default()
    };
    match tokio::task::spawn_blocking(move || route(&ws, method, &path, role, &body, &headers))
        .await
    {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => failure(e),
        Err(_) => failure(Error::new("INTERNAL_ERROR", "工作区请求失败").with_status(500)),
    }
}

fn package_entry(headers: &axum::http::HeaderMap) -> bool {
    headers
        .get(publication::PACKAGE_ENTRY_HEADER)
        .is_some_and(|value| value == "manifest")
}

async fn receive_publication(
    workspace: Arc<Workspace>,
    path: &str,
    headers: &axum::http::HeaderMap,
    mut body: Body,
) -> Result<Value> {
    let compressed = match headers.get(header::CONTENT_ENCODING) {
        None => false,
        Some(value) if value.as_bytes().eq_ignore_ascii_case(b"gzip") => true,
        Some(value) if value.as_bytes().eq_ignore_ascii_case(b"identity") => false,
        Some(_) => {
            return Err(
                Error::new("UNSUPPORTED_ENCODING", "发布包编码须为原始数据流或 gzip")
                    .with_status(415),
            )
        }
    };
    let mut file = tokio::fs::File::from_std(tempfile::tempfile_in(&workspace.run_root)?);
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|error| Error::new("INVALID_REQUEST", error.to_string()))?;
        if let Ok(bytes) = frame.into_data() {
            file.write_all(&bytes).await?;
        }
    }
    file.flush().await?;
    let mut file = file.into_std().await;
    let path = path.to_owned();
    let package_entry = package_entry(headers);
    tokio::task::spawn_blocking(move || {
        file.rewind()?;
        let incoming = workspace.incoming_package()?;
        let bundles = if compressed {
            publication::import_database_package(
                &incoming.service,
                flate2::read::MultiGzDecoder::new(file),
            )?
        } else {
            publication::import_database_package(&incoming.service, file)?
        };
        workspace.finish_publication(&path, &bundles, &incoming.service, package_entry)
    })
    .await
    .map_err(|_| Error::new("INTERNAL_ERROR", "工作区发布失败").with_status(500))?
}

impl Workspace {
    fn inbox_entry(&self, entry: &str) -> Result<PathBuf> {
        let inbox = self.inbox.as_ref().ok_or_else(not_found)?;
        require(
            super::validation::is_lower_hex(entry, 32),
            "发布暂存标识无效",
            "INVALID_ARGUMENT",
        )?;
        let directory = inbox.join(entry);
        require(
            fs::symlink_metadata(&directory)?.is_dir() && directory.canonicalize()? == directory,
            "发布暂存目录无效",
            "INVALID_PATH",
        )?;
        Ok(directory)
    }

    fn publish_directory(&self, path: &str, body: &[u8], package_entry: bool) -> Result<Value> {
        let path = path.trim_end_matches('/');
        let request: DirectoryPublication = serde_json::from_slice(body)?;
        let inbox = self.inbox_entry(&request.entry)?;
        let whole_dashboard = path == "/api/dashboard";
        require(
            !request.packages.is_empty()
                && (!whole_dashboard || request.packages.len() == 1)
                && request
                    .packages
                    .iter()
                    .enumerate()
                    .all(|(index, name)| *name == index.to_string())
                && fs::read_dir(&inbox)?.count() == request.packages.len(),
            "发布包必须使用从 0 开始的连续编号目录",
            "INVALID_PATH",
        )?;
        let mut directories = Vec::new();
        let mut bundles = Vec::new();
        let mut items = Vec::new();
        for name in request.packages {
            let source = inbox.join(name);
            require(
                fs::symlink_metadata(&source)?.is_dir() && source.canonicalize()? == source,
                "发布包必须使用暂存区内的真实目录",
                "INVALID_PATH",
            )?;
            let staged = self.new_package_directory()?;
            dashboard_package::copy(&source, staged.path())?;
            let pages = if whole_dashboard {
                require(
                    staged.path().join("pages").is_dir(),
                    "整份看板发布必须提供多页看板包",
                    "INVALID_DOCUMENT",
                )?;
                dashboard_package::load_pages(staged.path())?
            } else {
                vec![dashboard_package::load(staged.path())?]
            };
            for bundle in pages {
                items.push(self.prepare_staged(&bundle, staged.path())?);
                bundles.push(bundle);
            }
            directories.push(staged);
        }
        let receipt = self.finish_staged(path, &bundles, &items, package_entry)?;
        for directory in directories {
            let _ = directory.keep();
        }
        Ok(receipt)
    }

    fn publish_local(&self, path: &str, body: &[u8], package_entry: bool) -> Result<Value> {
        let request: Value = serde_json::from_slice(body)?;
        let directory = self.inbox_entry(string(&request, "entry")?)?;
        let manifest = directory.join("manifest.json");
        let database = directory.join("publication.duckdb");
        for file in [&manifest, &database] {
            require(
                fs::symlink_metadata(file)?.is_file(),
                "发布暂存文件无效",
                "INVALID_PATH",
            )?;
        }
        require(
            manifest.metadata()?.len() <= 16 * 1024 * 1024,
            "发布清单超过 16 MiB",
            "PAYLOAD_TOO_LARGE",
        )?;
        let incoming = self.incoming_package()?;
        let bundles =
            publication::import_database_file(&incoming.service, &fs::read(manifest)?, &database)?;
        self.finish_publication(
            path.trim_end_matches('/'),
            &bundles,
            &incoming.service,
            package_entry,
        )
    }

    fn finish_publication(
        &self,
        path: &str,
        bundles: &[Bundle],
        source: &Service,
        package_entry: bool,
    ) -> Result<Value> {
        let data = &source.store.data;
        let bundles = bundles
            .iter()
            .map(|bundle| {
                require_query_document(&bundle.document)?;
                Ok(bundle.with_document(source.store.compact(&bundle.document)?))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut directories = Vec::new();
        let mut items = Vec::new();
        if path == "/api/dashboard" {
            publication::group_keys(&bundles)?;
            let directory = self.new_package_directory()?;
            dashboard_package::write_group(directory.path(), &bundles, data)?;
            for bundle in &bundles {
                items.push(self.prepare_staged(bundle, directory.path())?);
            }
            directories.push(directory);
        } else {
            for bundle in &bundles {
                let directory = self.new_package_directory()?;
                dashboard_package::write(directory.path(), bundle, data)?;
                items.push(self.prepare_staged(bundle, directory.path())?);
                directories.push(directory);
            }
        }
        let receipt = self.finish_staged(path, &bundles, &items, package_entry)?;
        for directory in directories {
            let _ = directory.keep();
        }
        Ok(receipt)
    }

    fn finish_staged(
        &self,
        path: &str,
        bundles: &[Bundle],
        items: &[PreparedPublication],
        package_entry: bool,
    ) -> Result<Value> {
        if let Some(id) = path.strip_prefix("/api/boards/") {
            require(
                bundles.len() == 1,
                "单张发布须提供一个看板",
                "INVALID_ARGUMENT",
            )?;
            let mut result = self.activate_publication(id, &bundles[0], &items[0], None)?;
            result["directory"] = json!(self.root);
            Ok(result)
        } else {
            self.publish_batch(bundles, items, path == "/api/dashboard", package_entry)
        }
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
                            eprintln!("scheduled collection: {}", e.code);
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

pub(super) fn serve_package(path: &Path, port: u16) -> Result<()> {
    let bundles = dashboard_package::load_pages(path)?;
    let directory = path.canonicalize()?;
    let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))?;
    listener.set_nonblocking(true)?;
    let temporary = tempfile::tempdir()?;
    let root = temporary.path().join("current");
    let run_root = temporary.path().join("run");
    exports::private_directory(&root)?;
    let workspace = Workspace {
        query_service: Service::new_for_publication(&run_root, None)?,
        _lock: tempfile::tempfile_in(&root)?,
        root,
        run_root,
        public_url: format!("http://{}", listener.local_addr()?),
        manager: Uuid::new_v4().simple().to_string(),
        reader: None,
        runner: None,
        inbox: None,
        collecting: Mutex::new(HashSet::new()),
        package_access: RwLock::new(()),
    };
    workspace.initialize()?;
    let generation = Uuid::new_v4().simple().to_string();
    let items = bundles
        .iter()
        .map(|bundle| {
            let page =
                dashboard_package::page_directory(&directory, string(&bundle.document, "id")?)?;
            workspace.prepare_reader(bundle, page, generation.clone())
        })
        .collect::<Result<Vec<_>>>()?;
    let receipt = if directory.join("pages").is_dir() {
        workspace.publish_batch(&bundles, &items, true, true)?
    } else {
        let bundle = &bundles[0];
        workspace.activate_publication(&bundle.key()?, bundle, &items[0], None)?
    };
    let view_url = string(&receipt, "viewUrl")?;
    let runtime = tokio::runtime::Runtime::new()?;
    runtime.block_on(async {
        let listener = tokio::net::TcpListener::from_std(listener)?;
        let shutdown = super::server::shutdown_signal()?;
        println!("{view_url}");
        axum::serve(
            listener,
            Router::new()
                .fallback(handle)
                .with_state(Arc::new(workspace)),
        )
        .with_graceful_shutdown(shutdown)
        .await?;
        Ok(())
    })
}

#[cfg(test)]
#[path = "../../tests/unit/publication_server.rs"]
mod tests;
