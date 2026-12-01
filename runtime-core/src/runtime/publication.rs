//! Portable input for the single-current publication service and the author's MCP tools.
use super::{
    error::{require, Error, Result},
    model,
    publication_collector::CollectorSpec,
    service::{has_live, integer, string, Service},
    statistics,
};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    io::Read,
    path::{Component, Path},
    time::Duration,
};
use uuid::Uuid;

pub const MARKER: &str = ".charts-publication";
pub const MAX_BODY: usize = 256 * 1024 * 1024;

pub fn check_draft_path(path: &Path) -> Result<()> {
    let resolved = super::server::absolute_path(path)?;
    require(
        !resolved.ancestors().any(|p| p.join(MARKER).exists()),
        "正式发布区不能用作草稿或运行目录",
        "PUBLICATION_READ_ONLY",
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DraftConfig {
    product: Option<String>,
    #[serde(default)]
    files: Vec<String>,
    collector: Option<CollectorSpec>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bundle {
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub product: String,
    pub document: Value,
    pub files: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub executable_files: BTreeSet<String>,
    pub collector: Option<CollectorSpec>,
}

impl Bundle {
    pub fn key(&self) -> Result<String> {
        publication_key(&self.origin, string(&self.document, "id")?)
    }
    pub fn token(&self) -> Result<String> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }
}

fn publication_key(origin: &str, board: &str) -> Result<String> {
    let origin = Uuid::parse_str(origin)
        .map_err(|_| Error::new("INVALID_PROJECT", "Invalid publication origin"))?;
    Ok(format!("board-{}", Uuid::new_v5(&origin, board.as_bytes())))
}

fn project(service: &Service) -> Result<&Path> {
    service
        .project_root
        .as_deref()
        .ok_or_else(|| Error::new("PROJECT_REQUIRED", "请选择原项目"))
}

fn open_project_file(root: &Path, name: &str) -> Result<fs::File> {
    let relative = Path::new(name);
    require(
        relative
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
            && !name.is_empty(),
        "发布文件必须使用项目内相对路径",
        "INVALID_PATH",
    )?;
    let file = root.join(relative).canonicalize()?;
    require(
        file.starts_with(root) && file.is_file(),
        "发布文件超出声明目录",
        "INVALID_PATH",
    )?;
    Ok(fs::File::open(file)?)
}

fn draft_config(root: &Path, board: &str) -> Result<(std::path::PathBuf, DraftConfig)> {
    let folder = root.join("publication").join(board);
    let config: DraftConfig = if folder.exists() {
        require(
            folder.canonicalize()?.starts_with(root),
            "采集目录超出项目",
            "INVALID_PATH",
        )?;
        serde_json::from_reader(open_project_file(&folder, "publication.json")?)?
    } else {
        DraftConfig::default()
    };
    Ok((folder, config))
}

fn prepare(service: &Service, args: &Value) -> Result<Bundle> {
    let root = project(service)?;
    let board = string(args, "dashboardId")?;
    model::check_identifier(board)?;
    let doc = service.store.get(board, false)?;
    require(
        doc["revision"] == integer(args, "expectedRevision")?,
        "草稿已变更，请重新预览",
        "REVISION_CONFLICT",
    )?;
    require(
        !has_live(&doc),
        "请先在原项目准备固定数据再发布",
        "SNAPSHOT_REQUIRED",
    )?;
    check_dashboard(service, &doc)?;
    let (folder, config) = draft_config(root, board)?;
    let mut files = BTreeMap::new();
    #[cfg(unix)]
    let mut executable_files = BTreeSet::new();
    #[cfg(not(unix))]
    let executable_files = BTreeSet::new();
    for name in config.files {
        let mut file = open_project_file(&folder, &name)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if file.metadata()?.permissions().mode() & 0o111 != 0 {
                executable_files.insert(name.clone());
            }
        }
        let mut content = String::new();
        file.read_to_string(&mut content)?;
        require(
            files.insert(name, content).is_none(),
            "发布文件声明重复",
            "INVALID_ARGUMENT",
        )?;
    }
    if let Some(collector) = &config.collector {
        require(
            files.contains_key(&collector.entry),
            "请在 files 中声明采集入口",
            "INVALID_COLLECTOR",
        )?;
    }
    let db = service.store.connect()?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS publication_origin(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL)")?;
    db.execute(
        "INSERT OR IGNORE INTO publication_origin VALUES(1,?)",
        [Uuid::new_v4().to_string()],
    )?;
    let origin: String = db.query_row("SELECT id FROM publication_origin", [], |r| r.get(0))?;
    let mut document = service.store.embed_publication_rows(&doc)?;
    // An author's revision is used for optimistic editing only. A deployment has no history.
    document["revision"] = json!(1);
    if let Some(manifest) = document["manifest"].as_object_mut() {
        manifest.remove("annotations");
    }
    Ok(Bundle {
        origin,
        project_name: Some(service.project_name.clone()),
        product: config
            .product
            .unwrap_or_else(|| service.project_name.clone()),
        document,
        files,
        executable_files,
        collector: config.collector,
    })
}

pub fn check_dashboard(service: &Service, doc: &Value) -> Result<()> {
    let report = service.doctor(doc, "full", false)?;
    require(
        report["passed"] == true,
        format!("发布检查失败：{}", report["checks"]),
        "DOCTOR_FAILED",
    )
}

/// Use the same self-contained reader input in preview and in the online page.
pub fn reader_document(service: &Service, bundle: &Bundle, compact: &Value) -> Result<Value> {
    let doc = &bundle.document;
    let mut manifest = doc["manifest"].clone();
    let fields = manifest
        .as_object_mut()
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Missing manifest"))?;
    for key in ["sources", "queries", "annotations"] {
        fields.remove(key);
    }
    let mut artifacts =
        statistics::statistical_artifacts(&service.store.statistical_document(compact)?);
    for value in artifacts
        .as_object_mut()
        .into_iter()
        .flat_map(|items| items.values_mut())
    {
        if let Some(value) = value.as_object_mut() {
            value.remove("provenance");
        }
    }
    let view = service.views.prepare(compact, None, None, None)?;
    Ok(
        json!({"schemaVersion":2,"revision":1,"id":doc["id"],"manifest":manifest,
        "snapshot":{"datasets":doc["snapshot"]["datasets"],"updatedAt":doc["snapshot"]["updatedAt"],"status":doc["snapshot"]["status"]},
        "computed":view["computed"],"statisticalArtifacts":artifacts}),
    )
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Targets {
    default_workspace: Option<String>,
    workspaces: BTreeMap<String, Target>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Target {
    url: String,
    token_env: String,
}

impl Targets {
    fn load(service: &Service) -> Result<Self> {
        let mut settings: Self = match env::var_os("CHARTS_PUBLICATION_TARGETS") {
            Some(file) => serde_json::from_slice(&fs::read(file)?)?,
            None => Self::default(),
        };
        if let Some(root) = &service.project_root {
            let config: Value =
                serde_json::from_slice(&fs::read(root.join("charts-project.json"))?)?;
            if let Some(name) = config
                .pointer("/publication/targetWorkspace")
                .and_then(Value::as_str)
            {
                settings.default_workspace = Some(name.to_owned());
            }
        }
        settings.validate()?;
        Ok(settings)
    }
    fn validate(&self) -> Result<()> {
        for (name, target) in &self.workspaces {
            model::check_identifier(name)?;
            validate_workspace_url(&target.url)?;
        }
        if let Some(name) = &self.default_workspace {
            require(
                self.workspaces.contains_key(name),
                "默认发布工作区未配置",
                "INVALID_CONFIG",
            )?;
        }
        Ok(())
    }
    fn select(&self, name: Option<&str>) -> Result<(&str, &Target)> {
        let name = name
            .or(self.default_workspace.as_deref())
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "请选择目标工作区"))?;
        self.workspaces
            .get_key_value(name)
            .map(|(k, v)| (k.as_str(), v))
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "未知的发布工作区"))
    }
}
pub(super) fn validate_workspace_url(address: &str) -> Result<()> {
    super::local_shares::validate_service_url(address).map_err(|_| {
        Error::new(
            "INVALID_CONFIG",
            "工作区地址须使用 HTTPS，本机回环地址可以使用 HTTP",
        )
    })
}

impl Target {
    fn request(&self, method: reqwest::Method, path: &str, body: Option<Vec<u8>>) -> Result<Value> {
        let token = env::var(&self.token_env)
            .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "工作区凭据未配置"))?;
        let client = Client::builder()
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "无法初始化工作区客户端"))?;
        let mut request = client
            .request(
                method,
                format!("{}/api/{path}", self.url.trim_end_matches('/')),
            )
            .bearer_auth(token);
        if let Some(bundle) = body {
            request = request
                .header(reqwest::header::CONTENT_TYPE, "application/json")
                .body(bundle);
        }
        let response = request
            .send()
            .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "无法连接发布工作区"))?;
        let status = response.status();
        let data: Value = response
            .json()
            .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "工作区响应无效"))?;
        if !status.is_success() {
            return Err(Error::new(
                data["error"]["code"]
                    .as_str()
                    .unwrap_or("PUBLICATION_FAILED"),
                data["error"]["message"]
                    .as_str()
                    .unwrap_or("发布工作区拒绝请求"),
            )
            .with_status(status.as_u16()));
        }
        Ok(data)
    }
}
pub const TOOLS: &[&str] = &[
    "workspace_targets",
    "workspace_collection_status",
    "workspace_catalog",
    "workspace_preview",
    "workspace_publish",
    "workspace_inspect",
    "workspace_collect",
    "workspace_schedule",
];

pub fn call(service: &Service, name: &str, args: &Value) -> Result<Value> {
    super::contract::validate_args(name, args)?;
    if name == "workspace_preview" || name == "workspace_publish" {
        let bundle = prepare(service, args)?;
        let token = bundle.token()?;
        if name == "workspace_preview" {
            let compact = service.store.compact(&bundle.document)?;
            return Ok(
                json!({"previewToken":token,"document":reader_document(service,&bundle,&compact)?,
                "product":bundle.product,"files":bundle.files.keys().collect::<Vec<_>>()}),
            );
        }
        require(
            args["previewToken"] == token,
            "页面、SQL、脚本或数据已变更，请重新预览",
            "PREVIEW_CHANGED",
        )?;
        let settings = Targets::load(service)?;
        let (target_name, target) = settings.select(args["targetWorkspace"].as_str())?;
        let mut result = target.request(
            reqwest::Method::PUT,
            &format!("boards/{}", bundle.key()?),
            Some(serde_json::to_vec(&bundle)?),
        )?;
        result["targetWorkspace"] = json!(target_name);
        return Ok(result);
    }
    let settings = Targets::load(service)?;
    match name {
        "workspace_collection_status" => {
            let board = string(args, "dashboardId")?;
            model::check_identifier(board)?;
            let Some(root) = &service.project_root else {
                return Ok(json!({"state":"noProject"}));
            };
            let (_, draft) = draft_config(root, board)?;
            let mut status = json!({"state":"draft","collector":draft.collector,"files":draft.files,
                "targetWorkspace":settings.default_workspace});
            let Some(name) = &settings.default_workspace else {
                return Ok(status);
            };
            let db = service.store.connect()?;
            let initialized:bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='publication_origin' AND type='table')",[],|r|r.get(0))?;
            if !initialized {
                return Ok(status);
            }
            use rusqlite::OptionalExtension;
            let origin: Option<String> = db
                .query_row(
                    "SELECT id FROM publication_origin WHERE singleton=1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(origin) = origin {
                let id = publication_key(&origin, board)?;
                match settings.workspaces[name].request(
                    reqwest::Method::GET,
                    &format!("boards/{id}/collection"),
                    None,
                ) {
                    Ok(mut info) => {
                        info["state"] = json!("published");
                        info["dashboardId"] = json!(id);
                        info["targetWorkspace"] = json!(name);
                        status = info;
                    }
                    Err(e) if e.status == 404 && e.code == "NOT_FOUND" => {}
                    Err(e) => return Err(e),
                }
            }
            Ok(status)
        }
        "workspace_targets" => {
            let workspaces: Vec<_> = settings
                .workspaces
                .iter()
                .map(|(name, target)| json!({"name":name,"url":target.url}))
                .collect();
            Ok(json!({"workspaces":workspaces,"defaultWorkspace":settings.default_workspace}))
        }
        "workspace_catalog" => {
            let mut dashboards = Vec::new();
            let mut unavailable = Vec::new();
            for (name, target) in settings.workspaces {
                match target.request(reqwest::Method::GET, "boards", None) {
                    Ok(value) => {
                        for mut item in value["dashboards"]
                            .as_array()
                            .ok_or_else(|| Error::new("INVALID_RESPONSE", "工作区目录无效"))?
                            .clone()
                        {
                            item["targetWorkspace"] = json!(name);
                            dashboards.push(item);
                        }
                    }
                    Err(_) => unavailable.push(name),
                }
            }
            Ok(json!({"dashboards":dashboards,"unavailable":unavailable}))
        }
        "workspace_collect" | "workspace_inspect" | "workspace_schedule" => {
            let (_, target) = settings.select(args["targetWorkspace"].as_str())?;
            let id = string(args, "dashboardId")?;
            model::check_identifier(id)?;
            if name == "workspace_schedule" {
                target.request(
                    reqwest::Method::PUT,
                    &format!("boards/{id}/schedule"),
                    Some(serde_json::to_vec(
                        &json!({"intervalSeconds":args["intervalSeconds"]}),
                    )?),
                )
            } else if name == "workspace_collect" {
                target.request(reqwest::Method::POST, &format!("boards/{id}/collect"), None)
            } else {
                target.request(
                    reqwest::Method::GET,
                    &format!("boards/{id}/management"),
                    None,
                )
            }
        }
        _ => Err(Error::new("UNKNOWN_TOOL", "Unknown workspace tool")),
    }
}
