//! Transactional project lifecycle, immutable checkpoints and durable cloud state.
use super::{
    cloud::{self, CloudDatabase},
    data::LocalData,
    error::{require, Error, Result},
    model,
    serialization::{equivalent_json, json_bytes, utcnow},
    structure,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
pub fn defaults() -> Value {
    json!({"history":{"keepCheckpoints":100},"loading":{"debounceMs":150,"maxConcurrent":4,"pageSize":50}})
}
pub fn write_json(path: &Path, value: &Value) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| Error::new("INVALID_PATH", "File needs a parent directory"))?;
    fs::create_dir_all(parent)?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("asset");
    let temp = parent.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(&serde_json::to_vec_pretty(value)?)?;
        file.flush()?;
        fs::rename(&temp, path)?;
        Ok(())
    })();
    let _ = fs::remove_file(&temp);
    result
}
fn raw(v: &Value) -> Result<String> {
    String::from_utf8(json_bytes(v)?).map_err(|_| Error::new("INVALID_JSON", "Expected UTF-8 JSON"))
}
fn parse(s: String) -> Result<Value> {
    Ok(serde_json::from_str(&s)?)
}
fn revision_from(doc: &Value) -> Result<i64> {
    doc["revision"]
        .as_i64()
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Invalid revision"))
}
fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}
fn notes(doc: &Value) -> Value {
    doc["manifest"]
        .get("annotations")
        .cloned()
        .unwrap_or_else(|| json!([]))
}
fn ensure_dir(path: &Path) -> Result<PathBuf> {
    fs::create_dir_all(path)?;
    Ok(path.canonicalize()?)
}

pub(crate) fn init_sqlite_saved_queries(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS saved_queries(board TEXT NOT NULL, scope TEXT NOT NULL, name TEXT NOT NULL, conditions TEXT NOT NULL, PRIMARY KEY(board,scope,name));")?;
    Ok(())
}

pub(crate) fn sqlite_saved_queries(
    db: &Connection,
    board: &str,
    args: &Value,
    save: bool,
) -> Result<Value> {
    let scope = args["tableId"].as_str().unwrap_or("");
    if save {
        let name = args["name"].as_str().unwrap().trim();
        let inserted = db.execute(
                "INSERT INTO saved_queries VALUES (?1,?2,?3,?4) ON CONFLICT(board,scope,name) DO NOTHING",
                params![board, scope, name, raw(&args["conditions"])?],
            )?;
        require(
            inserted == 1,
            "已有同名查询，请换一个名称。",
            "ALREADY_EXISTS",
        )?;
        return Ok(json!({"saved":true}));
    }
    let mut statement = db.prepare(
        "SELECT name,conditions FROM saved_queries WHERE board=?1 AND scope=?2 ORDER BY name",
    )?;
    let mut rows = statement.query(params![board, scope])?;
    let mut queries = Vec::new();
    while let Some(row) = rows.next()? {
        queries.push(json!({"name":row.get::<_,String>(0)?,"conditions":parse(row.get(1)?)?}));
    }
    Ok(json!({"queries":queries}))
}
#[derive(Clone)]
pub struct Store {
    pub root: PathBuf,
    pub path: PathBuf,
    pub project_root: Option<PathBuf>,
    pub runtime_root: PathBuf,
    pub config: Value,
    pub data: LocalData,
    author_input: Option<LocalData>,
    pub database: Option<CloudDatabase>,
    pub project: String,
    pub cos_enabled: bool,
    pub(crate) versions_initialized: OnceLock<()>,
}
impl Store {
    pub fn new(root: &Path, project: Option<&Path>) -> Result<Self> {
        Self::new_with_data(root, project, None)
    }

    pub(super) fn new_with_data(
        root: &Path,
        project: Option<&Path>,
        data: Option<LocalData>,
    ) -> Result<Self> {
        super::publication::check_draft_path(root)?;
        if let Some(project) = project {
            super::publication::check_draft_path(project)?;
        }
        let runtime_root = ensure_dir(root)?;
        let project_root = project.map(ensure_dir).transpose()?;
        if cloud::cloud_enabled()? {
            let project_root = project_root.ok_or_else(|| {
                Error::new("PROJECT_REQUIRED", "Cloud storage requires a named project")
            })?;
            let project = project_root
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| {
                    Error::new("INVALID_PROJECT", "Cloud storage requires a named project")
                })?
                .to_owned();
            let database = CloudDatabase::new()?;
            let config = database.call("ensure", &project, &json!({"config":defaults()}))?;
            let cos_enabled = config["storageFormat"] == "cos-v1";
            let root = ensure_dir(&project_root.join("dashboards"))?;
            let data =
                LocalData::with_cloud(&runtime_root.join("data-cache"), &project, cos_enabled)?;
            let partition_fields = config["storage"]["partitionFields"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| {
                    v.as_str().map(str::to_owned).ok_or_else(|| {
                        Error::new("INVALID_CONFIG", "Partition fields must be strings")
                    })
                })
                .collect::<Result<Vec<_>>>()?;
            data.set_partition_fields(&partition_fields)?;
            return Ok(Self {
                path: root.join("dashboards.sqlite3"),
                root,
                project_root: Some(project_root),
                runtime_root,
                config,
                data,
                author_input: None,
                database: Some(database),
                project,
                cos_enabled,
                versions_initialized: OnceLock::new(),
            });
        }
        let config = if let Some(project) = &project_root {
            let path = project.join("charts-project.json");
            if !path.exists() {
                write_json(&path, &defaults())?;
            }
            let mut config = defaults();
            let saved: Value = serde_json::from_slice(&fs::read(path)?)?;
            for key in ["history", "loading"] {
                if let Some(extra) = saved.get(key) {
                    let extra = extra.as_object().ok_or_else(|| {
                        Error::new("INVALID_CONFIG", "Project settings must be objects")
                    })?;
                    config[key].as_object_mut().unwrap().extend(extra.clone());
                }
            }
            require(
                config["history"]["keepCheckpoints"]
                    .as_i64()
                    .is_some_and(|n| (1..=10000).contains(&n)),
                "Invalid checkpoint retention",
                "INVALID_DOCUMENT",
            )?;
            config
        } else {
            defaults()
        };
        let root = if let Some(project) = &project_root {
            ensure_dir(&project.join("dashboards"))?
        } else {
            runtime_root.clone()
        };
        let data = match data {
            Some(data) => data,
            None => {
                let data_root = project_root.as_ref().map_or_else(
                    || root.clone(),
                    |path| {
                        let legacy = path.join("data");
                        if legacy.join("data.sqlite3").is_file()
                            || legacy.join("data.duckdb").is_file()
                        {
                            legacy
                        } else {
                            runtime_root.join("dataset-input")
                        }
                    },
                );
                LocalData::new_query_store(&data_root)?
            }
        };
        let store = Self {
            path: root.join("dashboards.sqlite3"),
            root,
            project: project_root
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            project_root,
            runtime_root,
            config,
            data,
            author_input: None,
            database: None,
            cos_enabled: false,
            versions_initialized: OnceLock::new(),
        };
        let db = store.connect()?;
        db.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS boards(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,document TEXT NOT NULL);CREATE TABLE IF NOT EXISTS revisions(board_id TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,action TEXT NOT NULL,document TEXT NOT NULL,PRIMARY KEY(board_id,revision));")?;
        if store.is_project() {
            db.execute_batch("CREATE TABLE IF NOT EXISTS checkpoint_meta(board_id TEXT,revision INTEGER,name TEXT,published INTEGER DEFAULT 0,PRIMARY KEY(board_id,revision));CREATE TABLE IF NOT EXISTS batches(board_id TEXT PRIMARY KEY,batch_id TEXT,base_revision INTEGER);CREATE TABLE IF NOT EXISTS annotations(board_id TEXT PRIMARY KEY,payload TEXT);CREATE TABLE IF NOT EXISTS annotation_events(board_id TEXT,at TEXT,revision INTEGER,payload TEXT);CREATE INDEX IF NOT EXISTS annotation_events_board ON annotation_events(board_id);")?;
            db.execute_batch(
                "CREATE TABLE IF NOT EXISTS dashboard_packages (
                    board_id TEXT NOT NULL, revision INTEGER NOT NULL, directory TEXT NOT NULL,
                    PRIMARY KEY(board_id, revision)
                )",
            )?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&store.path, fs::Permissions::from_mode(0o600));
        }
        Ok(store)
    }
    pub fn saved_queries(&self, board: &str, args: &Value, save: bool) -> Result<Value> {
        if let Some(database) = &self.database {
            return database.with_function("charts_saved_queries")?.call(
                if save { "save" } else { "list" },
                &self.project,
                args,
            );
        }
        let db = self.connect()?;
        init_sqlite_saved_queries(&db)?;
        sqlite_saved_queries(&db, board, args, save)
    }
    pub fn is_project(&self) -> bool {
        self.project_root.is_some()
    }
    pub(super) fn needs_authoring_data(&self) -> bool {
        self.is_project() && self.database.is_none() && self.author_input.is_none()
    }
    pub(super) fn with_authoring_data(&self) -> Result<Self> {
        let mut store = self.clone();
        store.data = LocalData::temporary_query_store(&self.runtime_root)?;
        store.author_input = Some(self.data.clone());
        Ok(store)
    }
    pub(super) fn mount_authoring_package(
        &self,
        directory: Option<&Path>,
        document: &Value,
    ) -> Result<()> {
        if let Some(directory) = directory.filter(|_| self.author_input.is_some()) {
            self.data.mount_dashboard_package(directory, document)?;
        }
        Ok(())
    }
    fn mount_authoring_inputs(&self, references: &[Value]) -> Result<()> {
        let Some(input) = &self.author_input else {
            return Ok(());
        };
        let mut imported = Vec::new();
        for reference in references {
            let version = super::service::string(reference, "version")?;
            if self.data.find_local_reference(version)?.is_none() {
                let stored = input.describe(version)?;
                require(
                    stored == *reference,
                    "Local data reference does not match its immutable version",
                    "INVALID_DOCUMENT",
                )?;
                imported.push(stored);
            }
        }
        let root = input.root.as_deref().expect("local author input directory");
        self.data
            .mount_query_references(&root.join("data.duckdb"), &imported)
    }
    pub fn connect(&self) -> Result<Connection> {
        require(
            self.database.is_none(),
            "Cloud projects use PostgreSQL transactions",
            "UNSUPPORTED_OPERATION",
        )?;
        let db = Connection::open(&self.path)?;
        db.busy_timeout(Duration::from_secs(10))?;
        Ok(db)
    }
    /// Reuse the data adapter's private storage client and checked ACL.
    pub fn cloud_assets(&self) -> Result<&cloud::CloudAssets> {
        self.data
            .cloud
            .as_ref()
            .map(|data| &data.assets)
            .ok_or_else(|| {
                Error::new(
                    "UNSUPPORTED_OPERATION",
                    "Cloud assets require a cloud project",
                )
            })
    }
    pub fn decode(&self, doc: &Value) -> Result<Value> {
        if self.database.is_some() {
            self.cloud_assets()?.hydrate_document(doc)
        } else {
            Ok(doc.clone())
        }
    }
    pub fn encode(&self, doc: &Value, previous: Option<&Value>) -> Result<Value> {
        if !self.cos_enabled {
            return Ok(doc.clone());
        }
        if model::live_datasets(doc)
            .as_object()
            .is_some_and(|o| !o.is_empty())
        {
            return self.cloud_assets()?.save_document(doc);
        }
        let changed = previous
            .filter(|p| {
                p.get("computed").is_some()
                    && model::live_datasets(p)
                        .as_object()
                        .is_none_or(|m| m.is_empty())
            })
            .and_then(|p| {
                let same = ["metrics", "datasets", "filters"]
                    .iter()
                    .all(|k| p["manifest"][*k] == doc["manifest"][*k])
                    && ["datasetRefs", "componentDataRefs"]
                        .iter()
                        .all(|k| p["snapshot"].get(*k) == doc["snapshot"].get(*k));
                if same {
                    Some(
                        doc["manifest"]["components"]
                            .as_object()
                            .into_iter()
                            .flatten()
                            .filter(|(k, c)| p["manifest"]["components"].get(*k) != Some(*c))
                            .map(|(k, _)| k.clone())
                            .collect::<Vec<_>>(),
                    )
                } else {
                    None
                }
            });
        let view = super::view::LocalView::new(self.data.clone());
        let prepared = view.prepare_select(doc, None, None, None, changed.as_deref(), false)?;
        let mut computed = prepared["computed"].clone();
        if let Some(filters) = doc["manifest"]["filters"].as_array() {
            for selection in filters {
                if selection["op"] != "in"
                    || selection["required"] != true
                    || selection["selectionMode"] != "single"
                {
                    continue;
                }
                let id = selection["id"].as_str().unwrap_or("");
                let unchanged = selection["componentIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .all(|v| {
                        !changed.as_ref().is_some_and(|changed| {
                            v.as_str().is_some_and(|v| changed.iter().any(|c| c == v))
                        })
                    });
                let previous_page = if changed.is_some() && unchanged {
                    previous.and_then(|p| p["computed"]["filterPages"].get(id))
                } else {
                    None
                };
                let page = if let Some(page) = previous_page {
                    page.clone()
                } else {
                    view.filter_options(doc, id, "", 0, 100)?
                };
                if page["hasMore"] == false && json_bytes(&page["values"])?.len() <= 4096 {
                    if !computed["filterPages"].is_object() {
                        computed["filterPages"] = json!({});
                    }
                    computed["filterPages"][id] = page;
                }
            }
        }
        if let (Some(previous), Some(changed)) = (previous, changed) {
            for group in ["components", "tables", "grouped", "filterUnavailable"] {
                let mut values = serde_json::Map::new();
                if let Some(old) = previous["computed"][group].as_object() {
                    for (key, value) in old {
                        if doc["manifest"]["components"].get(key).is_some()
                            && !changed.contains(key)
                        {
                            values.insert(key.clone(), value.clone());
                        }
                    }
                }
                if let Some(new) = computed[group].as_object() {
                    values.extend(new.clone());
                }
                computed[group] = Value::Object(values);
            }
        }
        let mut saved = doc.clone();
        saved["computed"] = computed;
        saved["statisticalArtifacts"] =
            super::statistics::statistical_artifacts(&self.statistical_document(doc)?);
        self.cloud_assets()?.save_document(&saved)
    }
    pub fn compact(&self, document: &Value) -> Result<Value> {
        let mut doc = document.clone();
        doc.as_object_mut()
            .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Document must be an object"))?
            .remove("computed");
        let embedded = doc
            .pointer_mut("/snapshot/datasets")
            .and_then(Value::as_object_mut)
            .map(std::mem::take)
            .ok_or_else(|| Error::new("INVALID_DOCUMENT", "snapshot.datasets must be an object"))?;
        if doc["snapshot"].get("datasetRefs").is_none() {
            doc["snapshot"]["datasetRefs"] = json!({});
        }
        for (key, rows) in embedded {
            let fields = &doc["manifest"]["datasets"][&key]["fields"];
            let rows = rows
                .as_array()
                .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Rows must be an array"))?;
            let reference = self.data.import_rows(rows, fields)?;
            doc["snapshot"]["datasetRefs"][&key] = reference;
        }
        if doc["snapshot"].get("componentDataRefs").is_none() {
            doc["snapshot"]["componentDataRefs"] = json!({});
        }
        let components = doc["manifest"]["components"]
            .as_object()
            .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Components must be an object"))?
            .clone();
        for (key, component) in components {
            let mut c = component.clone();
            structure::normalize_component(&mut c)?;
            if c["kind"] == "legacy" && c["family"] == "table" {
                if !c["binding"].is_object() || c["binding"] == json!({}) {
                    let rows = arr(&c["config"]["rows"]);
                    if !rows.is_empty() {
                        let fields = model::inferred_fields(&rows)?;
                        let reference = self.data.import_rows(&rows, &fields)?;
                        c["config"]["rows"] = json!([]);
                        c["config"]["rowsRef"] = reference["version"].clone();
                        doc["snapshot"]["componentDataRefs"][&key] = reference;
                    } else if c["config"]["rowsRef"]
                        != doc["snapshot"]["componentDataRefs"][&key]["version"]
                    {
                        doc["snapshot"]["componentDataRefs"]
                            .as_object_mut()
                            .unwrap()
                            .remove(&key);
                    }
                } else {
                    c["config"]["rows"] = json!([]);
                }
            }
            doc["manifest"]["components"][&key] = c;
        }
        let names: HashSet<String> = doc["manifest"]["components"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        doc["snapshot"]["componentDataRefs"]
            .as_object_mut()
            .unwrap()
            .retain(|k, _| names.contains(k));
        let references = super::data::query_references(&doc);
        self.mount_authoring_inputs(&references)?;
        for reference in &references {
            let version = reference["version"].as_str().ok_or_else(|| {
                Error::new(
                    "INVALID_DOCUMENT",
                    "Local data version must be a content hash",
                )
            })?;
            require(
                self.data.describe(version)? == *reference,
                "Local data reference does not match its immutable version",
                "INVALID_DOCUMENT",
            )?;
        }
        self.statistical_document(&doc)?;
        model::validate(&doc)?;
        Ok(doc)
    }
    pub fn statistical_document(&self, document: &Value) -> Result<Value> {
        let mut doc = document.clone();
        let components = doc["manifest"]["components"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, v)| v["kind"] == "statistical")
            .map(|(_, v)| v.clone())
            .collect::<Vec<_>>();
        for c in components {
            let key = c["datasetId"].as_str().unwrap_or("");
            if let Some(reference) = doc["snapshot"]["datasetRefs"].get(key).cloned() {
                require(
                    reference["rowCount"].as_u64().is_some_and(|n| n <= 5000),
                    "Statistical plots accept at most 5000 raw rows",
                    "INVALID_DOCUMENT",
                )?;
                doc["snapshot"]["datasets"][key] = json!(self.data.all_rows(&reference)?);
            }
            super::statistics::validate_statistical(&doc, &c)?;
        }
        Ok(doc)
    }
    pub fn hydrate(&self, document: &Value) -> Result<Value> {
        let doc = document;
        let refs = doc["snapshot"]["datasetRefs"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let tables = doc["snapshot"]["componentDataRefs"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let count: u64 = refs
            .values()
            .chain(tables.values())
            .map(|r| r["rowCount"].as_u64().unwrap_or(u64::MAX))
            .fold(0, u64::saturating_add);
        require(
            count <= model::MAX_ROWS as u64,
            "Large local data cannot be embedded in a snapshot; use dataset_export for full CSV",
            "LOCAL_DATA_REQUIRED",
        )?;
        let doc = self.embed_publication_rows(document)?;
        model::validate(&doc)?;
        Ok(doc)
    }
    pub fn embed_publication_rows(&self, document: &Value) -> Result<Value> {
        let mut doc = document.clone();
        let refs = doc["snapshot"]["datasetRefs"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let tables = doc["snapshot"]["componentDataRefs"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        for (key, r) in refs {
            doc["snapshot"]["datasets"][key] = json!(self.data.all_rows(&r)?);
        }
        for (key, r) in tables {
            if doc["manifest"]["components"].get(&key).is_some() {
                doc["manifest"]["components"][&key]["config"]["rows"] =
                    json!(self.data.all_rows(&r)?);
                doc["manifest"]["components"][&key]["config"]
                    .as_object_mut()
                    .unwrap()
                    .remove("rowsRef");
            }
        }
        doc["snapshot"]
            .as_object_mut()
            .unwrap()
            .remove("datasetRefs");
        doc["snapshot"]
            .as_object_mut()
            .unwrap()
            .remove("componentDataRefs");
        Ok(doc)
    }
    pub fn compatible(&self, doc: &Value) -> Result<Value> {
        if self.is_project() || doc["snapshot"]["localMode"] == true {
            return Ok(doc.clone());
        }
        let count = doc["snapshot"]["datasetRefs"]
            .as_object()
            .into_iter()
            .flatten()
            .chain(
                doc["snapshot"]["componentDataRefs"]
                    .as_object()
                    .into_iter()
                    .flatten(),
            )
            .map(|(_, r)| r["rowCount"].as_u64().unwrap_or(u64::MAX))
            .fold(0, u64::saturating_add);
        if count <= model::MAX_ROWS as u64 {
            self.hydrate(doc)
        } else {
            Ok(doc.clone())
        }
    }
    pub fn create(&self, board: &str, title: &str, document: Option<&Value>) -> Result<Value> {
        model::check_identifier(board)?;
        if self.needs_authoring_data() {
            return self.with_authoring_data()?.create(board, title, document);
        }
        let mut doc = if let Some(doc) = document {
            doc.clone()
        } else {
            model::new_document(board, title)?
        };
        doc["id"] = json!(board);
        doc["revision"] = json!(1);
        model::validate(&doc)?;
        for (key, c) in doc["manifest"]["components"].as_object().unwrap() {
            model::validate_component_content(c, key)?;
        }
        doc = self.compact(&doc)?;
        if let Some(db) = &self.database {
            let mut n = notes(&doc);
            Self::note_context(&doc, &mut n, &json!([]), document.is_some());
            doc["manifest"]["annotations"] = n;
            return self.decode(&db.call(
                "create",
                &self.project,
                &json!({"board":board,"document":self.encode(&doc,None)?,"at":utcnow()}),
            )?);
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let raw = raw(&doc)?;
        match tx.execute("INSERT INTO boards VALUES(?,?,?)", params![board, 1, raw]) {
            Ok(_) => {}
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                return Err(
                    Error::new("ALREADY_EXISTS", "Dashboard already exists").with_status(409)
                )
            }
            Err(e) => return Err(e.into()),
        };
        tx.execute(
            "INSERT INTO revisions VALUES(?,?,?,?,?)",
            params![board, 1, utcnow(), "create", raw],
        )?;
        if self.is_project() {
            let mut n = notes(&doc);
            self.save_notes(&tx, &doc, &mut n, None, document.is_some())?;
        }
        let package = self.stage_dashboard_package(&tx, &doc)?;
        tx.commit()?;
        Self::keep_dashboard_package(package);
        if self.is_project() {
            self.sync_mirrors(board, true, true, true, None, false)?;
            self.get(board, true)
        } else {
            self.compatible(&doc)
        }
    }
    pub fn get(&self, board: &str, hydrate: bool) -> Result<Value> {
        model::check_identifier(board)?;
        if let Some(db) = &self.database {
            return self.decode(&db.call("get", &self.project, &json!({"board":board}))?);
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let (revision, stored) = Self::read_board_document(&tx, board)?
            .ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found").with_status(404))?;
        let directory = self.dashboard_package_at(&tx, board, revision)?;
        let mut doc = Self::package_document(board, revision, stored, directory.as_deref())?;
        if self.is_project() {
            doc["manifest"]["annotations"] = Self::read_notes(&tx, board)?;
        }
        tx.commit()?;
        if hydrate {
            if let Some(directory) = directory {
                let mut store = self.clone();
                store.data = LocalData::dashboard_package(&directory.join("data.duckdb"), &doc)?;
                return store.compatible(&doc);
            }
            self.compatible(&doc)
        } else {
            Ok(doc)
        }
    }
    pub fn list(&self) -> Result<Value> {
        if let Some(db) = &self.database {
            return db.call("list", &self.project, &json!({}));
        }
        let db = self.connect()?;
        let mut statement=db.prepare("SELECT id,revision,json_extract(document,'$.manifest.title') AS title FROM boards ORDER BY id")?;
        let result=statement.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"title":r.get::<_,Option<String>>(2)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
        Ok(json!(result))
    }
    pub(super) fn read_board_revision(db: &Connection, board: &str) -> Result<Option<i64>> {
        Ok(db
            .query_row("SELECT revision FROM boards WHERE id=?", [board], |r| {
                r.get(0)
            })
            .optional()?)
    }
    pub(super) fn read_board_document(
        db: &Connection,
        board: &str,
    ) -> Result<Option<(i64, String)>> {
        Ok(db
            .query_row(
                "SELECT revision,document FROM boards WHERE id=?",
                [board],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    pub(super) fn dashboard_package(
        &self,
        board: &str,
        revision: Option<i64>,
    ) -> Result<Option<PathBuf>> {
        if !self.is_project() || self.database.is_some() {
            return Ok(None);
        }
        let db = self.connect()?;
        match revision.or(Self::read_board_revision(&db, board)?) {
            Some(revision) => self.dashboard_package_at(&db, board, revision),
            None => Ok(None),
        }
    }

    fn dashboard_package_at(
        &self,
        db: &Connection,
        board: &str,
        revision: i64,
    ) -> Result<Option<PathBuf>> {
        if !self.is_project() || self.database.is_some() {
            return Ok(None);
        }
        let directory: Option<String> = db
            .query_row(
                "SELECT directory FROM dashboard_packages WHERE board_id=? AND revision=?",
                params![board, revision],
                |row| row.get(0),
            )
            .optional()?;
        Ok(directory.map(|directory| self.root.join(directory)))
    }

    fn package_document(
        board: &str,
        revision: i64,
        stored: String,
        directory: Option<&Path>,
    ) -> Result<Value> {
        let Some(directory) = directory else {
            return parse(stored);
        };
        let document = super::dashboard_package::load(directory)?.document;
        require(
            document["id"] == board && document["revision"] == revision,
            "Dashboard package identity does not match the project index",
            "INVALID_DOCUMENT",
        )?;
        Ok(document)
    }

    pub(super) fn stage_dashboard_package(
        &self,
        db: &Connection,
        document: &Value,
    ) -> Result<Option<tempfile::TempDir>> {
        let Some(project_root) = self
            .project_root
            .as_deref()
            .filter(|_| self.database.is_none())
        else {
            return Ok(None);
        };
        let board = super::service::string(document, "id")?;
        let revision = revision_from(document)?;
        let previous: Option<String> = db
            .query_row(
                "SELECT directory FROM dashboard_packages WHERE board_id=? AND revision<=?
                 ORDER BY revision DESC LIMIT 1",
                params![board, revision],
                |row| row.get(0),
            )
            .optional()?;
        let previous = previous.map(|directory| self.root.join(directory));
        let prior_bundle = previous
            .as_deref()
            .map(super::dashboard_package::load)
            .transpose()?;
        let mut document = document.clone();
        document["manifest"]
            .as_object_mut()
            .unwrap()
            .remove("annotations");
        let snapshot = previous.as_deref().filter(|_| {
            prior_bundle.as_ref().is_some_and(|bundle| {
                ["datasetRefs", "componentDataRefs"]
                    .iter()
                    .all(|key| bundle.document["snapshot"][key] == document["snapshot"][key])
            })
        });
        let bundle = super::publication::author_bundle(
            project_root,
            &self.project,
            super::publication::ensure_origin(db)?,
            document,
            prior_bundle,
        )?;
        let parent = self.root.join(board).join("packages");
        fs::create_dir_all(&parent)?;
        let directory = tempfile::Builder::new()
            .prefix(&format!("current-r{revision}-"))
            .rand_bytes(16)
            .tempdir_in(&parent)?;
        super::dashboard_package::write_with_snapshot(
            directory.path(),
            &bundle,
            &self.data,
            snapshot,
        )?;
        let relative = directory
            .path()
            .strip_prefix(&self.root)
            .expect("package below dashboard root");
        db.execute(
            "INSERT INTO dashboard_packages VALUES (?,?,?) ON CONFLICT(board_id,revision)
             DO UPDATE SET directory=excluded.directory",
            params![
                board,
                revision,
                relative
                    .to_str()
                    .expect("dashboard package names are UTF-8")
            ],
        )?;
        Ok(Some(directory))
    }

    pub(super) fn keep_dashboard_package(package: Option<tempfile::TempDir>) {
        if let Some(directory) = package {
            let _ = directory.keep();
        }
    }

    fn retire_author_packages(&self, board: &str) {
        if let Err(error) = self.remove_superseded_packages(board) {
            eprintln!(
                "Author package cleanup for {board} failed: {}",
                error.message
            );
        }
    }

    fn remove_superseded_packages(&self, board: &str) -> Result<()> {
        if !self.is_project() || self.database.is_some() {
            return Ok(());
        }
        let parent = Path::new(board).join("packages");
        let directory = self.root.join(&parent);
        if !directory.is_dir() || directory.canonicalize()? != directory {
            return Ok(());
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let kept = {
            let mut statement = tx.prepare(
                "SELECT directory FROM dashboard_packages WHERE board_id=?1 AND revision IN (
                     (SELECT revision FROM boards WHERE id=?1),
                     (SELECT max(revision) FROM revisions WHERE board_id=?1)
                 )",
            )?;
            let rows = statement.query_map([board], |row| row.get::<_, String>(0))?;
            rows.collect::<rusqlite::Result<HashSet<_>>>()?
        };
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some((revision, suffix)) = name
                .strip_prefix("current-r")
                .and_then(|s| s.split_once('-'))
            else {
                continue;
            };
            let managed = revision.parse::<i64>().is_ok()
                && suffix.len() == 16
                && suffix.bytes().all(|b| b.is_ascii_alphanumeric());
            let relative = parent.join(name);
            if managed && entry.file_type()?.is_dir() && !kept.contains(relative.to_str().unwrap())
            {
                fs::remove_dir_all(entry.path())?;
            }
        }
        tx.execute(
            "DELETE FROM dashboard_packages WHERE board_id=?1
               AND directory GLOB ?2
               AND revision <> (SELECT revision FROM boards WHERE id=?1)
               AND revision <> coalesce((SELECT max(revision) FROM revisions WHERE board_id=?1), -1)",
            params![board, format!("{board}/packages/current-r*")],
        )?;
        tx.commit()?;
        Ok(())
    }
    pub fn revision(&self, board: &str) -> Result<i64> {
        model::check_identifier(board)?;
        if self.database.is_some() {
            return revision_from(&self.get(board, false)?);
        }
        let db = self.connect()?;
        Self::read_board_revision(&db, board)?
            .ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found").with_status(404))
    }
    pub fn display_revision(&self, board: &str) -> Result<Option<i64>> {
        model::check_identifier(board)?;
        if let Some(db) = &self.database {
            let r = db.call("display_revision", &self.project, &json!({"board":board}))?;
            require(r.as_i64().is_some(), "暂无已保存版本", "NO_SAVED_VERSION")?;
            return Ok(r.as_i64());
        }
        let db = self.connect()?;
        Ok(db.query_row(
            "SELECT max(revision) FROM revisions WHERE board_id=?",
            [board],
            |r| r.get(0),
        )?)
    }
    pub fn readable(&self, board: &str) -> Result<Value> {
        if let Some(db) = &self.database {
            let doc = db.call("readable", &self.project, &json!({"board":board}))?;
            require(!doc.is_null(), "暂无已保存版本", "NO_SAVED_VERSION")?;
            return self.decode(&doc);
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        let stored: Option<String> = tx
            .query_row(
                "SELECT document FROM revisions WHERE board_id=? ORDER BY revision DESC LIMIT 1",
                [board],
                |r| r.get(0),
            )
            .optional()?;
        let stored = stored.ok_or_else(|| Error::new("NO_SAVED_VERSION", "暂无已保存版本"))?;
        let mut doc = parse(stored)?;
        let revision = revision_from(&doc)?;
        if let Some(directory) = self.dashboard_package_at(&tx, board, revision)? {
            doc = super::dashboard_package::load(&directory)?.document;
        }
        if self.is_project() {
            doc["manifest"]["annotations"] = Self::read_notes(&tx, board)?;
        }
        Ok(doc)
    }
    fn read_notes(db: &Connection, board: &str) -> Result<Value> {
        let stored: Option<String> = db
            .query_row(
                "SELECT payload FROM annotations WHERE board_id=?",
                [board],
                |r| r.get(0),
            )
            .optional()?;
        stored
            .map(parse)
            .transpose()
            .map(|v| v.unwrap_or_else(|| json!([])))
    }
    pub fn note_context(doc: &Value, notes: &mut Value, previous: &Value, preserve_incoming: bool) {
        if let Some(notes) = notes.as_array_mut() {
            for note in notes {
                let old = previous
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|n| n["id"] == note["id"]);
                if let Some(old) = old {
                    note["context"] = old.get("context").cloned().unwrap_or_else(|| json!({}));
                } else if !(preserve_incoming && note["context"].is_object()) {
                    let filters = doc["manifest"]["filters"]
                        .as_array()
                        .cloned()
                        .or_else(|| note["view"]["filters"].as_array().cloned())
                        .unwrap_or_default();
                    note["context"] = json!({"designRevision":doc["revision"],"dataVersions":doc["snapshot"].get("datasetRefs").cloned().unwrap_or_else(||json!({})),"filters":filters});
                }
            }
        }
    }
    fn save_notes(
        &self,
        db: &Connection,
        doc: &Value,
        notes: &mut Value,
        previous: Option<&Value>,
        preserve_incoming: bool,
    ) -> Result<bool> {
        let board = doc["id"].as_str().unwrap_or("");
        let old = if let Some(p) = previous {
            p.clone()
        } else {
            Self::read_notes(db, board)?
        };
        Self::note_context(doc, notes, &old, preserve_incoming);
        if !equivalent_json(notes, &old) {
            db.execute(
                "INSERT OR REPLACE INTO annotations VALUES(?,?)",
                params![board, raw(notes)?],
            )?;
            db.execute(
                "INSERT INTO annotation_events VALUES(?,?,?,?)",
                params![board, utcnow(), revision_from(doc)?, raw(notes)?],
            )?;
            return Ok(true);
        }
        Ok(false)
    }
    fn annotation_state_db(
        &self,
        db: &Connection,
        board: &str,
        include_targets: bool,
    ) -> Result<Value> {
        // Feedback reads only small metadata; chart declarations and business rows
        // stay inside SQLite instead of being decoded on every annotation save.
        let state = db.query_row(
            "SELECT revision, json_extract(document,'$.manifest.title'), json_extract(document,'$.manifest.viewMode'), json_extract(document,'$.manifest.filters'), json_extract(document,'$.snapshot.datasetRefs') FROM boards WHERE id=?",
            [board],
            |r| Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?)),
        ).optional()?.ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found").with_status(404))?;
        let components = if include_targets {
            let mut statement = db.prepare("SELECT c.key,json_extract(c.value,'$.title'),json_extract(c.value,'$.kind') FROM boards,json_each(document,'$.manifest.components') AS c WHERE boards.id=?")?;
            let values = statement.query_map([board], |r| Ok((r.get::<_,String>(0)?,json!({"title":r.get::<_,Option<String>>(1)?.unwrap_or_default(),"kind":r.get::<_,Option<String>>(2)?}))))?
                .collect::<std::result::Result<serde_json::Map<String,Value>,_>>()?;
            Value::Object(values)
        } else {
            Value::Null
        };
        Ok(
            json!({"id":board,"revision":state.0,"title":state.1,"annotations":Self::read_notes(db,board)?,"components":components,"viewMode":state.2,"filters":parse(state.3.unwrap_or_else(||"[]".into()))?,"datasetRefs":parse(state.4.unwrap_or_else(||"{}".into()))?}),
        )
    }
    pub fn annotation_state(&self, board: &str, include_targets: bool) -> Result<Value> {
        model::check_identifier(board)?;
        if let Some(db) = &self.database {
            return db.call(
                "annotation_read",
                &self.project,
                &json!({"board":board,"includeTargets":include_targets}),
            );
        }
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        self.annotation_state_db(&tx, board, include_targets)
    }
    pub fn update_annotations(
        &self,
        board: &str,
        expected: i64,
        previous: &Value,
        notes: &Value,
    ) -> Result<Value> {
        model::check_identifier(board)?;
        let mut notes = notes.clone();
        if let Some(db) = &self.database {
            let state = self.annotation_state(board, true)?;
            Self::check_annotation_state(&state, expected, previous)?;
            model::validate_annotations(&notes, Some(&state["components"]))?;
            let doc = json!({"revision":expected,"snapshot":{"datasetRefs":state["datasetRefs"]},"manifest":{"filters":state["filters"]}});
            Self::note_context(&doc, &mut notes, previous, false);
            if equivalent_json(&notes, previous) {
                return Ok(json!({"dashboardId":board,"revision":expected,"annotations":notes}));
            }
            return db.call(
                "annotation_write",
                &self.project,
                &json!({"board":board,"expected":expected,"previousNotes":previous,"at":utcnow(),"notes":notes}),
            );
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let state = self.annotation_state_db(&tx, board, true)?;
        Self::check_annotation_state(&state, expected, previous)?;
        model::validate_annotations(&notes, Some(&state["components"]))?;
        let doc = json!({"id":board,"revision":expected,"manifest":{"filters":state["filters"]},"snapshot":{"datasetRefs":state["datasetRefs"]}});
        self.save_notes(&tx, &doc, &mut notes, Some(previous), false)?;
        tx.commit()?;
        self.sync_mirrors(board, false, true, false, Some(&[]), false)?;
        Ok(json!({"dashboardId":board,"revision":expected,"annotations":notes}))
    }
    fn check_annotation_state(state: &Value, expected: i64, previous: &Value) -> Result<()> {
        if state["revision"] != expected {
            return Err(Error::new(
                "REVISION_CONFLICT",
                "页面已更新，请重新打开批注。当前输入已保留。",
            )
            .with_status(409));
        }
        if !equivalent_json(&state["annotations"], previous) {
            return Err(Error::new(
                "ANNOTATION_CONFLICT",
                "批注已被其他页面更新，请重新打开批注。当前输入已保留。",
            )
            .with_status(409));
        }
        Ok(())
    }
    pub fn append_annotation(
        &self,
        board: &str,
        note: &Value,
        context_document: Option<&Value>,
    ) -> Result<Value> {
        model::check_identifier(board)?;
        model::validate_annotations(&json!([note]), None)?;
        if let Some(context) = context_document {
            require(
                context["id"] == board,
                "Annotation context belongs to another dashboard",
                "INVALID_ARGUMENT",
            )?;
            model::validate_annotations(&json!([note]), context["manifest"].get("components"))?;
        }
        if let Some(db) = &self.database {
            if context_document.is_none() {
                let mut result = db.call(
                    "annotation_append",
                    &self.project,
                    &json!({"board":board,"note":note,"at":utcnow()}),
                )?;
                let limit = result
                    .as_object_mut()
                    .and_then(|m| m.remove("limitReached"))
                    .unwrap_or(Value::Null);
                require(
                    !result["annotation"].is_null(),
                    if limit == true {
                        "At most 100 annotations per document"
                    } else {
                        "Unknown annotation component"
                    },
                    "INVALID_DOCUMENT",
                )?;
                return Ok(result);
            }
            for attempt in 0..5 {
                let mut doc = db.call("get", &self.project, &json!({"board":board}))?;
                let previous = notes(&doc);
                if let Some(existing) = arr(&previous).into_iter().find(|n| n["id"] == note["id"]) {
                    return Ok(
                        json!({"dashboardId":board,"revision":doc["revision"],"annotation":existing}),
                    );
                }
                let mut additions = json!([note]);
                Self::note_context(
                    context_document.unwrap_or(&doc),
                    &mut additions,
                    &json!([]),
                    false,
                );
                let new_note = additions[0].clone();
                let mut all = arr(&previous);
                all.push(new_note.clone());
                let all = json!(all);
                model::validate_annotations(
                    &all,
                    if context_document.is_some() {
                        None
                    } else {
                        doc["manifest"].get("components")
                    },
                )?;
                doc["manifest"]["annotations"] = all;
                match db.call("commit",&self.project,&json!({"board":board,"expected":doc["revision"],"previousNotes":previous,"document":doc,"at":utcnow()})){Ok(_)=>return Ok(json!({"dashboardId":board,"revision":doc["revision"],"annotation":new_note,"independentSave":true})),Err(e)if ["REVISION_CONFLICT","ANNOTATION_CONFLICT"].contains(&e.code.as_str())=>{if attempt==4{return Err(Error::new("ANNOTATION_SAVE_RETRY","批注暂未保存，请重试。").with_status(503));}},Err(e)=>return Err(e)}
            }
            return Err(
                Error::new("ANNOTATION_SAVE_RETRY", "批注暂未保存，请重试。").with_status(503),
            );
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let state = self.annotation_state_db(
            &tx,
            board,
            !note["componentId"].is_null() && note.get("anchor").is_none(),
        )?;
        let previous = &state["annotations"];
        let existing = arr(previous).into_iter().find(|n| n["id"] == note["id"]);
        let mut saved = note.clone();
        if existing.is_none() {
            let mut all = arr(previous);
            all.push(saved.clone());
            let mut all = json!(all);
            model::validate_annotations(
                &all,
                if state["components"].is_null() {
                    None
                } else {
                    Some(&state["components"])
                },
            )?;
            let fallback = json!({"id":board,"revision":state["revision"],"manifest":{"filters":state["filters"]},"snapshot":{"datasetRefs":state["datasetRefs"]}});
            self.save_notes(
                &tx,
                context_document.unwrap_or(&fallback),
                &mut all,
                Some(previous),
                false,
            )?;
            saved = all.as_array().unwrap().last().unwrap().clone();
        }
        tx.commit()?;
        self.sync_mirrors(board, false, true, false, Some(&[]), false)?;
        Ok(
            json!({"dashboardId":board,"revision":state["revision"],"annotation":existing.unwrap_or(saved)}),
        )
    }
    pub fn mutate(
        &self,
        board: &str,
        expected: i64,
        operations: Option<&[Value]>,
        restore_revision: Option<i64>,
        use_current_data: bool,
        expected_annotations: Option<&Value>,
    ) -> Result<Value> {
        model::check_identifier(board)?;
        require(
            expected > 0,
            "expectedRevision is required",
            "INVALID_DOCUMENT",
        )?;
        if self.database.is_some() {
            return self.cloud_mutate(
                board,
                expected,
                operations,
                restore_revision,
                use_current_data,
                expected_annotations,
            );
        }
        if self.needs_authoring_data() {
            return self.with_authoring_data()?.mutate(
                board,
                expected,
                operations,
                restore_revision,
                use_current_data,
                expected_annotations,
            );
        }
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let row = Self::read_board_document(&tx, board)?;
        let (revision, raw_current) =
            row.ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found").with_status(404))?;
        require(revision==expected,format!("Expected revision {expected}; current revision is {revision}. Reload before editing."),"REVISION_CONFLICT")?;
        let directory = self.dashboard_package_at(&tx, board, revision)?;
        let mut current =
            Self::package_document(board, revision, raw_current, directory.as_deref())?;
        if self.is_project() {
            current["manifest"]["annotations"] = Self::read_notes(&tx, board)?;
        }
        let previous = notes(&current);
        if let Some(expected_notes) = expected_annotations {
            require(
                restore_revision.is_none()
                    && operations.is_some_and(|o| {
                        !o.is_empty() && o.iter().all(|o| o["op"] == "set_annotations")
                    }),
                "Independent annotation saves may only replace annotations",
                "INVALID_DOCUMENT",
            )?;
            require(
                equivalent_json(&previous, expected_notes),
                "批注已被其他页面更新，请重试以保留最新批注。",
                "ANNOTATION_CONFLICT",
            )?;
        }
        let mut source_package = directory.clone();
        let mut doc = if let Some(old) = restore_revision {
            let mut stored: Option<String> = tx
                .query_row(
                    "SELECT document FROM revisions WHERE board_id=? AND revision=?",
                    params![board, old],
                    |r| r.get(0),
                )
                .optional()?;
            if stored.is_none() && self.is_project() {
                let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='releases')",[],|r|r.get(0))?;
                if exists {
                    stored=tx.query_row("SELECT document FROM releases WHERE board_id=? AND revision=? ORDER BY id DESC LIMIT 1",params![board,old],|r|r.get(0)).optional()?;
                }
            }
            let mut restored = parse(
                stored.ok_or_else(|| Error::new("INVALID_DOCUMENT", "Checkpoint not found"))?,
            )?;
            if self.is_project() {
                restored["manifest"]["annotations"] = previous.clone();
                if use_current_data {
                    restored["snapshot"] = current["snapshot"].clone();
                } else {
                    source_package = self.dashboard_package_at(&tx, board, old)?;
                }
            }
            restored
        } else {
            let ops = operations
                .ok_or_else(|| Error::new("INVALID_DOCUMENT", "operations must be an array"))?;
            let mut changed = model::apply_operations(&current, ops)?;
            if self.is_project() && !ops.iter().any(|o| o["op"] == "set_annotations") {
                changed["manifest"]["annotations"] = previous.clone();
            }
            changed
        };
        if self.is_project() {
            if source_package == directory {
                self.mount_authoring_package(directory.as_deref(), &current)?;
            } else if let Some(source_package) = source_package.as_deref() {
                let bundle = super::dashboard_package::load(source_package)?;
                self.mount_authoring_package(Some(source_package), &bundle.document)?;
            }
            doc["revision"] = json!(expected);
            doc = self.compact(&doc)?;
            if equivalent_json(&doc, &current) {
                tx.commit()?;
                return self.compatible(&current);
            }
            if expected_annotations.is_none() {
                doc["revision"] = json!(expected + 1);
            }
            let mut new_notes = notes(&doc);
            let changed = self.save_notes(&tx, &doc, &mut new_notes, Some(&previous), false)?;
            doc["manifest"]["annotations"] = new_notes;
            let mut stored = doc.clone();
            stored["manifest"]
                .as_object_mut()
                .unwrap()
                .remove("annotations");
            let package = if expected_annotations.is_none() {
                tx.execute(
                    "UPDATE boards SET revision=?,document=? WHERE id=?",
                    params![expected + 1, raw(&stored)?, board],
                )?;
                self.stage_dashboard_package(&tx, &stored)?
            } else {
                None
            };
            tx.commit()?;
            let saved_package = package.is_some();
            Self::keep_dashboard_package(package);
            if saved_package {
                self.retire_author_packages(board);
            }
            self.sync_mirrors(
                board,
                expected_annotations.is_none(),
                changed,
                false,
                Some(&[]),
                false,
            )?;
            Ok(doc)
        } else {
            doc["revision"] = json!(expected + 1);
            doc = self.compact(&doc)?;
            let raw = raw(&doc)?;
            tx.execute(
                "UPDATE boards SET revision=?,document=? WHERE id=?",
                params![expected + 1, raw, board],
            )?;
            let action = restore_revision
                .map(|r| format!("restore:{r}"))
                .unwrap_or_else(|| {
                    operations
                        .unwrap_or(&[])
                        .iter()
                        .filter_map(|o| o["op"].as_str())
                        .collect::<Vec<_>>()
                        .join(",")
                });
            tx.execute(
                "INSERT INTO revisions VALUES(?,?,?,?,?)",
                params![board, expected + 1, utcnow(), action, raw],
            )?;
            tx.execute(
                "DELETE FROM revisions WHERE board_id=? AND revision<=?",
                params![board, expected + 1 - 100],
            )?;
            tx.commit()?;
            self.compatible(&doc)
        }
    }
    fn cloud_mutate(
        &self,
        board: &str,
        expected: i64,
        operations: Option<&[Value]>,
        restore_revision: Option<i64>,
        use_current_data: bool,
        expected_annotations: Option<&Value>,
    ) -> Result<Value> {
        let db = self.database.as_ref().unwrap();
        let current = self.get(board, false)?;
        require(
            current["revision"] == expected,
            "Reload before editing",
            "REVISION_CONFLICT",
        )?;
        let previous = notes(&current);
        if let Some(expected_notes) = expected_annotations {
            require(
                restore_revision.is_none()
                    && operations.is_some_and(|o| {
                        !o.is_empty() && o.iter().all(|o| o["op"] == "set_annotations")
                    }),
                "Independent annotation saves may only replace annotations",
                "INVALID_DOCUMENT",
            )?;
            require(
                equivalent_json(&previous, expected_notes),
                "Reload annotations",
                "ANNOTATION_CONFLICT",
            )?;
        }
        let mut doc = if let Some(revision) = restore_revision {
            let mut restored = super::versions::Versions::new(self)?.read(board, revision)?;
            restored["manifest"]["annotations"] = previous.clone();
            if use_current_data {
                restored["snapshot"] = current["snapshot"].clone();
            }
            restored
        } else {
            let ops = operations
                .ok_or_else(|| Error::new("INVALID_DOCUMENT", "operations must be an array"))?;
            let mut doc = model::apply_operations(&current, ops)?;
            if !ops.iter().any(|o| o["op"] == "set_annotations") {
                doc["manifest"]["annotations"] = previous.clone();
            }
            doc
        };
        doc["revision"] = json!(expected);
        doc = self.compact(&doc)?;
        let mut comparable = current.clone();
        comparable.as_object_mut().unwrap().remove("computed");
        if equivalent_json(&doc, &comparable) {
            return Ok(current);
        }
        if expected_annotations.is_none() {
            doc["revision"] = json!(expected + 1);
        }
        let mut new_notes = notes(&doc);
        Self::note_context(&doc, &mut new_notes, &previous, false);
        doc["manifest"]["annotations"] = new_notes;
        self.decode(&db.call("commit",&self.project,&json!({"board":board,"expected":expected,"document":self.encode(&doc,Some(&current))?,"previousNotes":previous,"at":utcnow(),"restore":restore_revision.is_some(),"revision":restore_revision}))?)
    }
    pub fn begin(&self, board: &str, expected: i64) -> Result<Value> {
        if let Some(db) = &self.database {
            return db.call("begin",&self.project,&json!({"board":board,"expected":expected,"batch":uuid::Uuid::new_v4().simple().to_string()}));
        }
        require(
            self.revision(board)? == expected,
            "Reload before editing",
            "REVISION_CONFLICT",
        )?;
        let db = self.connect()?;
        db.execute(
            "INSERT OR IGNORE INTO batches VALUES(?,?,?)",
            params![board, uuid::Uuid::new_v4().simple().to_string(), expected],
        )?;
        Ok(db.query_row("SELECT * FROM batches WHERE board_id=?",[board],|r|Ok(json!({"board_id":r.get::<_,String>(0)?,"batch_id":r.get::<_,String>(1)?,"base_revision":r.get::<_,i64>(2)?})))?)
    }
    pub fn checkpoint(
        &self,
        board: &str,
        expected: i64,
        name: &str,
        published: bool,
        batch_id: Option<&str>,
    ) -> Result<Value> {
        if let Some(db) = &self.database {
            db.call("checkpoint",&self.project,&json!({"board":board,"expected":expected,"name":name,"protected":published,"batch":batch_id,"at":utcnow(),"keep":self.config["history"]["keepCheckpoints"]}))?;
        } else {
            let mut db = self.connect()?;
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let row = Self::read_board_document(&tx, board)?;
            let (revision, document) =
                row.ok_or_else(|| Error::new("REVISION_CONFLICT", "Reload before checkpoint"))?;
            require(
                revision == expected,
                "Reload before checkpoint",
                "REVISION_CONFLICT",
            )?;
            if let Some(batch) = batch_id {
                let existing: Option<String> = tx
                    .query_row(
                        "SELECT batch_id FROM batches WHERE board_id=?",
                        [board],
                        |r| r.get(0),
                    )
                    .optional()?;
                require(
                    existing.as_deref() == Some(batch),
                    "Unknown edit batch",
                    "INVALID_DOCUMENT",
                )?;
            }
            tx.execute(
                "INSERT OR IGNORE INTO revisions VALUES(?,?,?,?,?)",
                params![board, expected, utcnow(), "checkpoint", document],
            )?;
            if !name.is_empty() || published {
                tx.execute(
                    "INSERT OR REPLACE INTO checkpoint_meta VALUES(?,?,?,?)",
                    params![board, expected, name, i64::from(published)],
                )?;
            }
            tx.execute("DELETE FROM batches WHERE board_id=?", [board])?;
            tx.commit()?;
            self.retire_author_packages(board);
            self.sync_mirrors(board, false, false, true, Some(&[expected]), false)?;
        }
        Ok(json!({"dashboardId":board,"revision":expected,"name":name,"published":published}))
    }
    pub fn history(&self, board: &str, offset: usize, limit: usize) -> Result<Value> {
        require(
            limit > 0 && limit <= 10000,
            "Invalid history pagination",
            "INVALID_DOCUMENT",
        )?;
        if let Some(db) = &self.database {
            return db.call(
                "history",
                &self.project,
                &json!({"board":board,"offset":offset,"limit":limit}),
            );
        }
        if !self.is_project() {
            self.get(board, false)?;
        }
        let db = self.connect()?;
        let sql = if self.is_project() {
            "SELECT r.revision,r.created_at,r.action,m.name,coalesce(m.published,0) FROM revisions r LEFT JOIN checkpoint_meta m ON r.board_id=m.board_id AND r.revision=m.revision WHERE r.board_id=? ORDER BY r.revision DESC LIMIT ? OFFSET ?"
        } else {
            "SELECT revision,created_at,action,NULL,0 FROM revisions WHERE board_id=? ORDER BY revision DESC LIMIT ? OFFSET ?"
        };
        let mut stmt = db.prepare(sql)?;
        let result=stmt.query_map(params![board,if self.is_project(){limit as i64}else{100_i64},i64::try_from(offset).map_err(|_|Error::new("INVALID_ARGUMENT","History offset is too large"))?],|r|{let mut value=json!({"revision":r.get::<_,i64>(0)?,"created_at":r.get::<_,String>(1)?,"action":r.get::<_,String>(2)?});if self.is_project(){value["name"]=json!(r.get::<_,Option<String>>(3)?);value["published"]=json!(r.get::<_,i64>(4)?);}Ok(value)})?.collect::<std::result::Result<Vec<_>,_>>()?;
        Ok(json!(result))
    }
    pub fn label_checkpoint(
        &self,
        board: &str,
        expected: i64,
        revision: i64,
        name: &str,
        published: bool,
    ) -> Result<Value> {
        require(
            !name.trim().is_empty() || published,
            "A name or published marker is required",
            "INVALID_DOCUMENT",
        )?;
        if let Some(db) = &self.database {
            db.call("label",&self.project,&json!({"board":board,"expected":expected,"revision":revision,"name":name,"protected":published}))?;
        } else {
            let mut db = self.connect()?;
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let current = Self::read_board_revision(&tx, board)?;
            require(
                current == Some(expected),
                "Reload before labeling",
                "REVISION_CONFLICT",
            )?;
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM revisions WHERE board_id=? AND revision=?)",
                params![board, revision],
                |r| r.get(0),
            )?;
            require(exists, "Checkpoint not found", "INVALID_DOCUMENT")?;
            tx.execute(
                "INSERT OR REPLACE INTO checkpoint_meta VALUES(?,?,?,?)",
                params![board, revision, name, i64::from(published)],
            )?;
            tx.commit()?;
            self.sync_mirrors(board, false, false, true, Some(&[]), false)?;
        }
        Ok(json!({"revision":revision,"name":name,"published":published}))
    }
    pub fn diff(&self, board: &str, first: i64, second: i64) -> Result<Value> {
        let mut docs = vec![];
        if let Some(db) = &self.database {
            for revision in [first, second] {
                let current = self.get(board, false)?;
                docs.push(if current["revision"] == revision {
                    current
                } else {
                    self.decode(&db.call(
                        "revision_get",
                        &self.project,
                        &json!({"board":board,"revision":revision}),
                    )?)?
                });
            }
        } else {
            let db = self.connect()?;
            for revision in [first, second] {
                let mut stored: Option<String> = db
                    .query_row(
                        "SELECT document FROM revisions WHERE board_id=? AND revision=?",
                        params![board, revision],
                        |r| r.get(0),
                    )
                    .optional()?;
                if stored.is_none() {
                    stored = db
                        .query_row(
                            "SELECT document FROM boards WHERE id=? AND revision=?",
                            params![board, revision],
                            |r| r.get(0),
                        )
                        .optional()?;
                }
                docs.push(parse(stored.ok_or_else(|| {
                    Error::new("INVALID_DOCUMENT", "Checkpoint not found")
                })?)?);
            }
        }
        let a = sorted_pretty(&docs[0])?;
        let b = sorted_pretty(&docs[1])?;
        let diff = similar::TextDiff::from_lines(&a, &b)
            .unified_diff()
            .header(&first.to_string(), &second.to_string())
            .to_string();
        Ok(
            json!({"diff":diff.trim_end_matches('\n'),"semanticChanges":semantic_diff(&docs[0],&docs[1])}),
        )
    }
    pub fn sync_mirrors(
        &self,
        board: &str,
        draft: bool,
        annotations: bool,
        history: bool,
        checkpoints: Option<&[i64]>,
        rewrite: bool,
    ) -> Result<()> {
        if !self.is_project() || self.database.is_some() {
            return Ok(());
        }
        let folder = self.root.join(board);
        fs::create_dir_all(&folder)?;
        let lock = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(folder.join(".mirror.lock"))?;
        lock.lock()?;
        let mut db = self.connect()?;
        let tx = db.transaction()?;
        if draft {
            let stored: String =
                tx.query_row("SELECT document FROM boards WHERE id=?", [board], |r| {
                    r.get(0)
                })?;
            write_json(&folder.join("draft.json"), &parse(stored)?)?;
        }
        if annotations {
            write_json(
                &folder.join("annotations.json"),
                &Self::read_notes(&tx, board)?,
            )?;
            let mut stmt=tx.prepare("SELECT board_id,at,revision,payload FROM annotation_events WHERE board_id=? ORDER BY rowid")?;
            let events=stmt.query_map([board],|r|Ok(json!({"board_id":r.get::<_,String>(0)?,"at":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?,"payload":r.get::<_,String>(3)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
            write_json(&folder.join("annotation-history.json"), &json!(events))?;
        }
        if history {
            let mut stmt=tx.prepare("SELECT r.revision,r.created_at,r.action,m.name,m.published FROM revisions r LEFT JOIN checkpoint_meta m ON r.board_id=m.board_id AND r.revision=m.revision WHERE r.board_id=? ORDER BY r.revision DESC")?;
            let h=stmt.query_map([board],|r|Ok(json!({"revision":r.get::<_,i64>(0)?,"created_at":r.get::<_,String>(1)?,"action":r.get::<_,String>(2)?,"name":r.get::<_,Option<String>>(3)?,"published":r.get::<_,Option<i64>>(4)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
            write_json(&folder.join("history.json"), &json!(h))?;
        }
        let directory = folder.join("checkpoints");
        let revisions = if let Some(revisions) = checkpoints {
            revisions.to_vec()
        } else {
            let mut stmt = tx.prepare("SELECT revision FROM revisions WHERE board_id=?")?;
            let list = stmt
                .query_map([board], |r| r.get(0))?
                .collect::<std::result::Result<Vec<i64>, _>>()?;
            if directory.exists() {
                for entry in fs::read_dir(&directory)? {
                    let path = entry?.path();
                    if path.extension().and_then(|s| s.to_str()) == Some("json") {
                        let old = path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .and_then(|s| s.parse::<i64>().ok());
                        if rewrite || old.is_none_or(|n| !list.contains(&n)) {
                            fs::remove_file(path)?;
                        }
                    }
                }
            }
            list
        };
        for revision in revisions {
            let path = directory.join(format!("{revision}.json"));
            let stored: Option<String> = tx
                .query_row(
                    "SELECT document FROM revisions WHERE board_id=? AND revision=?",
                    params![board, revision],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(stored) = stored {
                if !path.exists() {
                    write_json(&path, &parse(stored)?)?;
                }
            } else if path.exists() {
                fs::remove_file(path)?;
            }
        }
        tx.commit()?;
        lock.unlock()?;
        Ok(())
    }
    pub fn migrate(&self, board: &str, expected: i64) -> Result<Value> {
        require(
            self.database.is_none(),
            "Cloud projects already use durable data versions",
            "ALREADY_MIGRATED",
        )?;
        model::check_identifier(board)?;
        if self.needs_authoring_data() {
            return self.with_authoring_data()?.migrate(board, expected);
        }
        let backup_id = format!("{board}-{}", uuid::Uuid::new_v4().simple());
        let folder = self.root.join("backups");
        fs::create_dir_all(&folder)?;
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let row = Self::read_board_document(&tx, board)?;
        let (revision, document) =
            row.ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found"))?;
        require(
            revision == expected,
            "Reload before migrating",
            "REVISION_CONFLICT",
        )?;
        let mut stmt = tx.prepare(
            "SELECT board_id,revision,created_at,action,document FROM revisions WHERE board_id=?",
        )?;
        let revisions=stmt.query_map([board],|r|Ok(json!({"board_id":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"created_at":r.get::<_,String>(2)?,"action":r.get::<_,String>(3)?,"document":r.get::<_,String>(4)?})))?.collect::<std::result::Result<Vec<_>,_>>()?;
        drop(stmt);
        write_json(
            &folder.join(format!("{backup_id}.json")),
            &json!({"board":{"id":board,"revision":revision,"document":document},"revisions":revisions}),
        )?;
        let directory = self.dashboard_package_at(&tx, board, revision)?;
        let current = parse(document)?;
        self.mount_authoring_package(directory.as_deref(), &current)?;
        let mut current = self.compact(&current)?;
        current["snapshot"]["localMode"] = json!(true);
        tx.execute(
            "UPDATE boards SET document=? WHERE id=?",
            params![raw(&current)?, board],
        )?;
        for old in &revisions {
            let revision = old["revision"].as_i64().expect("stored revision");
            if self.dashboard_package_at(&tx, board, revision)?.is_some() {
                continue;
            }
            let old_doc = parse(old["document"].as_str().unwrap_or("").to_owned())?;
            let doc = self.compact(&old_doc)?;
            tx.execute(
                "UPDATE revisions SET document=? WHERE board_id=? AND revision=?",
                params![raw(&doc)?, board, revision],
            )?;
        }
        let package = self.stage_dashboard_package(&tx, &current)?;
        tx.commit()?;
        Self::keep_dashboard_package(package);
        self.retire_author_packages(board);
        self.sync_mirrors(board, true, true, true, None, true)?;
        Ok(json!({"backupId":backup_id,"revision":expected,"revisionsMigrated":revisions.len()}))
    }
    pub fn rollback_migration(&self, board: &str, expected: i64, backup_id: &str) -> Result<Value> {
        require(
            self.database.is_none(),
            "Local SQLite migration backups are not cloud revisions",
            "UNSUPPORTED_OPERATION",
        )?;
        if self.needs_authoring_data() {
            return self
                .with_authoring_data()?
                .rollback_migration(board, expected, backup_id);
        }
        require(
            backup_id.starts_with(&format!("{board}-"))
                && backup_id
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '-' || c == '_'),
            "Invalid migration backup id",
            "INVALID_DOCUMENT",
        )?;
        let path = self.root.join("backups").join(format!("{backup_id}.json"));
        require(
            path.is_file(),
            "Migration backup not found",
            "INVALID_DOCUMENT",
        )?;
        let backup: Value = serde_json::from_slice(&fs::read(path)?)?;
        let old = &backup["board"];
        require(
            old["id"] == board,
            "Migration backup belongs to another dashboard",
            "INVALID_DOCUMENT",
        )?;
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let current = Self::read_board_revision(&tx, board)?;
        require(
            current == Some(expected),
            "Reload before rollback",
            "REVISION_CONFLICT",
        )?;
        let mut doc = parse(old["document"].as_str().unwrap_or("").to_owned())?;
        let directory = self.dashboard_package_at(&tx, board, revision_from(&doc)?)?;
        self.mount_authoring_package(directory.as_deref(), &doc)?;
        doc["revision"] = json!(expected + 1);
        model::validate(&doc)?;
        if self.author_input.is_some() {
            doc = self.compact(&doc)?;
        }
        let raw = raw(&doc)?;
        tx.execute(
            "UPDATE boards SET revision=?,document=? WHERE id=?",
            params![expected + 1, raw, board],
        )?;
        tx.execute(
            "INSERT INTO revisions VALUES(?,?,?,?,?)",
            params![board, expected + 1, utcnow(), "migration-rollback", raw],
        )?;
        let package = self.stage_dashboard_package(&tx, &doc)?;
        tx.commit()?;
        Self::keep_dashboard_package(package);
        self.retire_author_packages(board);
        Ok(doc)
    }
}
fn sorted_pretty(value: &Value) -> Result<String> {
    fn sorted(v: &Value) -> Value {
        match v {
            Value::Object(m) => {
                let mut keys: Vec<_> = m.keys().collect();
                keys.sort();
                Value::Object(
                    keys.into_iter()
                        .map(|k| (k.clone(), sorted(&m[k])))
                        .collect(),
                )
            }
            Value::Array(a) => json!(a.iter().map(sorted).collect::<Vec<_>>()),
            _ => v.clone(),
        }
    }
    Ok(serde_json::to_string_pretty(&sorted(value))?)
}
pub fn semantic_diff(before: &Value, after: &Value) -> Value {
    fn compare(path: Vec<String>, old: &Value, new: &Value, out: &mut Vec<Value>) {
        if equivalent_json(old, new) {
            return;
        }
        if let (Some(a), Some(b)) = (old.as_object(), new.as_object()) {
            let mut keys: Vec<_> = a.keys().chain(b.keys()).collect();
            keys.sort();
            keys.dedup();
            for key in keys {
                let mut p = path.clone();
                p.push(key.clone());
                compare(p, &old[key], &new[key], out);
            }
        } else {
            out.push(json!({"path":path,"change":if new.is_null(){"removed"}else if old.is_null(){"added"}else{"changed"}}));
        }
    }
    let a = &before["manifest"];
    let b = &after["manifest"];
    let mut changes = vec![];
    compare(
        vec!["metrics".into()],
        &a["metrics"],
        &b["metrics"],
        &mut changes,
    );
    compare(
        vec!["filters".into()],
        &a["filters"],
        &b["filters"],
        &mut changes,
    );
    let mut keys: Vec<_> = a["components"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(k, _)| k.clone())
        .chain(
            b["components"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(k, _)| k.clone()),
        )
        .collect();
    keys.sort();
    keys.dedup();
    for cid in keys {
        let old = &a["components"][&cid];
        let new = &b["components"][&cid];
        if old.is_null() || new.is_null() {
            compare(
                vec!["components".into(), cid],
                &if old.is_null() {
                    Value::Null
                } else {
                    json!(true)
                },
                &if new.is_null() {
                    Value::Null
                } else {
                    json!(true)
                },
                &mut changes,
            );
            continue;
        }
        for field in ["binding", "datasetId", "measures", "analysis"] {
            compare(
                vec!["components".into(), cid.clone(), field.into()],
                &old[field],
                &new[field],
                &mut changes,
            );
        }
        for field in ["explanation", "presentation", "encoding"] {
            compare(
                vec![
                    "components".into(),
                    cid.clone(),
                    "config".into(),
                    field.into(),
                ],
                &old["config"][field],
                &new["config"][field],
                &mut changes,
            );
        }
    }
    let count = changes.len();
    changes.truncate(200);
    json!({"count":count,"changes":changes,"truncated":count>200})
}

pub fn migrate_project(
    source: &Path,
    project: &Path,
    runtime: &Path,
    boards: &[String],
    apply: bool,
) -> Result<Value> {
    let source = Store::new(source, None)?;
    let mut inventory = vec![];
    let mut versions = serde_json::Map::new();
    for board in boards {
        let doc = source.get(board, false)?;
        let db = source.connect()?;
        let mut stmt =
            db.prepare("SELECT document FROM revisions WHERE board_id=? ORDER BY revision")?;
        let history = stmt
            .query_map([board], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut documents = vec![doc.clone()];
        for raw in &history {
            documents.push(serde_json::from_str(raw)?);
        }
        for d in documents {
            for group in ["datasetRefs", "componentDataRefs"] {
                if let Some(refs) = d["snapshot"][group].as_object() {
                    for r in refs.values() {
                        let key = r["version"].as_str().ok_or_else(|| {
                            Error::new("INVALID_DOCUMENT", "Invalid data version")
                        })?;
                        versions.insert(key.into(), r.clone());
                    }
                }
            }
        }
        inventory.push(json!({"board":board,"revision":doc["revision"],"components":doc["manifest"]["components"].as_object().map_or(0,|m|m.len()),"annotations":arr(&notes(&doc)).len(),"checkpoints":history.len()}));
    }
    let mut summary = json!({"boards":inventory,"dataVersions":versions.len(),"rows":versions.values().map(|r|r["rowCount"].as_u64().unwrap_or(0)).sum::<u64>(),"applied":false});
    if !apply {
        return Ok(summary);
    }
    let target = Store::new(runtime, Some(project))?;
    require(
        !target.list()?.as_array().into_iter().flatten().any(|r| {
            r["id"]
                .as_str()
                .is_some_and(|id| boards.iter().any(|b| b == id))
        }),
        "Destination already contains a selected dashboard",
        "INVALID_DOCUMENT",
    )?;
    let legacy = versions
        .values()
        .any(|reference| !reference["table"].is_string())
        .then(|| LocalData::new(source.data.root.as_deref()))
        .transpose()?;
    for reference in versions.values_mut() {
        let source_data = if reference["table"].is_string() {
            &source.data
        } else {
            legacy.as_ref().unwrap()
        }
        .clone();
        let source_ref = reference.clone();
        let (tx, rx) = std::sync::mpsc::sync_channel::<Result<Value>>(128);
        let producer = std::thread::spawn(move || {
            let result = source_data.for_each_row(&source_ref, &[], None, &[], "", |row| {
                tx.send(Ok(row))
                    .map_err(|_| Error::new("TRANSFER_CANCELLED", "Dataset receiver closed"))
            });
            if let Err(error) = result {
                let _ = tx.send(Err(error));
            }
        });
        let copied = target.data.import_verified(rx, reference);
        producer
            .join()
            .map_err(|_| Error::new("MIGRATION_FAILED", "Source reader stopped"))?;
        *reference = copied?;
    }
    let apply_references = |doc: &mut Value| -> Result<()> {
        for group in ["datasetRefs", "componentDataRefs"] {
            for (_, reference) in doc["snapshot"]
                .get_mut(group)
                .and_then(Value::as_object_mut)
                .into_iter()
                .flatten()
            {
                *reference = versions
                    .get(reference["version"].as_str().unwrap_or_default())
                    .ok_or_else(|| {
                        Error::new(
                            "INVALID_DOCUMENT",
                            "Data reference changed during migration",
                        )
                    })?
                    .clone();
            }
        }
        Ok(())
    };
    for board in boards {
        let mut doc = source.get(board, false)?;
        apply_references(&mut doc)?;
        let old = source.connect()?;
        let mut db = target.connect()?;
        let transaction = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let mut stmt=old.prepare("SELECT revision,created_at,action,document FROM revisions WHERE board_id=? ORDER BY revision")?;
        let history = stmt
            .query_map([board], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        for (revision, at, action, raw_doc) in history {
            let mut historic: Value = serde_json::from_str(&raw_doc)?;
            apply_references(&mut historic)?;
            let notes = historic["manifest"]
                .as_object_mut()
                .unwrap()
                .remove("annotations")
                .unwrap_or_else(|| json!([]));
            transaction.execute(
                "INSERT INTO annotation_events VALUES(?,?,?,?)",
                params![board, at, revision, raw(&notes)?],
            )?;
            transaction.execute(
                "INSERT INTO revisions VALUES(?,?,?,?,?)",
                params![board, revision, at, action, raw(&historic)?],
            )?;
        }
        let mut current_notes = doc["manifest"]
            .as_object_mut()
            .unwrap()
            .remove("annotations")
            .unwrap_or_else(|| json!([]));
        target.save_notes(&transaction, &doc, &mut current_notes, None, true)?;
        transaction.execute(
            "INSERT INTO boards VALUES(?,?,?)",
            params![board, revision_from(&doc)?, raw(&doc)?],
        )?;
        transaction.commit()?;
        target.sync_mirrors(board, true, true, true, None, false)?;
        let restored = target.get(board, false)?;
        let expected = source.get(board, false)?;
        require(
            restored["manifest"]["components"] == expected["manifest"]["components"],
            "Component migration mismatch",
            "INVALID_DOCUMENT",
        )?;
        require(
            restored["snapshot"] == doc["snapshot"],
            "Data reference migration mismatch",
            "INVALID_DOCUMENT",
        )?;
        let note_ids = |d: &Value| {
            arr(&notes(d))
                .into_iter()
                .map(|n| n["id"].clone())
                .collect::<Vec<_>>()
        };
        require(
            note_ids(&restored) == note_ids(&expected),
            "Annotation migration mismatch",
            "INVALID_DOCUMENT",
        )?;
    }
    summary["applied"] = json!(true);
    write_json(&target.root.join("migration-report.json"), &summary)?;
    Ok(summary)
}
