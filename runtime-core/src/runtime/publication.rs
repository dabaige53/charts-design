//! Portable input for the single-current publication service and the author's MCP tools.
use super::{
    error::{require, Error, Result},
    model,
    publication_collector::CollectorSpec,
    serialization::unix_seconds,
    service::{has_live, integer, string, Service},
    statistics,
};
use flate2::Compression;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    env, fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Component, Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

pub const MARKER: &str = ".charts-publication";
pub(super) const DATABASE_PACKAGE: &str = "application/x-charts-duckdb";
pub(super) const DIRECTORY_PACKAGE: &str = "application/x-charts-dashboard-directory";
pub(super) const LOCAL_PACKAGE: &str = "application/x-charts-local-publication";
pub(super) const PACKAGE_ENTRY_HEADER: &str = "x-charts-dashboard-entry";

pub(super) fn local_publication_url(address: &str) -> bool {
    url::Url::parse(address).is_ok_and(|url| {
        url.scheme() == "http"
            && match url.host() {
                Some(url::Host::Ipv4(address)) => address.is_loopback(),
                Some(url::Host::Ipv6(address)) => address.is_loopback(),
                Some(url::Host::Domain(domain)) => domain == "localhost",
                None => false,
            }
    })
}

#[derive(Clone, Copy)]
enum PublicationEncoding {
    Json,
    Gzip,
}

impl PublicationEncoding {
    fn from_args(args: &Value) -> Self {
        if args["encoding"] == "gzip" {
            Self::Gzip
        } else {
            Self::Json
        }
    }
}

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
pub(super) struct DraftConfig {
    product: Option<String>,
    pub(super) navigation_group: Option<String>,
    #[serde(default)]
    pub(super) files: Vec<String>,
    pub(super) collector: Option<CollectorSpec>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bundle {
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    pub product: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub navigation_group: Option<String>,
    pub document: Value,
    pub files: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub executable_files: BTreeSet<String>,
    pub collector: Option<CollectorSpec>,
}

impl Bundle {
    pub(super) fn with_document(&self, document: Value) -> Self {
        Self {
            origin: self.origin.clone(),
            project_name: self.project_name.clone(),
            product: self.product.clone(),
            navigation_group: self.navigation_group.clone(),
            document,
            files: self.files.clone(),
            executable_files: self.executable_files.clone(),
            collector: self.collector.clone(),
        }
    }

    pub fn key(&self) -> Result<String> {
        publication_key(&self.origin, string(&self.document, "id")?)
    }
    pub fn token(&self) -> Result<String> {
        Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(self)?)))
    }

    fn checklist(&self) -> Result<Value> {
        let id = string(&self.document, "id")?;
        let manifest = &self.document["manifest"];
        let datasets: Vec<_> = self.document["snapshot"]["datasetRefs"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(id, reference)| {
                json!({"id":id,"rowCount":reference["rowCount"],
                    "fieldCount":manifest["datasets"][id]["fields"].as_object().map_or(0, |fields| fields.len())})
            })
            .collect();
        let mut summary = json!({
            "title":manifest["title"],
            "componentCount":manifest["components"].as_object().map_or(0, |components| components.len()),
            "datasets":datasets,
            "files":self.files.keys().map(|name| format!("publication/{id}/{name}")).collect::<Vec<_>>(),
            "collector":self.collector,
        });
        if let Some(group) = &self.navigation_group {
            summary["navigationGroup"] = json!(group);
        }
        Ok(summary)
    }
}

pub(super) fn batch_keys(bundles: &[Bundle]) -> Result<Vec<String>> {
    require(
        bundles.len() >= 2,
        "批量发布至少选择两张看板",
        "INVALID_ARGUMENT",
    )?;
    group_keys(bundles)
}

pub(super) fn group_keys(bundles: &[Bundle]) -> Result<Vec<String>> {
    require(!bundles.is_empty(), "请提供发布页面", "INVALID_ARGUMENT")?;
    let first = &bundles[0];
    require(
        first.navigation_group.is_some()
            && bundles.iter().all(|bundle| {
                bundle.origin == first.origin && bundle.navigation_group == first.navigation_group
            }),
        "批量发布的看板必须属于同一原项目和 navigationGroup",
        "INVALID_ARGUMENT",
    )?;
    let keys = bundles
        .iter()
        .map(Bundle::key)
        .collect::<Result<Vec<_>>>()?;
    require(
        keys.iter().collect::<BTreeSet<_>>().len() == keys.len(),
        "批量发布不能重复选择同一张看板",
        "INVALID_ARGUMENT",
    )?;
    Ok(keys)
}

pub(super) fn publication_key(origin: &str, board: &str) -> Result<String> {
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
    Ok(fs::File::open(resolve_project_file(root, name)?)?)
}

pub(super) fn resolve_project_file(root: &Path, name: &str) -> Result<std::path::PathBuf> {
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
    Ok(file)
}

pub(super) fn draft_config(root: &Path, board: &str) -> Result<(std::path::PathBuf, DraftConfig)> {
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
    if let Some(spec) = &config.collector {
        if let Some(schedule) = spec.schedule()? {
            schedule.next_due(unix_seconds())?;
        }
    }
    Ok((folder, config))
}

fn prepare(service: &Service, args: &Value) -> Result<Bundle> {
    project(service)?;
    let board = string(args, "dashboardId")?;
    model::check_identifier(board)?;
    let doc = service.store.get(board, false)?;
    require(
        doc["revision"] == integer(args, "expectedRevision")?,
        "草稿已变更，请重新预览",
        "REVISION_CONFLICT",
    )?;
    if has_live(&doc) {
        super::live_data::check_sources(&doc)?;
    }
    let directory = service
        .store
        .dashboard_package(board, Some(integer(&doc, "revision")?))?;
    let page_service = directory
        .as_deref()
        .map(|path| service.for_dashboard_package(path, &doc))
        .transpose()?;
    let page_service = page_service.as_ref().unwrap_or(service);
    check_dashboard(page_service, &doc)?;
    let package = directory
        .as_deref()
        .map(super::dashboard_package::load)
        .transpose()?;
    let db = service.store.connect()?;
    let origin = ensure_origin(&db)?;
    let mut document = page_service.store.compact(&doc)?;
    document["manifest"]
        .as_object_mut()
        .unwrap()
        .remove("annotations");
    author_bundle(
        project(service)?,
        &service.project_name,
        origin,
        document,
        package,
    )
}

pub(super) fn ensure_origin(db: &rusqlite::Connection) -> Result<String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS publication_origin(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL)")?;
    db.execute(
        "INSERT OR IGNORE INTO publication_origin VALUES(1,?)",
        [Uuid::new_v4().to_string()],
    )?;
    Ok(db.query_row("SELECT id FROM publication_origin", [], |r| r.get(0))?)
}

pub(super) fn author_bundle(
    root: &Path,
    project_name: &str,
    origin: String,
    document: Value,
    previous: Option<Bundle>,
) -> Result<Bundle> {
    let board = string(&document, "id")?;
    let (folder, config) = draft_config(root, board)?;
    if !folder.is_dir() {
        if let Some(previous) = previous {
            return Ok(previous.with_document(document));
        }
    }
    if let Some(group) = &config.navigation_group {
        model::check_identifier(group)?;
    }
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
    Ok(Bundle {
        origin,
        project_name: Some(project_name.to_owned()),
        product: config.product.unwrap_or_else(|| project_name.to_owned()),
        navigation_group: config.navigation_group,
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

/// Use the same reader configuration in preview and on the published page.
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
    let mut page = json!({"schemaVersion":2,"revision":compact["revision"],"id":doc["id"],"manifest":manifest,
        "snapshot":{"updatedAt":doc["snapshot"]["updatedAt"],"status":doc["snapshot"]["status"]},
        "statisticalArtifacts":artifacts});
    page["progressive"] = json!(true);
    page["dataVersion"] = json!(super::doctor::data_version(compact)?);
    for (_, component) in page["manifest"]["components"]
        .as_object_mut()
        .into_iter()
        .flatten()
    {
        if component["kind"] == "legacy" && component["family"] == "table" {
            if let Some(config) = component["config"].as_object_mut() {
                config.remove("rows");
                config.remove("rowsRef");
            }
        }
    }
    Ok(page)
}

fn draft_reader_document(service: &Service, bundle: &Bundle) -> Result<Value> {
    let doc = &bundle.document;
    let directory = service
        .store
        .dashboard_package(string(doc, "id")?, Some(integer(doc, "revision")?))?;
    let scoped = directory
        .as_deref()
        .map(|path| service.for_dashboard_package(path, doc))
        .transpose()?;
    reader_document(scoped.as_ref().unwrap_or(service), bundle, doc)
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
    token_env: Option<String>,
    token: Option<String>,
    #[serde(default)]
    whole_dashboard: bool,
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
            require(
                target.token.is_some() != target.token_env.is_some(),
                "工作区必须配置 token 或 tokenEnv 中的一项",
                "INVALID_CONFIG",
            )?;
            if let Some(token) = &target.token {
                require(
                    token.len() >= 24,
                    "工作区令牌至少需要 24 个字符",
                    "INVALID_CONFIG",
                )?;
            }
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
    let invalid = || {
        Error::new(
            "INVALID_CONFIG",
            "工作区地址须使用 HTTPS，本机回环地址和局域网私有 IPv4 地址可以使用 HTTP",
        )
    };
    let address = url::Url::parse(address).map_err(|_| invalid())?;
    let private_ipv4 = matches!(address.host(), Some(url::Host::Ipv4(ip)) if ip.is_private());
    if address.host().is_some()
        && address.username().is_empty()
        && address.password().is_none()
        && address.query().is_none()
        && address.fragment().is_none()
        && (address.scheme() == "https"
            || address.scheme() == "http"
                && (private_ipv4 || local_publication_url(address.as_str())))
    {
        Ok(())
    } else {
        Err(invalid())
    }
}

struct PackageSource<'a> {
    directory: &'a Path,
    copy_as_is: bool,
}

impl Target {
    fn request(&self, method: reqwest::Method, path: &str, body: Option<Vec<u8>>) -> Result<Value> {
        self.request_encoded(
            method,
            path,
            body.map(Into::into),
            "application/json",
            PublicationEncoding::Json,
            false,
        )
    }

    fn publish(
        &self,
        service: &Service,
        path: &str,
        bundles: &[Bundle],
        encoding: PublicationEncoding,
        source_package: Option<PackageSource<'_>>,
    ) -> Result<Value> {
        let package_entry = source_package.is_some() && path == "dashboard";
        let id = Uuid::new_v4().simple().to_string();
        let mut temporary = tempfile::Builder::new();
        temporary.prefix(&id).rand_bytes(0);
        let mut local = None;
        if local_publication_url(&self.url) {
            match self.request(reqwest::Method::GET, "publication-inbox", None) {
                Ok(configuration) => {
                    let inbox = Path::new(string(&configuration, "directory")?);
                    match temporary.tempdir_in(inbox) {
                        Ok(directory) => {
                            local = Some((directory, configuration["formatVersion"] == 1))
                        }
                        // A loopback tunnel can point to another machine.
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => return Err(error.into()),
                    }
                }
                Err(error) if error.status == 404 && error.code == "NOT_FOUND" => {}
                Err(error) => return Err(error),
            }
        }
        let mut snapshots = BTreeMap::new();
        for bundle in bundles {
            let page = string(&bundle.document, "id")?;
            let revision = integer(&bundle.document, "revision")?;
            if let Some(package) = &source_package {
                snapshots.insert(
                    page.to_owned(),
                    super::dashboard_package::page_directory(package.directory, page)?,
                );
            } else if let Some(source) = service.store.dashboard_package(page, Some(revision))? {
                let stored = super::dashboard_package::load(&source)?;
                if publication_tables(std::slice::from_ref(&stored))?
                    == publication_tables(std::slice::from_ref(bundle))?
                {
                    snapshots.insert(page.to_owned(), source);
                }
            }
        }
        if let Some((directory, true)) = &local {
            let package_names =
                if let Some(package) = source_package.filter(|source| source.copy_as_is) {
                    let source = if path == "dashboard" {
                        package.directory
                    } else {
                        snapshots.values().next().expect("selected package page")
                    };
                    super::dashboard_package::copy(source, &directory.path().join("0"))?;
                    vec!["0".to_owned()]
                } else if path == "dashboard" {
                    super::dashboard_package::write_group_with_snapshots(
                        &directory.path().join("0"),
                        bundles,
                        &service.store.data,
                        &snapshots,
                    )?;
                    vec!["0".to_owned()]
                } else {
                    let mut names = Vec::with_capacity(bundles.len());
                    for (index, bundle) in bundles.iter().enumerate() {
                        let name = index.to_string();
                        let destination = directory.path().join(&name);
                        let source = snapshots.get(string(&bundle.document, "id")?);
                        if let Some(source) = source {
                            let stored = super::dashboard_package::load(source)?;
                            if super::serialization::equivalent_json(
                                &serde_json::to_value(stored)?,
                                &serde_json::to_value(bundle)?,
                            ) {
                                super::dashboard_package::copy(source, &destination)?;
                                names.push(name);
                                continue;
                            }
                        }
                        super::dashboard_package::write_with_snapshot(
                            &destination,
                            bundle,
                            &service.store.data,
                            source.map(|path| path.as_path()),
                        )?;
                        names.push(name);
                    }
                    names
                };
            return self.request_encoded(
                reqwest::Method::PUT,
                path,
                Some(serde_json::to_vec(&json!({"entry":id,"packages":package_names}))?.into()),
                DIRECTORY_PACKAGE,
                PublicationEncoding::Json,
                package_entry,
            );
        }
        let staged_locally = local.is_some();
        let directory = match local {
            Some((directory, _)) => directory,
            None => temporary.tempdir_in(&service.store.runtime_root)?,
        };
        let database = directory.path().join("publication.duckdb");
        let references = publication_tables(bundles)?;
        let legacy = service
            .store
            .data
            .root
            .as_ref()
            .map(|path| path.join("data.duckdb"));
        let data = super::data::LocalData::temporary_query_store(&service.store.runtime_root)?;
        let mut mounted = BTreeSet::new();
        for bundle in bundles {
            let tables = publication_tables(std::slice::from_ref(bundle))?
                .into_keys()
                .filter(|table| mounted.insert(table.clone()))
                .collect::<BTreeSet<_>>();
            if tables.is_empty() {
                continue;
            }
            let source = snapshots
                .get(string(&bundle.document, "id")?)
                .map(|source| source.join("data.duckdb"));
            let source = source
                .as_ref()
                .or(legacy.as_ref())
                .ok_or_else(|| Error::new("QUERY_DATA_REQUIRED", "出版需要 DuckDB 查询数据"))?;
            data.mount_query_tables(source, &tables)?;
        }
        data.publication_database()?
            .with_attached(&database, false, |db, alias| {
                for table in references.keys() {
                    db.execute_batch(&format!(
                        "CREATE TABLE {alias}.main.{table} AS SELECT * FROM main.{table}"
                    ))?;
                }
                Ok(())
            })?;
        let mut manifest = serde_json::to_vec(bundles)?;
        if staged_locally {
            fs::write(directory.path().join("manifest.json"), &manifest)?;
            return self.request_encoded(
                reqwest::Method::PUT,
                path,
                Some(serde_json::to_vec(&json!({"entry":id}))?.into()),
                LOCAL_PACKAGE,
                PublicationEncoding::Json,
                package_entry,
            );
        }
        manifest.push(b'\n');
        let file = fs::File::open(database)?;
        let length = manifest.len() as u64 + file.metadata()?.len();
        let package = std::io::Cursor::new(manifest).chain(file);
        let (body, encoding) = if matches!(encoding, PublicationEncoding::Gzip) {
            (
                reqwest::blocking::Body::new(flate2::read::GzEncoder::new(
                    package,
                    Compression::fast(),
                )),
                encoding,
            )
        } else {
            (reqwest::blocking::Body::sized(package, length), encoding)
        };
        self.request_encoded(
            reqwest::Method::PUT,
            path,
            Some(body),
            DATABASE_PACKAGE,
            encoding,
            package_entry,
        )
    }

    fn request_encoded(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<reqwest::blocking::Body>,
        content_type: &str,
        encoding: PublicationEncoding,
        package_entry: bool,
    ) -> Result<Value> {
        let token = match self.token.as_deref() {
            Some(token) => std::borrow::Cow::Borrowed(token),
            None => std::borrow::Cow::Owned(
                env::var(
                    self.token_env
                        .as_deref()
                        .expect("validated target credentials"),
                )
                .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "工作区凭据未配置"))?,
            ),
        };
        let client = Client::builder()
            .timeout(Duration::from_secs(300))
            .redirect(reqwest::redirect::Policy::none());
        let client = if url::Url::parse(&self.url).is_ok_and(|url| url.scheme() == "http") {
            client.no_proxy()
        } else {
            client
        };
        let client = client
            .build()
            .map_err(|_| Error::new("WORKSPACE_UNAVAILABLE", "无法初始化工作区客户端"))?;
        let mut request = client
            .request(
                method,
                format!("{}/api/{path}", self.url.trim_end_matches('/')),
            )
            .bearer_auth(token);
        if package_entry {
            request = request.header(PACKAGE_ENTRY_HEADER, "manifest");
        }
        if let Some(bundle) = body {
            if matches!(encoding, PublicationEncoding::Gzip) {
                request = request.header(reqwest::header::CONTENT_ENCODING, "gzip");
            }
            request = request
                .header(reqwest::header::CONTENT_TYPE, content_type)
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

pub(super) fn publication_tables(bundles: &[Bundle]) -> Result<BTreeMap<String, Value>> {
    let mut tables = BTreeMap::new();
    for bundle in bundles {
        for group in ["datasetRefs", "componentDataRefs"] {
            for (_, reference) in bundle.document["snapshot"][group]
                .as_object()
                .into_iter()
                .flatten()
            {
                super::validation::check_data_version(string(reference, "version")?)?;
                let table = super::duck_data::table_name(string(reference, "table")?)?;
                if let Some(previous) = tables.insert(table, reference.clone()) {
                    require(
                        previous == *reference,
                        "发布清单中同一数据表的定义不一致",
                        "DATA_CONFLICT",
                    )?;
                }
            }
        }
    }
    Ok(tables)
}

pub(super) fn import_database_package(service: &Service, source: impl Read) -> Result<Vec<Bundle>> {
    let mut input = BufReader::new(source);
    let mut header = Vec::new();
    require(
        stream_line(&mut input, &mut header)?,
        "发布数据缺少清单",
        "INVALID_DOCUMENT",
    )?;
    let mut database = tempfile::NamedTempFile::new_in(&service.store.runtime_root)?;
    std::io::copy(&mut input, &mut database)?;
    database.flush()?;
    import_database_file(service, &header, database.path())
}

pub(super) fn import_database_file(
    service: &Service,
    manifest: &[u8],
    database: &Path,
) -> Result<Vec<Bundle>> {
    let mut bundles: Vec<Bundle> = serde_json::from_slice(manifest)?;
    require(!bundles.is_empty(), "发布清单为空", "INVALID_DOCUMENT")?;
    let references = publication_tables(&bundles)?;
    let mut registered = Vec::new();
    service.store.data.publication_database()?.with_attached(database, true, |db, alias| {
        let tx = db.unchecked_transaction()?;
        for (table, reference) in &references {
            let is_table = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM duckdb_tables() WHERE database_name=? AND schema_name='main' AND table_name=?)",
                [alias, table.as_str()],
                |row| row.get::<_, bool>(0),
            )?;
            require(is_table, "发布数据文件缺少声明的表", "INVALID_DOCUMENT")?;
            let count = tx.query_row(&format!("SELECT count(*) FROM {alias}.main.{table}"), [], |row| row.get::<_, u64>(0))?;
            require(reference["rowCount"].as_u64() == Some(count), "发布数据行数与清单不符", "DATA_CONFLICT")?;
            let version = string(reference, "version")?;
            if let Some(existing) = service.store.data.find_local_reference(version)? {
                let mut expected = reference.clone();
                expected["table"] = existing["table"].clone();
                require(expected == existing, "工作区数据与发布清单不符", "DATA_CONFLICT")?;
            } else {
                let id = Uuid::new_v4().simple().to_string();
                let destination = super::duck_data::table_name(&id)?;
                tx.execute_batch(&format!("CREATE TABLE main.{destination} AS SELECT * FROM {alias}.main.{table}"))?;
                let mut local = reference.clone();
                local["table"] = json!(id);
                registered.push(local);
            }
        }
        tx.commit()?;
        Ok(())
    })?;
    service.store.data.register_publication_data(&registered)?;
    for bundle in &mut bundles {
        for group in ["datasetRefs", "componentDataRefs"] {
            for reference in bundle.document["snapshot"][group]
                .as_object_mut()
                .into_iter()
                .flat_map(|map| map.values_mut())
            {
                let version = string(reference, "version")?;
                *reference = service.store.data.describe(version)?;
            }
        }
    }
    Ok(bundles)
}

pub(super) fn stream_line(input: &mut impl BufRead, buffer: &mut Vec<u8>) -> Result<bool> {
    const MAX_LINE: usize = 16 * 1024 * 1024;
    buffer.clear();
    let bytes = input
        .take((MAX_LINE + 1) as u64)
        .read_until(b'\n', buffer)?;
    require(
        bytes <= MAX_LINE,
        "发布数据中单行超过 16 MiB",
        "PAYLOAD_TOO_LARGE",
    )?;
    Ok(bytes != 0)
}

fn published_target<'a>(
    service: &Service,
    settings: &'a Targets,
    board: &str,
) -> Result<Option<(&'a str, &'a Target, String)>> {
    let Some(name) = &settings.default_workspace else {
        return Ok(None);
    };
    let db = service.store.connect()?;
    let initialized: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='publication_origin' AND type='table')",
        [], |r| r.get(0),
    )?;
    if !initialized {
        return Ok(None);
    }
    use rusqlite::OptionalExtension;
    let origin: Option<String> = db
        .query_row(
            "SELECT id FROM publication_origin WHERE singleton=1",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let Some(origin) = origin else {
        return Ok(None);
    };
    Ok(Some((
        name,
        &settings.workspaces[name],
        publication_key(&origin, board)?,
    )))
}

fn published_collection_status(
    service: &Service,
    settings: &Targets,
    board: &str,
) -> Result<Option<Value>> {
    let Some((name, target, id)) = published_target(service, settings, board)? else {
        return Ok(None);
    };
    match target.request(
        reqwest::Method::GET,
        &format!("boards/{id}/collection"),
        None,
    ) {
        Ok(mut info) => {
            info["state"] = json!("published");
            info["dashboardId"] = json!(id);
            info["targetWorkspace"] = json!(name);
            Ok(Some(info))
        }
        Err(e) if e.status == 404 && e.code == "NOT_FOUND" => Ok(None),
        Err(e) => Err(e),
    }
}

pub(super) const READER_COLLECT: &str = "workspace_reader_collect";

pub(super) fn reader_collection(service: &Service, name: &str, args: &Value) -> Result<Value> {
    let board = string(args, "dashboardId")?;
    model::check_identifier(board)?;
    let settings = Targets::load(service)?;
    if name == READER_COLLECT {
        let (_, target, id) = published_target(service, &settings, board)?.ok_or_else(|| {
            Error::new("NOT_FOUND", "此看板尚未发布到默认工作区").with_status(404)
        })?;
        target.request(reqwest::Method::POST, &format!("boards/{id}/collect"), None)?;
        return Ok(json!({"ok": true}));
    }
    let status = published_collection_status(service, &settings, board)?.unwrap_or(Value::Null);
    Ok(reader_collection_summary(&status))
}

pub(super) fn reader_collection_summary(status: &Value) -> Value {
    let mut summary = json!({
        "canCollect": status["canCollect"].as_bool().unwrap_or(!status["collector"].is_null()),
        "dataUpdatedAt": status["dataUpdatedAt"],
        "logs": status["logs"].as_array().map_or(&[][..], Vec::as_slice),
    });
    if !status.is_null() {
        summary["collector"] = json!(status["collector"]
            .get("entry")
            .map(|entry| json!({"entry":entry})));
        for field in [
            "targetWorkspace",
            "schedule",
            "intervalSeconds",
            "nextRunAt",
        ] {
            summary[field] = status[field].clone();
        }
    }
    summary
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

fn group_members(service: &Service, bundle: &Bundle) -> Result<Vec<Value>> {
    let Some(group) = &bundle.navigation_group else {
        return Ok(Vec::new());
    };
    let root = project(service)?;
    let current = string(&bundle.document, "id")?;
    let boards = service.store.list()?;
    let mut members = Vec::new();
    for board in boards.as_array().unwrap() {
        let id = string(board, "id")?;
        if id == current {
            continue;
        }
        let (legacy, config) = draft_config(root, id)?;
        let membership = if legacy.is_dir() {
            config.navigation_group
        } else if let Some(directory) = service.store.dashboard_package(id, None)? {
            super::dashboard_package::load(&directory)?.navigation_group
        } else {
            None
        };
        if membership.as_ref() == Some(group) {
            members.push(json!({"dashboardId":id,"expectedRevision":board["revision"],"title":board["title"]}));
        }
    }
    Ok(members)
}

fn batch(service: &Service, name: &str, args: &Value, selection: &[Value]) -> Result<Value> {
    require(
        selection
            .iter()
            .map(|board| board["dashboardId"].as_str().unwrap())
            .collect::<BTreeSet<_>>()
            .len()
            == selection.len(),
        "批量发布不能重复选择同一张看板",
        "INVALID_ARGUMENT",
    )?;
    let bundles = selection
        .iter()
        .map(|board| {
            prepare(service, board).map_err(|mut error| {
                error.message = format!(
                    "{}：{}",
                    board["dashboardId"].as_str().unwrap(),
                    error.message
                );
                error
            })
        })
        .collect::<Result<Vec<_>>>()?;
    batch_keys(&bundles)?;
    publish_pages(service, name, args, &bundles, "boards")
}

fn publish_pages(
    service: &Service,
    name: &str,
    args: &Value,
    bundles: &[Bundle],
    endpoint: &str,
) -> Result<Value> {
    let body = serde_json::to_vec(&bundles)?;
    let encoding = PublicationEncoding::from_args(args);
    let mut digest = Sha256::new();
    digest.update(b"workspace-batch-v1");
    digest.update(Sha256::digest(&body));
    digest.update(endpoint.as_bytes());
    let token = format!("{:x}", digest.finalize());
    if name == "workspace_preview" {
        drop(body);
        let mut dashboards = Vec::with_capacity(bundles.len());
        for bundle in bundles {
            let mut item =
                json!({"dashboardId":bundle.document["id"],"summary":bundle.checklist()?});
            if args["summaryOnly"] != true {
                item["document"] = draft_reader_document(service, bundle)?;
            }
            dashboards.push(item);
        }
        return Ok(
            json!({"previewToken":token,"navigationGroup":bundles[0].navigation_group,"dashboards":dashboards}),
        );
    }
    require(
        args["previewToken"] == token,
        "选中的看板、页面、文件或数据已变更，请重新核对整批发布清单",
        "PREVIEW_CHANGED",
    )?;
    let settings = Targets::load(service)?;
    let (target_name, target) = settings.select(args["targetWorkspace"].as_str())?;
    let mut result = target.publish(service, endpoint, bundles, encoding, None)?;
    result["targetWorkspace"] = json!(target_name);
    Ok(result)
}

fn package_source(service: &Service, relative: &str) -> Result<PathBuf> {
    let root = project(service)?;
    let path = Path::new(relative);
    require(
        !relative.is_empty()
            && path
                .components()
                .all(|part| matches!(part, Component::Normal(_))),
        "发布包必须使用项目内相对路径",
        "INVALID_PATH",
    )?;
    let directory = root.join(path).canonicalize()?;
    require(
        directory.starts_with(root) && directory.is_dir(),
        "发布包必须位于原项目中",
        "INVALID_PATH",
    )?;
    Ok(directory)
}

fn publish_package(service: &Service, name: &str, args: &Value, relative: &str) -> Result<Value> {
    use super::dashboard_package as package;

    let mut source = package_source(service, relative)?;
    if let Some(page) = args["pageId"].as_str() {
        let pages = package::load_pages(&source)?;
        require(
            pages.iter().any(|bundle| bundle.document["id"] == page),
            "发布包没有指定页面",
            "NOT_FOUND",
        )?;
        source = package::page_directory(&source, page)?;
    }
    let publishing = name == "workspace_publish";
    let staged = if publishing {
        let temp = tempfile::tempdir_in(&service.store.runtime_root)?;
        package::copy(&source, &temp.path().join("package"))?;
        Some(temp)
    } else {
        None
    };
    let directory = staged
        .as_ref()
        .map_or(source, |staged| staged.path().join("package"));
    let mut pages = package::load_pages(&directory)?;
    let whole_dashboard = directory.join("pages").is_dir();
    let share_name = args["shareName"].as_str();
    if let Some(name) = share_name {
        model::check_identifier(name)?;
        for bundle in &mut pages {
            let origin = Uuid::parse_str(&bundle.origin)
                .map_err(|_| Error::new("INVALID_PROJECT", "Invalid publication origin"))?;
            bundle.origin =
                Uuid::new_v5(&origin, format!("workspace-share/{name}").as_bytes()).to_string();
        }
    }
    let mut digest = Sha256::new();
    digest.update(b"workspace-standard-package-v1");
    digest.update([u8::from(whole_dashboard)]);
    digest.update(serde_json::to_vec(&pages)?);
    if whole_dashboard {
        digest.update(fs::read(directory.join("publication.json"))?);
    }
    let mut summaries = Vec::new();
    for bundle in &pages {
        let id = string(&bundle.document, "id")?;
        let path = package::page_directory(&directory, id)?;
        let mut file = fs::File::open(path.join("data.duckdb"))?;
        let mut data_digest = Sha256::new();
        std::io::copy(&mut file, &mut data_digest)?;
        digest.update(data_digest.finalize());
        if !publishing {
            let page_service = service.for_dashboard_package(&path, &bundle.document)?;
            check_dashboard(&page_service, &bundle.document)?;
            if has_live(&bundle.document) {
                super::live_data::check_sources(&bundle.document)?;
            }
            let mut item = json!({
                "dashboardId": id,
                "revision": bundle.document["revision"],
                "summary": bundle.checklist()?,
            });
            if args["summaryOnly"] != true {
                item["document"] = reader_document(&page_service, bundle, &bundle.document)?;
            }
            summaries.push(item);
        }
    }
    let token = format!("{:x}", digest.finalize());
    if !publishing {
        return Ok(json!({
            "previewToken": token,
            "shareName": share_name,
            "entryPageId": pages[0].document["id"],
            "dashboards": summaries,
        }));
    }
    require(
        args["previewToken"] == token,
        "发布包已变更，请重新预览",
        "PREVIEW_CHANGED",
    )?;
    let endpoint = if whole_dashboard {
        "dashboard".to_owned()
    } else {
        format!("boards/{}", pages[0].key()?)
    };
    let settings = Targets::load(service)?;
    let (target_name, target) = settings.select(args["targetWorkspace"].as_str())?;
    let mut result = target.publish(
        service,
        &endpoint,
        &pages,
        PublicationEncoding::from_args(args),
        Some(PackageSource {
            directory: &directory,
            copy_as_is: share_name.is_none(),
        }),
    )?;
    result["targetWorkspace"] = json!(target_name);
    result["shareName"] = json!(share_name);
    Ok(result)
}

pub fn call(service: &Service, name: &str, args: &Value) -> Result<Value> {
    super::contract::validate_args(name, args)?;
    if name == "workspace_preview" || name == "workspace_publish" {
        if let Some(relative) = args["packagePath"].as_str() {
            return publish_package(service, name, args, relative);
        }
        if let Some(selection) = args["dashboards"].as_array() {
            return batch(service, name, args, selection);
        }
        let bundle = prepare(service, args)?;
        if args["wholeDashboard"] == true && bundle.navigation_group.is_some() {
            let members = group_members(service, &bundle)?;
            let mut bundles = vec![bundle];
            for member in members {
                bundles.push(prepare(service, &member)?);
            }
            bundles.sort_by(|left, right| {
                left.document["id"]
                    .as_str()
                    .cmp(&right.document["id"].as_str())
            });
            group_keys(&bundles)?;
            return publish_pages(service, name, args, &bundles, "dashboard");
        }
        let token = bundle.token()?;
        if name == "workspace_preview" {
            if args["summaryOnly"] == true {
                let mut result = json!({"previewToken":token,"summary":bundle.checklist()?});
                let members = group_members(service, &bundle)?;
                if !members.is_empty() {
                    result["groupMembers"] = json!(members);
                }
                return Ok(result);
            }
            return Ok(
                json!({"previewToken":token,"document":draft_reader_document(service,&bundle)?,
                "product":bundle.product,"files":bundle.files.keys().collect::<Vec<_>>()}),
            );
        }
        require(
            args["previewToken"] == token,
            "页面、SQL、脚本或数据已变更，请重新核对发布清单",
            "PREVIEW_CHANGED",
        )?;
        let settings = Targets::load(service)?;
        let (target_name, target) = settings.select(args["targetWorkspace"].as_str())?;
        let encoding = PublicationEncoding::from_args(args);
        let mut result = target.publish(
            service,
            &format!("boards/{}", bundle.key()?),
            &[bundle],
            encoding,
            None,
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
            if let Some(status) = published_collection_status(service, &settings, board)? {
                return Ok(status);
            }
            let (legacy, draft) = draft_config(root, board)?;
            let (collector, files) = if legacy.is_dir() {
                (draft.collector, draft.files)
            } else if let Some(directory) = service.store.dashboard_package(board, None)? {
                let bundle = super::dashboard_package::load(&directory)?;
                (bundle.collector, bundle.files.into_keys().collect())
            } else {
                (draft.collector, draft.files)
            };
            Ok(json!({"state":"draft","collector":collector,"files":files,
                "targetWorkspace":settings.default_workspace}))
        }
        "workspace_targets" => {
            let workspaces: Vec<_> = settings
                .workspaces
                .iter()
                .map(|(name, target)| {
                    let mut workspace = json!({"name":name,"url":target.url});
                    if target.whole_dashboard {
                        workspace["wholeDashboard"] = json!(true);
                    }
                    workspace
                })
                .collect();
            Ok(json!({"workspaces":workspaces,"defaultWorkspace":settings.default_workspace}))
        }
        "workspace_catalog" => {
            let selected = args["targetWorkspace"].as_str();
            if let Some(name) = selected {
                settings.select(Some(name))?;
            }
            let mut dashboards = Vec::new();
            let mut unavailable = Vec::new();
            let mut workspace = Value::Null;
            for (name, target) in settings.workspaces {
                if selected.is_some_and(|selected| selected != name) {
                    continue;
                }
                match target.request(reqwest::Method::GET, "boards", None) {
                    Ok(value) => {
                        if selected.is_some() {
                            workspace = value["workspace"].clone();
                        }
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
            let mut result = json!({"dashboards":dashboards,"unavailable":unavailable});
            if selected.is_some() {
                result["workspace"] = workspace;
            }
            Ok(result)
        }
        "workspace_collect" | "workspace_inspect" | "workspace_schedule" => {
            let (_, target) = settings.select(args["targetWorkspace"].as_str())?;
            let id = string(args, "dashboardId")?;
            model::check_identifier(id)?;
            if name == "workspace_schedule" {
                let setting = if args["schedule"].is_object() {
                    json!({"schedule":args["schedule"]})
                } else {
                    json!({"intervalSeconds":args["intervalSeconds"]})
                };
                target.request(
                    reqwest::Method::PUT,
                    &format!("boards/{id}/schedule"),
                    Some(serde_json::to_vec(&setting)?),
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
