//! Standard author project store backed by `charts-project.json`, `pages/<pageId>/page.json`,
//! page-level `annotations.sqlite3`, and lazy Dashboard-scoped DuckDB (`data/data.duckdb`).
//! Runtime state (saved queries, exports, caches) is isolated inside `runtime_root`.
use super::{
    cloud::{self, CloudDatabase},
    data::LocalData,
    error::{require, Error, Result},
    model, page_annotations,
    project_store::{
        self, ProjectCollectorConfig, ProjectFormat, ProjectManifest, ProjectPublicationConfig,
    },
    serialization::{equivalent_json, json_bytes, utcnow},
    structure,
};
use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

pub fn defaults() -> Value {
    json!({"loading": project_store::default_loading()})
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
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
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

fn ensure_dir(path: &Path) -> Result<PathBuf> {
    fs::create_dir_all(path)?;
    Ok(path.canonicalize()?)
}

pub(crate) fn init_sqlite_saved_queries(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS saved_queries(board TEXT NOT NULL, scope TEXT NOT NULL, name TEXT NOT NULL, conditions TEXT NOT NULL, PRIMARY KEY(board,scope,name));",
    )?;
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
        let name = args["name"]
            .as_str()
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "name is required"))?
            .trim();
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

pub struct Store {
    /// Runtime-managed scratch/export directory (never inside Git author files).
    pub root: PathBuf,
    /// Runtime-managed author state SQLite path (saved queries only).
    pub path: PathBuf,
    pub project_root: Option<PathBuf>,
    pub runtime_root: PathBuf,
    pub config: Value,
    pub data: LocalData,
    pub database: Option<CloudDatabase>,
    pub project: String,
    pub cos_enabled: bool,
}

impl Store {
    pub fn new(root: &Path, project: Option<&Path>) -> Result<Self> {
        Self::new_with_data_root(root, project, None)
    }

    pub(super) fn new_with_data_root(
        root: &Path,
        project: Option<&Path>,
        data_root: Option<&Path>,
    ) -> Result<Self> {
        super::publication::check_draft_path(root)?;
        if let Some(project) = project {
            super::publication::check_draft_path(project)?;
        }
        let runtime_root = ensure_dir(root)?;

        // Validate format before touching anything on disk.
        let (project_root, config) = if let Some(project) = project {
            match project_store::detect_format(project) {
                ProjectFormat::Invalid(message) => {
                    return Err(Error::new("INVALID_PROJECT_FORMAT", message));
                }
                ProjectFormat::Standard => {
                    let canonical = project.canonicalize()?;
                    let manifest = project_store::read_manifest(&canonical)?;
                    let mut cfg = defaults();
                    if let Some(extra) = manifest.loading.as_object() {
                        cfg["loading"]
                            .as_object_mut()
                            .unwrap()
                            .extend(extra.clone());
                    }
                    (Some(canonical), cfg)
                }
                ProjectFormat::Empty => {
                    let normalized = if project.exists() {
                        project.canonicalize()?
                    } else {
                        project.to_path_buf()
                    };
                    (Some(normalized), defaults())
                }
            }
        } else {
            (None, defaults())
        };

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
                path: runtime_root.join("author-state.sqlite3"),
                root: runtime_root.clone(),
                project_root: Some(project_root),
                runtime_root,
                config,
                data,
                database: Some(database),
                project,
                cos_enabled,
            });
        }

        let data = if let Some(explicit_data_root) = data_root {
            LocalData::new_query_store(explicit_data_root)?
        } else if let Some(project) = &project_root {
            // Lazy DuckDB + SQLite catalog: never creates `data/` until data is imported or collected.
            LocalData::new_lazy_query_store(&project.join("data"))
        } else {
            LocalData::new_lazy_query_store(&runtime_root.join("data"))
        };

        let project_name = project_root
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();

        Ok(Self {
            path: runtime_root.join("author-state.sqlite3"),
            root: runtime_root.clone(),
            project_root,
            runtime_root,
            config,
            data,
            database: None,
            project: project_name,
            cos_enabled: false,
        })
    }

    pub fn is_project(&self) -> bool {
        self.project_root.is_some()
    }

    pub fn require_project_root(&self) -> Result<&Path> {
        self.project_root
            .as_deref()
            .ok_or_else(|| Error::new("PROJECT_REQUIRED", "需要传入标准作者项目目录 projectRoot"))
    }

    pub fn format(&self) -> Result<ProjectFormat> {
        let project = self.require_project_root()?;
        Ok(project_store::detect_format(project))
    }

    pub fn connect_runtime_state(&self) -> Result<Connection> {
        let db = Connection::open(&self.path)?;
        db.busy_timeout(Duration::from_secs(10))?;
        init_sqlite_saved_queries(&db)?;
        Ok(db)
    }

    pub fn saved_queries(&self, page_id: &str, args: &Value, save: bool) -> Result<Value> {
        if let Some(database) = &self.database {
            return database.with_function("charts_saved_queries")?.call(
                if save { "save" } else { "list" },
                &self.project,
                args,
            );
        }
        let db = self.connect_runtime_state()?;
        sqlite_saved_queries(&db, page_id, args, save)
    }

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
        let _ = previous;
        self.cloud_assets()?.save_document(doc)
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
        for reference in doc["snapshot"]["datasetRefs"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(_, v)| v)
            .chain(
                doc["snapshot"]["componentDataRefs"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .map(|(_, v)| v),
            )
        {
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
        let refs = document["snapshot"]["datasetRefs"]
            .as_object()
            .cloned()
            .unwrap_or_default();
        let tables = document["snapshot"]["componentDataRefs"]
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
        Ok(doc.clone())
    }

    // --- Dashboard & Page standard working tree operations ---

    pub fn init_dashboard(
        &self,
        dashboard_id: &str,
        title: &str,
        initial_page_id: &str,
        initial_page_title: &str,
        view_mode: Option<&str>,
        palette: Option<&str>,
    ) -> Result<(ProjectManifest, Value)> {
        let project = self.require_project_root()?;
        project_store::init_dashboard(
            project,
            dashboard_id,
            title,
            initial_page_id,
            initial_page_title,
            view_mode,
            palette,
        )
    }

    pub fn manifest(&self) -> Result<ProjectManifest> {
        let project = self.require_project_root()?;
        project_store::read_manifest(project)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_dashboard(
        &self,
        title: Option<&str>,
        default_page: Option<&str>,
        page_order: Option<&[String]>,
        publication: Option<Option<ProjectPublicationConfig>>,
        collector: Option<Option<ProjectCollectorConfig>>,
        loading: Option<Value>,
        palette: Option<Option<String>>,
    ) -> Result<ProjectManifest> {
        let project = self.require_project_root()?;
        let mut manifest = project_store::read_manifest(project)?;
        if let Some(title) = title {
            let trimmed = title.trim();
            require(
                !trimmed.is_empty(),
                "Dashboard title must not be empty",
                "INVALID_ARGUMENT",
            )?;
            manifest.title = trimmed.to_owned();
        }
        if let Some(order) = page_order {
            let existing: HashSet<&str> = manifest.pages.iter().map(|p| p.id.as_str()).collect();
            let requested: HashSet<&str> = order.iter().map(String::as_str).collect();
            require(
                order.len() == manifest.pages.len() && existing == requested,
                "pageOrder must list every existing pageId exactly once",
                "INVALID_ARGUMENT",
            )?;
            let mut by_id: Map<String, Value> = Map::new();
            for p in &manifest.pages {
                by_id.insert(p.id.clone(), json!(p.title));
            }
            manifest.pages = order
                .iter()
                .map(|id| project_store::PageEntry {
                    id: id.clone(),
                    title: by_id[id].as_str().unwrap_or(id).to_owned(),
                })
                .collect();
        }
        if let Some(default_page) = default_page {
            require(
                manifest.pages.iter().any(|p| p.id == default_page),
                format!("Unknown defaultPage '{default_page}'"),
                "INVALID_ARGUMENT",
            )?;
            manifest.default_page = default_page.to_owned();
        }
        if let Some(pub_cfg) = publication {
            manifest.publication = pub_cfg;
        }
        if let Some(col_cfg) = collector {
            if let Some(cfg) = &col_cfg {
                project_store::resolve_collector_files(project, cfg)?;
            }
            manifest.collector = col_cfg;
        }
        if let Some(value) = palette {
            manifest.palette = value;
        }
        if let Some(load) = loading {
            require(
                load.is_object(),
                "loading must be a JSON object",
                "INVALID_ARGUMENT",
            )?;
            manifest.loading = load;
        }
        project_store::write_manifest(project, &manifest)?;
        Ok(manifest)
    }

    pub fn resolve_page_id(&self, requested: Option<&str>) -> Result<String> {
        let project = self.require_project_root()?;
        project_store::resolve_page_id(project, requested)
    }

    pub fn list(&self) -> Result<Vec<Value>> {
        let project = self.require_project_root()?;
        let manifest = project_store::read_manifest(project)?;
        let mut pages = Vec::with_capacity(manifest.pages.len());
        for (index, entry) in manifest.pages.iter().enumerate() {
            let doc = project_store::read_page(project, &entry.id)?;
            pages.push(json!({
                "id": entry.id,
                "pageId": entry.id,
                "title": entry.title,
                "order": index,
                "isDefault": manifest.default_page == entry.id,
                "revision": doc["revision"],
                "viewMode": doc["viewMode"],
                "updatedAt": doc["updatedAt"],
                "dashboardId": manifest.dashboard_id
            }));
        }
        Ok(pages)
    }

    pub fn create_page(
        &self,
        page_id: &str,
        title: &str,
        view_mode: Option<&str>,
        document: Option<&Value>,
    ) -> Result<Value> {
        let project = self.require_project_root()?;
        let prepared = if let Some(doc) = document {
            let mut copy = doc.clone();
            copy["id"] = json!(page_id);
            copy["title"] = json!(title);
            copy["revision"] = json!(1);
            if let Some(mode) = view_mode {
                copy["viewMode"] = json!(mode);
            }
            model::validate(&copy)?;
            for (key, c) in copy["manifest"]["components"].as_object().unwrap() {
                model::validate_component_content(c, key)?;
            }
            Some(self.compact(&copy)?)
        } else {
            None
        };
        let (_, doc) = project_store::create_page(project, page_id, title, view_mode, prepared)?;
        Ok(doc)
    }

    pub fn create(&self, page_id: &str, title: &str, document: Option<&Value>) -> Result<Value> {
        let project = self.require_project_root()?;
        match project_store::detect_format(project) {
            ProjectFormat::Empty => {
                let dashboard_id = project
                    .file_name()
                    .and_then(|s| s.to_str())
                    .filter(|s| project_store::validate_id(s, "dashboardId").is_ok())
                    .unwrap_or(page_id);
                let view_mode = document.and_then(|d| d["viewMode"].as_str());
                let (_, mut doc) =
                    self.init_dashboard(dashboard_id, title, page_id, title, view_mode, None)?;
                if let Some(supplied) = document {
                    let mut copy = supplied.clone();
                    copy["id"] = json!(page_id);
                    copy["title"] = json!(title);
                    copy["revision"] = json!(1);
                    model::validate(&copy)?;
                    for (key, c) in copy["manifest"]["components"].as_object().unwrap() {
                        model::validate_component_content(c, key)?;
                    }
                    let compacted = self.compact(&copy)?;
                    doc = project_store::write_page(project, page_id, &compacted)?;
                }
                Ok(doc)
            }
            ProjectFormat::Standard => self.create_page(page_id, title, None, document),
            ProjectFormat::Invalid(msg) => Err(Error::new("INVALID_PROJECT_FORMAT", msg)),
        }
    }

    pub fn delete_page(&self, page_id: &str) -> Result<ProjectManifest> {
        let project = self.require_project_root()?;
        project_store::delete_page(project, page_id)
    }

    pub fn get(&self, page_id: &str, hydrate: bool) -> Result<Value> {
        let project = self.require_project_root()?;
        let doc = project_store::read_page(project, page_id)?;
        if hydrate {
            self.hydrate(&doc)
        } else {
            Ok(doc)
        }
    }

    pub fn readable(&self, page_id: &str) -> Result<Value> {
        self.get(page_id, false)
    }

    pub fn revision(&self, page_id: &str) -> Result<i64> {
        revision_from(&self.get(page_id, false)?)
    }

    pub fn display_revision(&self, page_id: &str) -> Result<Option<i64>> {
        Ok(Some(self.revision(page_id)?))
    }

    pub fn save_page_document(
        &self,
        page_id: &str,
        expected_revision: i64,
        candidate: &Value,
    ) -> Result<Value> {
        let project = self.require_project_root()?;
        let current = project_store::read_page(project, page_id)?;
        let current_rev = revision_from(&current)?;
        require(
            current_rev == expected_revision,
            format!("Expected revision {expected_revision}, current is {current_rev}"),
            "REVISION_CONFLICT",
        )
        .map_err(|e| e.with_status(409))?;

        let mut next = candidate.clone();
        next["id"] = json!(page_id);
        next["revision"] = json!(current_rev + 1);
        next["updatedAt"] = json!(utcnow());
        let compacted = self.compact(&next)?;
        project_store::write_page(project, page_id, &compacted)
    }

    pub fn mutate(
        &self,
        page_id: &str,
        expected_revision: i64,
        operations: &[Value],
    ) -> Result<Value> {
        let project = self.require_project_root()?;
        let current = project_store::read_page(project, page_id)?;
        let current_rev = revision_from(&current)?;
        require(
            current_rev == expected_revision,
            format!("Expected revision {expected_revision}, current is {current_rev}"),
            "REVISION_CONFLICT",
        )
        .map_err(|e| e.with_status(409))?;
        let mut updated = model::apply_operations(&current, operations)?;
        updated["id"] = json!(page_id);
        updated["revision"] = json!(current_rev + 1);
        updated["updatedAt"] = json!(utcnow());
        let compacted = self.compact(&updated)?;
        project_store::write_page(project, page_id, &compacted)
    }

    // --- Page-level annotations (`pages/<pageId>/annotations.sqlite3`) ---

    pub fn page_annotations_path(&self, page_id: &str) -> Result<PathBuf> {
        let project = self.require_project_root()?;
        let manifest = project_store::read_manifest(project)?;
        require(
            manifest.pages.iter().any(|p| p.id == page_id),
            format!("Unknown page '{page_id}'"),
            "NOT_FOUND",
        )?;
        Ok(project_store::page_annotations_path(project, page_id))
    }

    pub fn annotation_state(&self, page_id: &str, origin_filter: Option<&str>) -> Result<Value> {
        let path = self.page_annotations_path(page_id)?;
        let notes = page_annotations::list(&path, origin_filter, None)?;
        let history = page_annotations::history(&path, None)?;
        let doc = self.get(page_id, false)?;
        Ok(json!({
            "pageId": page_id,
            "revision": doc["revision"],
            "annotations": notes,
            "history": history
        }))
    }

    pub fn public_author_annotations(&self, page_id: &str) -> Result<Vec<Value>> {
        let path = self.page_annotations_path(page_id)?;
        page_annotations::list(&path, Some("author"), Some("public"))
    }

    pub fn append_annotation(
        &self,
        page_id: &str,
        note: &Value,
        doc: Option<&Value>,
    ) -> Result<Value> {
        let path = self.page_annotations_path(page_id)?;
        let page_doc = match doc {
            Some(d) => d.clone(),
            None => self.get(page_id, false)?,
        };
        let mut clean = note.clone();
        if let Some(cid) = clean.get("componentId").and_then(Value::as_str) {
            require(
                page_doc["manifest"]["components"].get(cid).is_some(),
                format!("Unknown component '{cid}' on page '{page_id}'"),
                "INVALID_ARGUMENT",
            )?;
        }
        if clean.get("context").is_none() {
            clean["context"] = json!({
                "designRevision": page_doc["revision"],
                "dataVersions": page_doc["snapshot"].get("datasetRefs").cloned().unwrap_or_else(|| json!({})),
                "filters": page_doc["manifest"].get("filters").cloned().unwrap_or_else(|| json!([]))
            });
        }
        let saved = page_annotations::append(&path, clean, "author", "private", None, Some(200))?;
        let all = page_annotations::list(&path, None, None)?;
        Ok(json!({
            "pageId": page_id,
            "annotation": saved,
            "annotations": all
        }))
    }

    pub fn update_annotations(
        &self,
        page_id: &str,
        expected_annotations: Option<&[Value]>,
        next_annotations: Vec<Value>,
    ) -> Result<Value> {
        let path = self.page_annotations_path(page_id)?;
        let page_doc = self.get(page_id, false)?;
        for note in &next_annotations {
            if let Some(cid) = note.get("componentId").and_then(Value::as_str) {
                if note.get("origin").and_then(Value::as_str) != Some("reader") {
                    require(
                        page_doc["manifest"]["components"].get(cid).is_some()
                            || note["anchor"].is_object()
                            || note["context"].is_object(),
                        format!("Unknown component '{cid}' on page '{page_id}'"),
                        "INVALID_ARGUMENT",
                    )?;
                }
            }
        }
        let updated =
            page_annotations::replace_author_notes(&path, expected_annotations, next_annotations)?;
        Ok(json!({
            "pageId": page_id,
            "annotations": updated
        }))
    }

    pub fn sync_reader_feedback(&self, page_id: &str, reader_notes: &[Value]) -> Result<Value> {
        let path = self.page_annotations_path(page_id)?;
        let summary = page_annotations::merge_reader_feedback_to_author(&path, reader_notes)?;
        let all = page_annotations::list(&path, None, None)?;
        Ok(json!({
            "pageId": page_id,
            "inserted": summary.inserted,
            "updated": summary.updated,
            "unchanged": summary.unchanged,
            "totalReaderFeedback": summary.total_reader,
            "annotations": all
        }))
    }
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
            out.push(json!({
                "path": path,
                "change": if new.is_null() { "removed" } else if old.is_null() { "added" } else { "changed" }
            }));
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
        compare(vec!["components".into(), cid], old, new, &mut changes);
    }
    json!(changes)
}
