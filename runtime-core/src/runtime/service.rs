//! Native, transport-independent command service; all mutations are explicit.
use super::{
    assets, contract, dataset_authoring, discovery, doctor,
    error::{require, Error, Result},
    exports, model,
    project_store::{ProjectCollectorConfig, ProjectPublicationConfig},
    statistics,
    store::Store,
    transport::Transport,
    view::LocalView,
};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::BufReader,
    path::{Path, PathBuf},
    sync::Mutex,
    time::Instant,
};
use uuid::Uuid;

pub fn string<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", format!("{key} must be a string")))
}
pub fn integer(args: &Value, key: &str) -> Result<i64> {
    args[key]
        .as_i64()
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", format!("{key} must be an integer")))
}
pub fn unsigned(args: &Value, key: &str, default: u64) -> Result<u64> {
    args.get(key).map_or(Ok(default), |v| {
        v.as_u64().ok_or_else(|| {
            Error::new(
                "INVALID_ARGUMENT",
                format!("{key} must be a non-negative integer"),
            )
        })
    })
}
pub(super) fn array<'a>(args: &'a Value, key: &str) -> Result<&'a [Value]> {
    args.get(key).map_or(Ok(&[][..]), |v| {
        v.as_array()
            .map(Vec::as_slice)
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", format!("{key} must be an array")))
    })
}
fn strings(value: Option<&Value>) -> Result<Option<Vec<String>>> {
    value
        .map(|v| {
            v.as_array()
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Expected an array of strings"))?
                .iter()
                .map(|v| {
                    v.as_str().map(String::from).ok_or_else(|| {
                        Error::new("INVALID_ARGUMENT", "Expected an array of strings")
                    })
                })
                .collect()
        })
        .transpose()
}
pub fn has_live(doc: &Value) -> bool {
    doc["manifest"]["datasets"]
        .as_object()
        .is_some_and(|m| m.values().any(|v| v["mode"] == "live"))
}
fn live_ids(doc: &Value) -> BTreeSet<String> {
    doc["manifest"]["datasets"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, v)| v["mode"] == "live")
        .map(|(k, _)| k.clone())
        .collect()
}

pub struct Service {
    pub store: Store,
    pub views: LocalView,
    pub project_root: Option<PathBuf>,
    pub project_name: String,
    pub transport: Transport,
    doctor_reports: Mutex<BTreeMap<String, (String, Value)>>,
}
impl Service {
    pub fn new(root: &Path, project: Option<&Path>) -> Result<Self> {
        Self::with_store(Store::new(root, project)?)
    }

    fn with_store(store: Store) -> Result<Self> {
        let views = LocalView::new(store.data.clone());
        let transport = Transport::new(&store.runtime_root)?;
        Ok(Self {
            project_root: store.project_root.clone(),
            project_name: store
                .project_root
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|v| v.to_string_lossy().to_string())
                .unwrap_or_default(),
            store,
            views,
            transport,
            doctor_reports: Mutex::new(BTreeMap::new()),
        })
    }
    pub(super) fn new_for_publication(root: &Path, data_root: &Path) -> Result<Self> {
        Self::with_store(Store::new_with_data_root(root, None, Some(data_root))?)
    }
    pub fn call(&self, tool: &str, args: &Value) -> Result<Value> {
        let response_id = match tool {
            "runtime_result_chunk" => args["requestId"]
                .as_str()
                .filter(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())),
            _ => None,
        };
        let id = response_id.map_or_else(|| Uuid::new_v4().simple().to_string(), String::from);
        let start = Instant::now();
        match self.execute(tool, args, None) {
            Ok(mut result) => {
                if matches!(tool, "page_view" | "page_filter_options") {
                    result["requestId"] = json!(id);
                    if args["compactRecords"] == true {
                        compact_records(&mut result);
                    }
                    self.transport.log(&id,tool,"query_complete","",0,&json!({"pageId":args["pageId"],"durationMs":start.elapsed().as_secs_f64()*1000.0,"revision":result["revision"],"cacheHits":result["computed"]["cacheHits"]}))?;
                }
                Ok(result)
            }
            Err(mut error) => {
                error.request_id = Some(id.clone());
                self.transport.log(&id,tool,"failed",&error.code,0,&json!({"pageId":args["pageId"],"durationMs":start.elapsed().as_secs_f64()*1000.0}))?;
                Err(error)
            }
        }
    }
    pub fn reading_document(
        &self,
        page_id: &str,
        args: &Value,
        pinned: Option<&Value>,
    ) -> Result<Value> {
        let doc = if let Some(value) = pinned {
            value.clone()
        } else {
            self.store.get(page_id, false)?
        };
        let expected = args
            .get("expectedRevision")
            .cloned()
            .unwrap_or_else(|| doc["revision"].clone());
        require(
            expected == doc["revision"],
            "Data changed; reload the page",
            "REVISION_CONFLICT",
        )
        .map_err(|e| e.with_status(409))?;
        if let Some(version) = args.get("dataVersion") {
            require(
                *version == doctor::data_version(&doc)?,
                "Data version changed; reload",
                "REVISION_CONFLICT",
            )
            .map_err(|e| e.with_status(409))?;
        }
        Ok(doc)
    }
    pub fn doctor(&self, doc: &Value, mode: &str, reuse: bool) -> Result<Value> {
        require(
            matches!(mode, "quick" | "full"),
            "Doctor mode must be quick or full",
            "INVALID_ARGUMENT",
        )?;
        let board = string(doc, "id")?;
        let fingerprint = doctor::document_fingerprint(doc)?;
        let previous = if reuse && !has_live(doc) {
            self.doctor_reports
                .lock()
                .map_err(|_| Error::new("INTERNAL_ERROR", "Doctor lock failed"))?
                .get(board)
                .filter(|(key, _)| *key == fingerprint)
                .map(|(_, v)| v.clone())
        } else {
            None
        };
        let report = doctor::diagnose(self, doc, mode, previous.as_ref())?;
        let mut reports = self
            .doctor_reports
            .lock()
            .map_err(|_| Error::new("INTERNAL_ERROR", "Doctor lock failed"))?;
        if report["passed"] != true {
            reports.remove(board);
        } else if mode == "full" {
            reports.insert(board.into(), (fingerprint, report.clone()));
        }
        drop(reports);
        let directory = self.store.runtime_root.join("doctor");
        fs::create_dir_all(&directory)?;
        let temporary = directory.join(format!("{board}.{}.tmp", Uuid::new_v4().simple()));
        fs::write(&temporary, serde_json::to_vec(&report)?)?;
        fs::rename(temporary, directory.join(format!("{board}.json")))?;
        Ok(report)
    }
    fn preload_filter_options(&self, doc: &Value, filter: &Value) -> Result<Value> {
        use sha2::{Digest, Sha256};
        let id = string(filter, "id")?;
        let versions: BTreeSet<&str> = array(filter, "componentIds")?
            .iter()
            .filter_map(Value::as_str)
            .filter_map(|key| doc["manifest"]["components"][key]["datasetId"].as_str())
            .filter_map(|dataset| doc["snapshot"]["datasetRefs"][dataset]["version"].as_str())
            .collect();
        let key = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&json!([
                assets::backend_build_id(),
                filter["field"],
                filter["hiddenOptions"],
                filter["optionOrder"],
                doc["manifest"]["filters"],
                versions
            ]))?)
        );
        let directory = self.store.runtime_root.join("filter-options");
        exports::private_directory(&directory)?;
        let path = directory.join(format!("{key}.json"));
        if let Ok(bytes) = fs::read(&path) {
            if let Ok(page) = serde_json::from_slice::<Value>(&bytes) {
                if page["values"].is_array() && page["offset"] == 0 {
                    return Ok(page);
                }
            }
        }
        let page = self.views.filter_options(doc, id, "", 0, 100)?;
        let temporary = directory.join(format!("{key}.{}.tmp", Uuid::new_v4().simple()));
        fs::write(&temporary, serde_json::to_vec(&page)?)?;
        exports::private_file(&temporary)?;
        fs::rename(&temporary, path)?;
        Ok(page)
    }
    fn restore_export(&self, board: &str, id: &str, format: &str) -> Result<()> {
        if self.store.database.is_none() {
            return Ok(());
        }
        match exports::export_path(&self.store.root, board, id, format) {
            Ok(_) => return Ok(()),
            Err(error) if error.code == "NOT_FOUND" => {}
            Err(error) => return Err(error),
        }
        let target = exports::export_target(&self.store.root, board, id, format)?;
        let project = self
            .project_root
            .as_ref()
            .ok_or_else(|| Error::new("PROJECT_REQUIRED", "Cloud exports require a project"))?
            .canonicalize()?;
        let relative = target
            .strip_prefix(&project)
            .map_err(|_| Error::new("INVALID_PATH", "Export must remain in its project"))?;
        let relative = relative.to_string_lossy().replace('\\', "/");
        require(
            super::cloud::restore_file(&self.store.project, &relative, &target)?,
            "Export file not found",
            "NOT_FOUND",
        )
    }
    fn normalize_operations(current: &Value, operations: &mut [Value]) -> Result<()> {
        for op in operations {
            let name = string(op, "op")?;
            require(
                name != "set_chart",
                "Use set_original_chart with an original code",
                "UNSUPPORTED_CHART_FAMILY",
            )?;
            if name == "put_component" && op["value"]["kind"] == "chart" {
                let id = string(op, "id")?;
                let previous = &current["manifest"]["components"][id];
                require(previous["kind"]=="chart" && previous["chartType"]==op["value"]["chartType"],"Use kind=legacy, family=chart with a preset code or config.renderer=echarts/html for custom charts","UNSUPPORTED_CHART_FAMILY")?;
            }
            if name == "put_source" && op["value"].is_object() {
                op["value"]["verification"] = json!("supplied");
            }
        }
        Ok(())
    }
    pub fn execute(&self, tool: &str, args: &Value, pinned: Option<&Value>) -> Result<Value> {
        require(
            args.is_object(),
            "Tool arguments must be an object",
            "INVALID_ARGUMENT",
        )?;
        let start = Instant::now();
        if super::publication::TOOLS.contains(&tool) {
            return super::publication::call(self, tool, args);
        }
        let mut result = self.call_current_query(tool, args, pinned)?;
        if self.store.database.is_some() {
            if let Some(exported) = result.get("export").and_then(Value::as_object) {
                let project = self
                    .project_root
                    .as_ref()
                    .ok_or_else(|| {
                        Error::new("PROJECT_REQUIRED", "Cloud exports require a project")
                    })?
                    .canonicalize()?;
                for key in ["path", "siteArchive"] {
                    if let Some(path) = exported.get(key).and_then(Value::as_str) {
                        let target = Path::new(path).canonicalize()?;
                        let relative = target.strip_prefix(&project).map_err(|_| {
                            Error::new("INVALID_PATH", "Export must remain in its project")
                        })?;
                        super::cloud::save_file(
                            &self.store.project,
                            &relative.to_string_lossy().replace('\\', "/"),
                            &target,
                        )?;
                    }
                }
            }
        }
        if result["document"].is_object() {
            let mut doc = result["document"].clone();
            if self.project_root.is_some() && tool != "page_view" {
                let loading = self
                    .store
                    .manifest()
                    .ok()
                    .map(|m| m.loading)
                    .unwrap_or_else(|| self.store.config["loading"].clone());
                doc["dataVersion"] = json!(doctor::data_version(&doc)?);
                doc["loading"] = loading.clone();
                doc["progressive"] = json!(true);
                if !self.store.cos_enabled {
                    doc["computed"] = json!({"components":{},"tables":{},"grouped":{},"filterOptions":{},"filterPages":{}});
                }
                if !self.store.cos_enabled && matches!(tool, "page_preview" | "page_get") {
                    let preload = loading["preloadFilterIds"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default();
                    for filter in doc["manifest"]["filters"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                    {
                        let id = string(&filter, "id")?;
                        if filter["op"] != "in" || !preload.iter().any(|v| v == id) {
                            continue;
                        }
                        let live = filter["componentIds"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .any(|key| {
                                doc["manifest"]["datasets"][doc["manifest"]["components"][key]
                                    ["datasetId"]
                                    .as_str()
                                    .unwrap_or("")]["mode"]
                                    == "live"
                            });
                        if live {
                            continue;
                        }
                        let page = self.preload_filter_options(&doc, &filter)?;
                        doc["computed"]["filterOptions"][id] = page["values"].clone();
                        doc["computed"]["filterPages"][id] = page;
                    }
                }
                result["document"] = doc;
                return Ok(result);
            }
            if matches!(tool, "page_preview" | "page_view" | "page_refresh")
                || args["dataMode"] == "local"
                || doc["snapshot"]["localMode"] == true
                || doc["snapshot"]["datasetRefs"]
                    .as_object()
                    .is_some_and(|v| !v.is_empty())
            {
                let mut tables = args.get("tableStates").cloned();
                let mut grains = args.get("granularities").cloned();
                if tool == "page_refresh" {
                    for state in [&mut tables, &mut grains].into_iter().flatten() {
                        if let Some(state) = state.as_object_mut() {
                            state.retain(|key, _| doc["manifest"]["components"].get(key).is_some());
                        }
                    }
                }
                doc = self.views.prepare(
                    &self.store.compact(&doc)?,
                    if tool == "page_refresh" {
                        None
                    } else {
                        args.get("filters")
                    },
                    tables.as_ref(),
                    grains.as_ref(),
                )?;
                if has_live(&doc) {
                    result["transient"] = json!(true);
                }
            }
            result["statisticalArtifacts"] =
                statistics::statistical_artifacts(&self.store.statistical_document(&doc)?);
            if doc["computed"].is_object() {
                doc["computed"]["totalDurationMs"] = json!(start.elapsed().as_secs_f64() * 1000.0);
            }
            result["document"] = doc;
        }
        if result["computed"].is_object() {
            result["computed"]["totalDurationMs"] = json!(start.elapsed().as_secs_f64() * 1000.0);
        }
        Ok(result)
    }

    fn resolve_page(&self, args: &Value, pinned: Option<&Value>) -> Result<String> {
        if let Some(doc) = pinned {
            if let Some(id) = doc["id"].as_str() {
                return Ok(id.to_owned());
            }
        }
        self.store.resolve_page_id(args["pageId"].as_str())
    }

    fn call_current_query(
        &self,
        tool: &str,
        args: &Value,
        pinned: Option<&Value>,
    ) -> Result<Value> {
        if !matches!(
            tool,
            "page_view" | "page_filter_options" | "component_data" | "dataset_export"
        ) {
            return self.call_raw(tool, args, pinned);
        }
        let page_id = self.resolve_page(args, pinned)?;
        let original = self.reading_document(&page_id, args, pinned)?;
        if !has_live(&original) {
            return self.call_raw(tool, args, Some(&original));
        }
        let mut request = args.clone();
        request.as_object_mut().unwrap().remove("dataVersion");
        let mut document = original.clone();
        let _rows = super::live_data::materialize(&mut document, &self.store.data)?;
        let mut result = self.call_raw(tool, &request, Some(&document))?;
        result["transient"] = json!(true);
        if let Some(document) = result.get_mut("document").filter(|doc| doc.is_object()) {
            document["snapshot"] = original["snapshot"].clone();
            document["manifest"]["datasets"] = original["manifest"]["datasets"].clone();
        }
        Ok(result)
    }
    fn document(&self, page_id: &str, pinned: Option<&Value>) -> Result<Value> {
        pinned.map_or_else(|| self.store.get(page_id, false), |v| Ok(v.clone()))
    }
    fn call_raw(&self, tool: &str, args: &Value, pinned: Option<&Value>) -> Result<Value> {
        match tool {
            "runtime_keepalive" => Ok(json!({"ok":true})),
            "runtime_result_chunk" => self.transport.chunk(args),
            "runtime_diagnostics" => self.transport.diagnostics(args),
            "runtime_report_error" => {
                let id = args["requestId"].as_str().unwrap_or("");
                let code = args["code"].as_str().unwrap_or("CLIENT_DECODE_FAILED");
                require(id.len() <= 64, "Invalid request ID", "INVALID_ARGUMENT")?;
                require(
                    [
                        "CLIENT_DECODE_FAILED",
                        "CHUNK_MISMATCH",
                        "RESULT_EXPIRED",
                        "CLIENT_RENDER_FAILED",
                        "CLIENT_DATA_APPLIED",
                        "CLIENT_DECODE_COMPLETE",
                        "CLIENT_FRAME_READY",
                    ]
                    .contains(&code),
                    "Invalid diagnostic code",
                    "INVALID_ARGUMENT",
                )?;
                if let Some(duration) = args.get("durationMs") {
                    require(
                        duration
                            .as_f64()
                            .is_some_and(|v| (0.0..=3_600_000.0).contains(&v)),
                        "Invalid duration",
                        "INVALID_ARGUMENT",
                    )?;
                }
                self.transport.log(id, "preview", "client", code, 0, args)?;
                Ok(json!({"ok":true}))
            }
            "dashboard_init" => {
                self.project_required()?;
                let dashboard_id = string(args, "dashboardId")?;
                let title = string(args, "title")?;
                let page_id = args["pageId"].as_str().unwrap_or("overview");
                let page_title = args["pageTitle"].as_str().unwrap_or(title);
                let view_mode = args["viewMode"].as_str();
                let palette = args
                    .get("palette")
                    .map(|_| string(args, "palette"))
                    .transpose()?;
                let (manifest, page_doc) = self.store.init_dashboard(
                    dashboard_id,
                    title,
                    page_id,
                    page_title,
                    view_mode,
                    palette,
                )?;
                Ok(json!({
                    "ok": true,
                    "dashboard": manifest,
                    "pageId": page_id,
                    "revision": page_doc["revision"],
                    "files": [
                        "charts-project.json",
                        format!("pages/{page_id}/page.json")
                    ]
                }))
            }
            "dashboard_get" => {
                self.project_required()?;
                let manifest = self.store.manifest()?;
                Ok(json!({"dashboard": manifest}))
            }
            "dashboard_update" => {
                self.project_required()?;
                let title = args.get("title").and_then(Value::as_str);
                let default_page = args.get("defaultPage").and_then(Value::as_str);
                let page_order = strings(args.get("pageOrder"))?;
                let publication = match args.get("publication") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => Some(Some(
                        serde_json::from_value::<ProjectPublicationConfig>(v.clone()).map_err(
                            |e| {
                                Error::new(
                                    "INVALID_ARGUMENT",
                                    format!("Invalid publication config: {e}"),
                                )
                            },
                        )?,
                    )),
                };
                let collector = match args.get("collector") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(v) => Some(Some(
                        serde_json::from_value::<ProjectCollectorConfig>(v.clone()).map_err(
                            |e| {
                                Error::new(
                                    "INVALID_ARGUMENT",
                                    format!("Invalid collector config: {e}"),
                                )
                            },
                        )?,
                    )),
                };
                let palette = match args.get("palette") {
                    None => None,
                    Some(Value::Null) => Some(None),
                    Some(_) => Some(Some(string(args, "palette")?.to_owned())),
                };
                let loading = args.get("loading").cloned();
                let manifest = self.store.update_dashboard(
                    title,
                    default_page,
                    page_order.as_deref(),
                    publication,
                    collector,
                    loading,
                    palette,
                )?;
                Ok(json!({"ok": true, "dashboard": manifest}))
            }
            "page_list" => {
                self.project_required()?;
                let manifest = self.store.manifest()?;
                Ok(json!({
                    "dashboardId": manifest.dashboard_id,
                    "title": manifest.title,
                    "defaultPage": manifest.default_page,
                    "pages": self.store.list()?
                }))
            }
            "page_create" => {
                self.project_required()?;
                let page_id = string(args, "pageId")?;
                let title = string(args, "title")?;
                let view_mode = args["viewMode"].as_str();
                let mut document = args.get("document").cloned();
                if let Some(doc) = document.as_mut() {
                    model::validate_new_dashboard_text(&doc["manifest"], None)?;
                    require(
                        !doc["manifest"]["components"]
                            .as_object()
                            .is_some_and(|v| v.values().any(|c| c["kind"] == "chart")),
                        "Use kind=legacy, family=chart with a preset code or config.renderer=echarts/html",
                        "UNSUPPORTED_CHART_FAMILY",
                    )?;
                    if let Some(sources) = doc["manifest"]
                        .get_mut("sources")
                        .and_then(Value::as_object_mut)
                    {
                        for source in sources.values_mut() {
                            source["verification"] = json!("supplied");
                        }
                    }
                }
                let created =
                    self.store
                        .create_page(page_id, title, view_mode, document.as_ref())?;
                Ok(json!({
                    "ok": true,
                    "pageId": page_id,
                    "document": created
                }))
            }
            "page_delete" => {
                self.project_required()?;
                let page_id = string(args, "pageId")?;
                let manifest = self.store.delete_page(page_id)?;
                Ok(json!({
                    "ok": true,
                    "deletedPageId": page_id,
                    "dashboard": manifest
                }))
            }
            "page_submit" => {
                self.project_required()?;
                let creating = args.get("createTitle").is_some();
                require(
                    creating != args.get("expectedRevision").is_some(),
                    "Supply either createTitle or expectedRevision",
                    "INVALID_ARGUMENT",
                )?;
                let page_id = if creating {
                    string(args, "pageId")?.to_owned()
                } else {
                    self.resolve_page(args, None)?
                };
                if creating {
                    require(
                        !string(args, "createTitle")?.is_empty(),
                        "Creating a page requires a non-empty createTitle",
                        "INVALID_ARGUMENT",
                    )?;
                }
                let mut ops = array(args, "operations")?.to_vec();
                require(
                    !ops.iter().any(|v| v["op"] == "set_annotations"),
                    "Use page_annotations_update for independent annotation edits",
                    "INVALID_ARGUMENT",
                )?;
                for op in ops.iter_mut().filter(|op| op["op"] == "put_dataset_file") {
                    let name = Path::new(string(op, "file")?);
                    require(
                        name.is_relative() && name.extension().is_some_and(|ext| ext == "jsonl"),
                        "Dataset file must be a project-relative .jsonl path",
                        "INVALID_ARGUMENT",
                    )?;
                    let project = self.project_root.as_ref().unwrap().canonicalize()?;
                    let path = project.join(name).canonicalize()?;
                    require(
                        path.starts_with(&project) && path.is_file(),
                        "Dataset file must be a regular file inside the project",
                        "INVALID_ARGUMENT",
                    )?;
                    let input = BufReader::new(fs::File::open(path)?);
                    let rows = serde_json::Deserializer::from_reader(input)
                        .into_iter::<Value>()
                        .map(|value| value.map_err(Error::from));
                    let reference = self.store.data.import_iter(rows, &op["meta"]["fields"])?;
                    *op = json!({"op":"put_dataset_ref","id":op["id"],"meta":op["meta"],"ref":reference});
                }

                let previous = if creating {
                    model::new_document(&page_id, string(args, "createTitle")?)?
                } else {
                    self.store.get(&page_id, false)?
                };
                if !creating {
                    let expected = integer(args, "expectedRevision")?;
                    require(
                        previous["revision"] == expected,
                        format!(
                            "Expected revision {expected}, current is {}",
                            previous["revision"]
                        ),
                        "REVISION_CONFLICT",
                    )
                    .map_err(|e| e.with_status(409))?;
                }
                if !ops.is_empty() {
                    Self::normalize_operations(&previous, &mut ops)?;
                }
                let candidate = if ops.is_empty() {
                    previous.clone()
                } else {
                    model::apply_operations(&previous, &ops)?
                };
                let prepared = self.store.compact(&candidate)?;
                let report = self.doctor(&prepared, "full", true)?;
                if report["passed"] != true {
                    return Ok(json!({
                        "ok": false,
                        "error": {
                            "code": "DOCTOR_FAILED",
                            "message": "Page checks failed; pages/<pageId>/page.json was not modified. Fix the reported issues and retry."
                        },
                        "doctor": report,
                        "nextAction": "page_get"
                    }));
                }
                let saved = if creating {
                    self.store.create_page(
                        &page_id,
                        prepared["title"]
                            .as_str()
                            .unwrap_or(string(args, "createTitle")?),
                        prepared["viewMode"].as_str(),
                        Some(&prepared),
                    )?
                } else {
                    self.store.save_page_document(
                        &page_id,
                        integer(args, "expectedRevision")?,
                        &prepared,
                    )?
                };
                Ok(json!({
                    "ok": true,
                    "pageId": page_id,
                    "revision": saved["revision"],
                    "doctor": report,
                    "semanticChanges": semantic_diff(&previous, &saved),
                    "document": saved,
                    "nextAction": "page_preview"
                }))
            }
            "page_annotations_update" => {
                self.project_required()?;
                let page_id = self.resolve_page(args, None)?;
                if args.get("append").is_some() {
                    require(
                        !["expectedRevision", "expectedAnnotations", "annotations"]
                            .iter()
                            .any(|key| args.get(key).is_some()),
                        "Send append or a replacement list",
                        "INVALID_ARGUMENT",
                    )?;
                    self.store
                        .append_annotation(&page_id, &args["append"], None)
                } else {
                    let expected = match args.get("expectedAnnotations") {
                        None | Some(Value::Null) => None,
                        Some(Value::Array(arr)) => Some(arr.as_slice()),
                        Some(_) => {
                            return Err(Error::new(
                                "INVALID_ARGUMENT",
                                "expectedAnnotations must be an array",
                            ))
                        }
                    };
                    let next = args
                        .get("annotations")
                        .and_then(Value::as_array)
                        .ok_or_else(|| {
                            Error::new("INVALID_ARGUMENT", "annotations must be an array")
                        })?
                        .clone();
                    self.store.update_annotations(&page_id, expected, next)
                }
            }
            "page_feedback_sync" => {
                self.project_required()?;
                let page_id = self.resolve_page(args, None)?;
                super::publication::sync_page_feedback(
                    self,
                    &page_id,
                    args["targetWorkspace"].as_str(),
                )
            }
            "dataset_storage_inventory"
            | "dataset_repartition"
            | "dataset_transfer_chunk"
            | "dataset_transfer_finish"
            | "dataset_transfer_status"
            | "dataset_transfer_cleanup" => {
                contract::validate_args(tool, args)?;
                super::transfer::call(self, tool, args)
            }
            "page_doctor" => {
                let page_id = self.resolve_page(args, pinned)?;
                self.doctor(
                    &self.document(&page_id, pinned)?,
                    args["mode"].as_str().unwrap_or("full"),
                    false,
                )
            }
            "runtime_info" => {
                let page_id = args["pageId"].as_str();
                let revision = if let Some(pid) = page_id {
                    self.store.display_revision(pid)?
                } else {
                    None
                };
                Ok(json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "uiBuildId": assets::ui_build_id(),
                    "backendBuildId": assets::backend_build_id(),
                    "moduleRoot": assets::package_root(),
                    "processId": std::process::id(),
                    "projectRoot": self.project_root,
                    "runtimeRoot": self.store.runtime_root,
                    "pageRevision": revision,
                    "runtimeLanguage": "rust"
                }))
            }
            "page_refresh" => {
                let page_id = self.resolve_page(args, pinned)?;
                let mut doc = if let Some(v) = pinned {
                    v.clone()
                } else {
                    self.store.get(&page_id, false)?
                };
                if args.get("filters").is_some() {
                    let filters = array(args, "filters")?;
                    let mut values = Map::new();
                    for filter in filters {
                        let id = string(filter, "id")?;
                        require(
                            filter["values"].is_array(),
                            "Invalid filter override",
                            "INVALID_ARGUMENT",
                        )?;
                        values.insert(id.to_owned(), filter["values"].clone());
                    }
                    if let Some(filters) = doc["manifest"]
                        .get_mut("filters")
                        .and_then(Value::as_array_mut)
                    {
                        for filter in filters {
                            if let Some(value) = filter["id"].as_str().and_then(|id| values.get(id))
                            {
                                filter["values"] = value.clone();
                            }
                        }
                    }
                    for filter in filters {
                        if filter["id"] == "runtime-linkage" {
                            let mut filter = filter.clone();
                            filter["componentIds"] = json!(array(&filter, "componentIds")?
                                .iter()
                                .filter(|key| key
                                    .as_str()
                                    .is_some_and(|key| doc["manifest"]["components"]
                                        .get(key)
                                        .is_some()))
                                .cloned()
                                .collect::<Vec<_>>());
                            if !filter["componentIds"].as_array().unwrap().is_empty() {
                                doc["manifest"]["filters"]
                                    .as_array_mut()
                                    .unwrap()
                                    .push(filter);
                            }
                        }
                    }
                    model::validate(&doc)?;
                }
                Ok(json!({"document":doc}))
            }
            "statistical_render" => {
                let page_id = self.resolve_page(args, pinned)?;
                statistics::render_statistical(
                    &self
                        .store
                        .statistical_document(&self.document(&page_id, pinned)?)?,
                    string(args, "componentId")?,
                    args["format"].as_str().unwrap_or("svg"),
                )
            }
            "generation_examples" => discovery::examples(args["caseId"].as_str()),
            "chart_declarations" => discovery::declarations(args),
            "layout_templates" => Ok(discovery::layouts()),
            "chart_catalog" => Ok(discovery::catalog()),
            "chart_recommend" => {
                let doc =
                    if args["pageId"].as_str().is_some_and(|s| !s.is_empty()) || pinned.is_some() {
                        let page_id = self.resolve_page(args, pinned)?;
                        Some(self.document(&page_id, pinned)?)
                    } else {
                        None
                    };
                discovery::recommend(args, doc.as_ref())
            }
            "page_export_open" | "page_export_read" => {
                let page_id = self.resolve_page(args, pinned)?;
                let id = string(args, "exportId")?;
                let format = string(args, "format")?;
                self.restore_export(&page_id, id, format)?;
                if tool == "page_export_open" {
                    exports::open_export(
                        &self.store.root,
                        &page_id,
                        id,
                        format,
                        string(args, "action")?,
                    )
                } else {
                    exports::read_export(
                        &self.store.root,
                        &page_id,
                        id,
                        format,
                        unsigned(args, "offset", 0)?,
                        unsigned(args, "limit", 262144)? as usize,
                    )
                }
            }
            "page_export_site" => {
                let page_id = self.resolve_page(args, pinned)?;
                super::deployment::export_site(
                    &self.store,
                    &page_id,
                    None,
                    None,
                    args["dataFormat"].as_str().unwrap_or("auto"),
                    false,
                )
            }
            "page_export" => {
                let page_id = self.resolve_page(args, pinned)?;
                let doc = self
                    .store
                    .compact(&self.reading_document(&page_id, args, pinned)?)?;
                let format = string(args, "format")?;
                if has_live(&doc) {
                    require(
                        format == "json",
                        "实时 SQL 看板请从服务页面查看，支持导出 JSON 配置",
                        "LIVE_DATA_REQUIRES_RUNTIME",
                    )?;
                    return exports::export_dashboard(&self.store.root, &doc, "json");
                }
                let mut view = self.views.prepare(
                    &doc,
                    args.get("filters"),
                    args.get("tableStates"),
                    args.get("granularities"),
                )?;
                if format == "html" {
                    view["statisticalArtifacts"] =
                        statistics::statistical_artifacts(&self.store.statistical_document(&view)?);
                }
                exports::export_dashboard(&self.store.root, &view, format)
            }
            "page_view" => {
                let page_id = self.resolve_page(args, pinned)?;
                let doc = self.reading_document(&page_id, args, pinned)?;
                let evidence = args.get("includeEvidence").map_or(Ok(false), |v| {
                    v.as_bool().ok_or_else(|| {
                        Error::new("INVALID_ARGUMENT", "includeEvidence must be boolean")
                    })
                })?;
                let mode = args["responseMode"].as_str().unwrap_or(if evidence {
                    "patch"
                } else {
                    "full"
                });
                require(
                    matches!(mode, "full" | "patch") && (!evidence || mode == "patch"),
                    "Component evidence requires patch response mode",
                    "INVALID_ARGUMENT",
                )?;
                if mode == "patch" {
                    let ids = strings(args.get("componentIds"))?.unwrap_or_else(|| {
                        doc["manifest"]["components"]
                            .as_object()
                            .unwrap()
                            .keys()
                            .cloned()
                            .collect()
                    });
                    let mut seen = BTreeSet::new();
                    let ids: Vec<String> =
                        ids.into_iter().filter(|v| seen.insert(v.clone())).collect();
                    let options = args.get("includeFilterOptions").map_or(Ok(false), |v| {
                        v.as_bool().ok_or_else(|| {
                            Error::new("INVALID_ARGUMENT", "includeFilterOptions must be boolean")
                        })
                    })?;
                    let mut states = args
                        .get("tableStates")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    if self.project_root.is_some() {
                        let object = states.as_object_mut().ok_or_else(|| {
                            Error::new("INVALID_ARGUMENT", "tableStates must be an object")
                        })?;
                        for id in &ids {
                            object.entry(id.clone()).or_insert_with(
                                || json!({"pageSize":self.store.config["loading"]["pageSize"]}),
                            );
                        }
                    }
                    let doc = self.views.prepare_select(
                        &self.store.compact(&doc)?,
                        args.get("filters"),
                        Some(&states),
                        args.get("granularities"),
                        Some(&ids),
                        options,
                    )?;
                    let mut selected = doc.clone();
                    selected["manifest"]["components"] = Value::Object(
                        ids.iter()
                            .filter(|id| {
                                doc["manifest"]["components"][*id]["kind"] == "statistical"
                            })
                            .map(|id| (id.clone(), doc["manifest"]["components"][id].clone()))
                            .collect(),
                    );
                    let artifacts = statistics::statistical_artifacts(
                        &self.store.statistical_document(&selected)?,
                    );
                    let mut result = json!({"id":doc["id"],"revision":doc["revision"],"componentIds":ids,"computed":doc["computed"],"statisticalArtifacts":artifacts});
                    if has_live(&doc) {
                        result["transient"] = json!(true);
                    }
                    if evidence {
                        result["evidence"] = Value::Object(
                            ids.iter()
                                .map(|id| Ok((id.clone(), component_evidence(&doc, id)?)))
                                .collect::<Result<_>>()?,
                        );
                    }
                    result["computed"]["responseBytes"] = json!(serde_json::to_vec(&result)?.len());
                    Ok(result)
                } else {
                    Ok(json!({"document":doc}))
                }
            }
            "page_filter_options" => {
                let page_id = self.resolve_page(args, pinned)?;
                let mut doc = self
                    .store
                    .compact(&self.reading_document(&page_id, args, pinned)?)?;
                if let Some(filters) = args.get("filters") {
                    super::validation::validate_filters(&doc["manifest"], filters)?;
                    let requested = filters.as_array().unwrap();
                    let declared = doc["manifest"]["filters"].as_array_mut().unwrap();
                    for filter in declared.iter_mut() {
                        if let Some(current) = requested
                            .iter()
                            .find(|current| current["id"] == filter["id"])
                        {
                            filter["values"] = current["values"].clone();
                        } else {
                            filter["values"] = json!([]);
                        }
                    }
                    if let Some(linkage) = requested.iter().find(|filter| {
                        filter["id"] == "runtime-linkage"
                            && !declared
                                .iter()
                                .any(|saved| saved["id"] == "runtime-linkage")
                    }) {
                        declared.push(linkage.clone());
                    }
                    super::validation::validate_filters(
                        &doc["manifest"],
                        &doc["manifest"]["filters"],
                    )?;
                }
                let allowed = args
                    .get("allowedValues")
                    .map(|_| array(args, "allowedValues"))
                    .transpose()?;
                let mut result = self.views.filter_options_with_values(
                    &doc,
                    string(args, "filterId")?,
                    args["search"].as_str().unwrap_or(""),
                    unsigned(args, "offset", 0)?,
                    unsigned(args, "limit", 100)? as usize,
                    allowed,
                )?;
                if has_live(&doc) {
                    result["transient"] = json!(true);
                }
                Ok(result)
            }
            "page_data_inspect" => {
                let page_id = self.resolve_page(args, pinned)?;
                let doc = self.store.compact(&self.document(&page_id, pinned)?)?;
                let refs = &doc["snapshot"]["datasetRefs"];
                let mut shared: BTreeMap<String, Vec<String>> = BTreeMap::new();
                for (key, reference) in refs.as_object().into_iter().flatten() {
                    shared
                        .entry(string(reference, "version")?.into())
                        .or_default()
                        .push(key.clone());
                }
                Ok(json!({
                    "pageId": page_id,
                    "datasets": refs,
                    "componentData": doc["snapshot"]["componentDataRefs"],
                    "sharedVersions": shared.values().filter(|v| v.len() > 1).collect::<Vec<_>>(),
                    "configBytes": super::serialization::python_json(&doc, false, true)?.len(),
                    "dataFileBytes": self.store.data.path.as_ref().and_then(|p| fs::metadata(p).ok()).map_or(0, |m| m.len())
                }))
            }
            "dataset_preview" => {
                contract::validate_args(tool, args)?;
                dataset_authoring::preview(self, args, pinned)
            }
            "component_data" => {
                let page_id = self.resolve_page(args, pinned)?;
                self.component_data(&page_id, args, pinned)
            }
            "dataset_export" => {
                let page_id = self.resolve_page(args, pinned)?;
                self.dataset_export(&page_id, args, pinned)
            }
            "page_saved_queries" | "page_save_query" => {
                contract::validate_args(tool, args)?;
                let page_id = self.resolve_page(args, pinned)?;
                self.document(&page_id, pinned)?;
                let save = tool == "page_save_query";
                if save {
                    require(
                        !string(args, "name")?.trim().is_empty(),
                        "请输入查询名称。",
                        "INVALID_ARGUMENT",
                    )?;
                }
                self.store.saved_queries(&page_id, args, save)
            }
            "page_annotations" => {
                let page_id = self.resolve_page(args, pinned)?;
                self.annotations(&page_id, args)
            }
            "page_preview" => {
                assets::require_preview()?;
                let page_id = self.resolve_page(args, pinned)?;
                let mut doc = if let Some(doc) = pinned {
                    doc.clone()
                } else {
                    self.store.get(&page_id, false)?
                };
                if let Ok(manifest) = self.store.manifest() {
                    doc["dashboardId"] = json!(manifest.dashboard_id);
                    doc["pages"] = json!(manifest.pages);
                    doc["defaultPage"] = json!(manifest.default_page);
                }
                Ok(json!({"pageId": page_id, "document": doc}))
            }
            "page_get" => {
                let page_id = self.resolve_page(args, pinned)?;
                let doc = if let Some(doc) = pinned {
                    doc.clone()
                } else {
                    self.store.get(&page_id, args["dataMode"] == "snapshot")?
                };
                Ok(json!({"pageId": page_id, "document": doc}))
            }
            "page_validate" => {
                let doc = if let Some(supplied) = args.get("document") {
                    supplied.clone()
                } else {
                    let page_id = self.resolve_page(args, pinned)?;
                    self.document(&page_id, pinned)?
                };
                model::validate(&doc)?;
                Ok(json!({"valid": true}))
            }
            "query_inspect" | "semantic_inspect" => {
                let page_id = self.resolve_page(args, pinned)?;
                let doc = self.reading_document(&page_id, args, pinned)?;
                let id = string(args, "componentId")?;
                let info = component_evidence(&doc, id)?;
                if tool == "query_inspect" {
                    Ok(
                        json!({"source":info["source"],"snapshotUpdatedAt":info["snapshotUpdatedAt"],"filters":info["filters"],"localVersion":info["localVersion"],"note":"Interactive filters use the collected data."}),
                    )
                } else {
                    let c = &doc["manifest"]["components"][id];
                    Ok(
                        json!({"metrics":info["metrics"],"dataset":info["dataset"],"originalPresentation":c["config"]["presentation"],"originalExplanation":c["config"]["explanation"],"statisticalAnalysis":c["analysis"],"certified":false}),
                    )
                }
            }
            "legacy_render" => {
                let page_id = self.resolve_page(args, pinned)?;
                let mut doc = self.document(&page_id, pinned)?;
                let id = string(args, "componentId")?;
                let component = &doc["manifest"]["components"][id];
                require(
                    component["kind"] == "legacy",
                    "Original component not found",
                    "INVALID_DOCUMENT",
                )?;
                let live = live_ids(&doc);
                require(
                    !component["datasetId"]
                        .as_str()
                        .is_some_and(|v| live.contains(v)),
                    "实时 SQL 图表请从服务页面查看",
                    "LIVE_DATA_REQUIRES_RUNTIME",
                )?;
                if !live.is_empty() {
                    for ds in live {
                        doc["manifest"]["datasets"]
                            .as_object_mut()
                            .unwrap()
                            .remove(&ds);
                    }
                    doc = self.views.prepare_select(
                        &self.store.compact(&doc)?,
                        None,
                        None,
                        None,
                        Some(&[id.to_owned()]),
                        false,
                    )?;
                } else if doc["snapshot"]["datasetRefs"]
                    .as_object()
                    .is_some_and(|m| !m.is_empty())
                {
                    doc = self
                        .views
                        .prepare(&self.store.compact(&doc)?, None, None, None)?;
                }
                Ok(
                    json!({"html":assets::export_component(&doc,id)?,"scope":"component","componentId":id}),
                )
            }
            "dataset_import" => {
                let page_id = self.resolve_page(args, None)?;
                self.import_dataset(tool, &page_id, args)
            }
            _ => Err(
                Error::new("UNKNOWN_TOOL", format!("Unsupported tool: {tool}")).with_status(404),
            ),
        }
    }
    fn project_required(&self) -> Result<()> {
        require(
            self.project_root.is_some(),
            "Project required",
            "PROJECT_REQUIRED",
        )
    }
    fn import_dataset(&self, tool: &str, board: &str, args: &Value) -> Result<Value> {
        contract::validate_args(tool, args)?;
        let ds = string(args, "datasetId")?;
        model::check_identifier(ds)?;
        let doc = self.store.get(board, false)?;
        let expected = integer(args, "expectedRevision")?;
        require(
            doc["revision"] == expected,
            "Reload before importing data",
            "REVISION_CONFLICT",
        )?;
        let (rows, fields) = dataset_authoring::parse_input(args)?;
        let source_id = dataset_authoring::source_id("import", ds)?;
        let mut operations = vec![
            json!({"op":"put_source","id":source_id,"value":{"kind":"file","name":args["name"].as_str().unwrap_or(ds),"verification":"supplied"}}),
            json!({"op":"put_dataset","id":ds,"meta":{"fields":fields,"sourceId":source_id},"rows":rows}),
        ];
        for (key, field) in fields.as_object().unwrap() {
            let identity = Uuid::new_v5(&Uuid::NAMESPACE_URL, format!("{ds}:{key}").as_bytes())
                .simple()
                .to_string();
            let id = format!("metric-{}", &identity[..20]);
            if field["type"] == "number" && doc["manifest"]["metrics"].get(&id).is_none() {
                operations.push(json!({"op":"put_metric","id":id,"value":{"datasetId":ds,"field":key,"aggregation":"sum","label":key,"unit":"","definition":format!("业务定义待确认：字段「{key}」的业务对象、记录粒度、纳入与排除条件尚未说明。当前配置仅对该字段求和。"),"status":"unverified"}}));
            }
        }
        let updated = self.store.mutate(board, expected, &operations)?;
        Ok(
            json!({"semanticChanges":semantic_diff(&doc,&updated),"pageId":board,"document":updated}),
        )
    }
    fn component_data(&self, board: &str, args: &Value, pinned: Option<&Value>) -> Result<Value> {
        let doc = self
            .store
            .compact(&self.reading_document(board, args, pinned)?)?;
        let key = string(args, "componentId")?;
        let component = doc["manifest"]["components"]
            .get(key)
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Component not found"))?;
        let ds = component["datasetId"]
            .as_str()
            .or(component["binding"]["datasetId"].as_str());
        let filters = active_filters(&doc, args, Some(key), ds)?;
        let offset = unsigned(args, "offset", 0)?;
        let limit = unsigned(args, "limit", 1000)?;
        require(
            (1..=1000).contains(&limit),
            "Invalid data range",
            "INVALID_ARGUMENT",
        )?;
        let search = args["search"].as_str().unwrap_or("");
        require(
            search.chars().count() <= 1000,
            "Table search must contain at most 1000 characters",
            "INVALID_ARGUMENT",
        )?;
        let (data, reference) = {
            let reference = ds
                .and_then(|id| doc["snapshot"]["datasetRefs"].get(id))
                .or_else(|| doc["snapshot"]["componentDataRefs"].get(key))
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Component has no row dataset"))?;
            (self.store.data.clone(), reference.clone())
        };
        if component["kind"] == "pivot" {
            return super::pivot::compute(&data, &reference, &doc["manifest"], component, &filters);
        }
        let result = data.rows(
            &reference,
            &filters,
            None,
            array(args, "sort")?,
            offset,
            limit as usize,
            search,
        )?;
        Ok(result)
    }
    fn dataset_export(&self, board: &str, args: &Value, pinned: Option<&Value>) -> Result<Value> {
        let doc = self
            .store
            .compact(&self.reading_document(board, args, pinned)?)?;
        let key = args["componentId"].as_str();
        let component = key.and_then(|key| doc["manifest"]["components"].get(key));
        let ds = component
            .and_then(|c| c["datasetId"].as_str())
            .or(args["datasetId"].as_str());
        let filters = active_filters(&doc, args, key, ds)?;
        let mut presentation = component
            .map(|c| c["presentation"].clone())
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        if let Some(config) = component.and_then(|c| c["config"].as_object()) {
            presentation.as_object_mut().unwrap().extend(config.clone());
        }
        let groups = strings(presentation.get("groupBy"))?;
        let sums = strings(presentation.get("sumFields"))?;
        let mut columns = strings(args.get("columns"))?;
        if groups.as_ref().is_some_and(|v| !v.is_empty()) && columns.is_none() {
            columns = Some(
                array(&presentation, "columns")?
                    .iter()
                    .map(|c| string(c, "key").map(String::from))
                    .collect::<Result<_>>()?,
            );
        }
        let (data, reference) = {
            let reference = ds
                .and_then(|id| doc["snapshot"]["datasetRefs"].get(id))
                .or_else(|| key.and_then(|k| doc["snapshot"]["componentDataRefs"].get(k)))
                .ok_or_else(|| {
                    Error::new(
                        "INVALID_ARGUMENT",
                        "Choose an existing dataset or table component",
                    )
                })?;
            (self.store.data.clone(), reference.clone())
        };
        let sort = array(args, "sort")?;
        let id = Uuid::new_v4().simple().to_string();
        let directory = self.store.root.join("exports").join(&id);
        let path = directory.join(format!("{board}.csv"));
        let result = (|| -> Result<Value> {
            exports::private_directory(&directory)?;
            let exported = if let Some(component) = component.filter(|c| c["kind"] == "pivot") {
                let result = super::pivot::compute(
                    &data,
                    &reference,
                    &doc["manifest"],
                    component,
                    &filters,
                )?;
                super::pivot::export_csv(&result, &path)?
            } else {
                data.export_csv(
                    &reference,
                    Some(&path),
                    &filters,
                    columns.as_deref(),
                    sort,
                    args["search"].as_str().unwrap_or(""),
                    groups.as_deref(),
                    sums.as_deref(),
                    presentation.get("calculatedColumns"),
                )?
            };
            exports::private_file(&path)?;
            Ok(exported)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&directory);
        }
        let mut exported = result?;
        exported["filename"] = json!(format!("{board}.csv"));
        exported["format"] = json!("csv");
        exported["mimeType"] = json!("text/csv");
        exported["id"] = json!(id);
        Ok(json!({"export":exported}))
    }
    fn annotations(&self, page_id: &str, args: &Value) -> Result<Value> {
        let targets = args.get("includeTargets").map_or(Ok(true), |v| {
            v.as_bool()
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "includeTargets must be a boolean"))
        })?;
        let origin_filter = args.get("origin").and_then(Value::as_str);
        let state = self.store.annotation_state(page_id, origin_filter)?;
        let doc = self.store.get(page_id, false)?;
        let notes = state["annotations"].as_array().cloned().unwrap_or_default();
        let mut result = json!({
            "pageId": page_id,
            "title": doc["title"],
            "revision": doc["revision"],
            "annotations": notes,
            "history": state["history"],
            "count": notes.len(),
            "independentSave": true
        });
        if !targets {
            return Ok(result);
        }
        let mut resolutions = Map::new();
        for note in notes {
            let component = note["componentId"].as_str();
            let scope = note["anchor"]["scope"]
                .as_str()
                .unwrap_or(if component.is_some() {
                    "component"
                } else {
                    "page"
                });
            let mut target = json!({"scope":scope});
            if let Some(id) = component {
                target["sourcePath"] = json!(format!("manifest.components.{id}"));
                if let Some(components) = doc["manifest"]["components"].as_object() {
                    let c = components.get(id);
                    target["componentExists"] = json!(c.is_some());
                    if let Some(c) = c {
                        target["title"] = json!(c["title"].as_str().unwrap_or(""));
                        target["kind"] = c["kind"].clone();
                    }
                }
            } else {
                target["sourcePath"] = json!(if matches!(
                    doc["viewMode"].as_str(),
                    Some("report" | "filtered-report")
                ) {
                    "manifest.report.markdown"
                } else {
                    "manifest"
                });
            }
            resolutions.insert(string(&note, "id")?.into(), target);
        }
        result["targets"] = resolutions.into();
        result["targetsResolved"] = json!(doc["manifest"]["components"].is_object());
        Ok(result)
    }
}

pub fn component_evidence(doc: &Value, id: &str) -> Result<Value> {
    let manifest = &doc["manifest"];
    let snapshot = &doc["snapshot"];
    let component = manifest["components"]
        .get(id)
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Component not found"))?;
    let ds = component["datasetId"].as_str().unwrap_or("");
    let dataset = manifest["datasets"]
        .get(ds)
        .cloned()
        .unwrap_or_else(|| json!({}));
    let source = dataset["sourceId"]
        .as_str()
        .or(component["sourceId"].as_str())
        .unwrap_or("");
    let metrics: Map<String, Value> = array(component, "measures")?
        .iter()
        .filter_map(Value::as_str)
        .map(|id| (id.into(), manifest["metrics"][id].clone()))
        .collect();
    Ok(
        json!({"metrics":metrics,"source":manifest["sources"][source],"dataset":dataset,"snapshotUpdatedAt":snapshot["updatedAt"],"localVersion":snapshot["datasetRefs"].get(ds).or_else(||snapshot["componentDataRefs"].get(id)),"filters":array(manifest,"filters")?.iter().filter(|f|f["componentIds"].as_array().is_some_and(|v|v.iter().any(|v|v==id))).collect::<Vec<_>>(),"certified":false}),
    )
}
fn active_filters(
    doc: &Value,
    args: &Value,
    key: Option<&str>,
    dataset: Option<&str>,
) -> Result<Vec<Value>> {
    let filters = args.get("filters").unwrap_or(&doc["manifest"]["filters"]);
    let checked = model::apply_operations(doc, &[json!({"op":"set_filters","value":filters})])?;
    let bound = array(&checked["manifest"], "filters")?.iter().filter(|f| {
        f["componentIds"].as_array().is_some_and(|ids| {
            ids.iter().filter_map(Value::as_str).any(|id| match key {
                Some(key) => id == key,
                None => doc["manifest"]["components"][id]["datasetId"].as_str() == dataset,
            })
        })
    });
    if let Some(filter) = bound.clone().find(|f| model::required_filter_is_empty(f)) {
        let label = filter["label"]
            .as_str()
            .or(filter["id"].as_str())
            .unwrap_or("");
        return Err(Error::new(
            "FILTER_REQUIRED",
            format!("请先选择筛选条件：{label}"),
        ));
    }
    Ok(bound
        .filter(|f| f["values"].as_array().is_some_and(|v| !v.is_empty()))
        .cloned()
        .collect())
}
pub use super::store::semantic_diff;

pub(super) fn compact_records(result: &mut Value) {
    let computed = if result.get("computed").is_some() {
        result.get_mut("computed")
    } else {
        result
            .get_mut("document")
            .and_then(|doc| doc.get_mut("computed"))
    };
    let Some(components) = computed
        .and_then(|value| value.get_mut("components"))
        .and_then(Value::as_object_mut)
    else {
        return;
    };
    for component in components.values_mut() {
        let Some(data) = component.get_mut("data") else {
            continue;
        };
        let Some(records) = data.get("records").and_then(Value::as_array) else {
            continue;
        };
        if records.len() < 20 {
            continue;
        }
        let Some(first) = records[0]["values"].as_object() else {
            continue;
        };
        let keys = first.keys().cloned().collect::<Vec<_>>();
        if !records.iter().all(|row| {
            row.as_object().is_some_and(|r| {
                r.len() == 3
                    && r.contains_key("category")
                    && r.contains_key("series")
                    && r.contains_key("values")
            }) && row["values"]
                .as_object()
                .is_some_and(|v| v.keys().eq(keys.iter()))
        }) {
            continue;
        }
        let rows: Vec<Vec<Value>> = records
            .iter()
            .map(|row| {
                let mut cells = vec![row["category"].clone(), row["series"].clone()];
                cells.extend(keys.iter().map(|key| row["values"][key].clone()));
                cells
            })
            .collect();
        data["packedRecords"] = json!({"keys":keys,"rows":rows});
        data.as_object_mut().unwrap().remove("records");
    }
}
