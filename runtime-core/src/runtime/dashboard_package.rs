//! Portable, versioned dashboard directories.
use super::{
    data::LocalData,
    error::{require, Error, Result},
    model,
    publication::{group_keys, publication_tables, Bundle},
    serialization::unix_seconds,
};
use duckdb::{AccessMode, Config, Connection};
use serde::{de::DeserializeOwned, Deserialize, Deserializer, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{BufReader, ErrorKind, Write},
    path::{Component, Path, PathBuf},
};

pub(super) use super::dashboard_package_migration::migrate_project;

const FORMAT_VERSION: u32 = 1;
const PUBLICATION: &str = "publication.json";
const DASHBOARD: &str = "dashboard.json";
const PAGES: &str = "pages";
const DATASETS: &str = "datasets.json";
const DATABASE: &str = "data.duckdb";
const COLLECTOR: &str = "collector/collector.json";
const SCRIPTS: &str = "collector/scripts";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Publication {
    format_version: u32,
    origin: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_name: Option<String>,
    product: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    navigation_group: Option<String>,
    page_id: String,
    revision: i64,
    files: Vec<String>,
    #[serde(default)]
    executable_files: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sql_sources: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GroupPublication {
    format_version: u32,
    origin: String,
    dashboard_id: String,
    entry_page_id: String,
    pages: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum PackagePublication {
    Single(Publication),
    Group(GroupPublication),
}

struct Package {
    publication: PackagePublication,
    pages: Vec<Bundle>,
    tree: PackageTree,
}

type Definitions = Map<String, Value>;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Datasets {
    datasets: Definitions,
    #[serde(
        default,
        deserialize_with = "present_map",
        skip_serializing_if = "Option::is_none"
    )]
    dataset_refs: Option<Definitions>,
    #[serde(
        default,
        deserialize_with = "present_map",
        skip_serializing_if = "Option::is_none"
    )]
    component_data_refs: Option<Definitions>,
}

fn present_map<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<Definitions>, D::Error> {
    Definitions::deserialize(deserializer).map(Some)
}

pub(super) fn write(directory: &Path, bundle: &Bundle, data: &LocalData) -> Result<()> {
    write_with_snapshot(directory, bundle, data, None)
}

pub(super) fn write_with_snapshot(
    directory: &Path,
    bundle: &Bundle,
    data: &LocalData,
    reuse: Option<&Path>,
) -> Result<()> {
    validate_bundle(bundle)?;
    let references = publication_tables(std::slice::from_ref(bundle))?;
    let publication = page_publication(bundle)?;
    let tree = PackageTree::page(&publication, bundle.collector.is_some())?;
    stage(directory, reuse, |staged| {
        tree.create_directories(staged)?;
        write_page(staged, bundle, &publication)?;
        write_database(&staged.join(DATABASE), data, &references, reuse)?;
        tree.check(staged)?;
        check_database(&staged.join(DATABASE), &references, true)
    })
}

pub(super) fn write_group(directory: &Path, bundles: &[Bundle], data: &LocalData) -> Result<()> {
    write_group_with_snapshots(directory, bundles, data, &BTreeMap::new())
}

pub(super) fn write_group_with_snapshots(
    directory: &Path,
    bundles: &[Bundle],
    data: &LocalData,
    snapshots: &BTreeMap<String, PathBuf>,
) -> Result<()> {
    group_keys(bundles)?;
    for bundle in bundles {
        validate_bundle(bundle)?;
    }
    let pages = bundles
        .iter()
        .map(page_publication)
        .collect::<Result<Vec<_>>>()?;
    let first = &pages[0];
    let group = GroupPublication {
        format_version: FORMAT_VERSION,
        origin: first.origin.clone(),
        dashboard_id: first
            .navigation_group
            .clone()
            .expect("validated navigation group"),
        entry_page_id: first.page_id.clone(),
        pages: pages.iter().map(|page| page.page_id.clone()).collect(),
    };
    let mut tree = PackageTree::from_files([PathBuf::from(PUBLICATION)].into())?;
    for (bundle, page) in bundles.iter().zip(&pages) {
        let page_tree = PackageTree::page(page, bundle.collector.is_some())?;
        tree.add_page(&page.page_id, page_tree);
    }
    stage(directory, None, |staged| {
        tree.create_directories(staged)?;
        write_json(&staged.join(PUBLICATION), &group)?;
        for (bundle, page) in bundles.iter().zip(&pages) {
            let location = staged.join(PAGES).join(&page.page_id);
            write_page(&location, bundle, page)?;
            let references = publication_tables(std::slice::from_ref(bundle))?;
            let database = location.join(DATABASE);
            let previous = snapshots.get(&page.page_id).map(PathBuf::as_path);
            write_database(&database, data, &references, previous)?;
            check_database(&database, &references, true)?;
        }
        tree.check(staged)
    })
}

fn page_publication(bundle: &Bundle) -> Result<Publication> {
    Ok(Publication {
        format_version: FORMAT_VERSION,
        origin: bundle.origin.clone(),
        project_name: bundle.project_name.clone(),
        product: bundle.product.clone(),
        navigation_group: bundle.navigation_group.clone(),
        page_id: model::identifier(&bundle.document["id"], "page id")?,
        revision: bundle.document["revision"]
            .as_i64()
            .expect("validated revision"),
        files: bundle.files.keys().cloned().collect(),
        executable_files: bundle.executable_files.iter().cloned().collect(),
        sql_sources: bundle.document["manifest"]["sources"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, source)| source["kind"] == "query")
            .map(|(id, _)| id.clone())
            .collect(),
    })
}

fn write_page(directory: &Path, bundle: &Bundle, publication: &Publication) -> Result<()> {
    let mut dashboard = bundle.document.clone();
    let datasets = Datasets {
        datasets: take_map(&mut dashboard["manifest"], "datasets").expect("validated datasets"),
        dataset_refs: take_map(&mut dashboard["snapshot"], "datasetRefs"),
        component_data_refs: take_map(&mut dashboard["snapshot"], "componentDataRefs"),
    };
    for id in &publication.sql_sources {
        let query = dashboard["manifest"]["sources"][id]["query"]
            .as_object_mut()
            .expect("validated query source");
        let sql = query.remove("sql").expect("validated source SQL");
        fs::write(
            directory.join(source_sql(id)),
            sql.as_str().expect("validated SQL text"),
        )?;
    }
    write_json(&directory.join(PUBLICATION), publication)?;
    write_json(&directory.join(DASHBOARD), &dashboard)?;
    write_json(&directory.join(DATASETS), &datasets)?;
    if let Some(collector) = &bundle.collector {
        write_json(&directory.join(COLLECTOR), collector)?;
    }
    for (name, content) in &bundle.files {
        write_script(
            &directory.join(SCRIPTS).join(name),
            content,
            bundle.executable_files.contains(name),
        )?;
    }
    Ok(())
}

fn write_database(
    database: &Path,
    data: &LocalData,
    references: &BTreeMap<String, Value>,
    reuse: Option<&Path>,
) -> Result<()> {
    if let Some(previous) = reuse {
        let previous: PathBuf = previous.components().collect();
        let path = previous.join(DATABASE);
        require(
            fs::symlink_metadata(&previous)?.is_dir() && fs::symlink_metadata(&path)?.is_file(),
            "复用的数据文件必须位于有效的看板目录中",
            "INVALID_PATH",
        )?;
        if let Err(error) = fs::hard_link(&path, database) {
            if error.kind() != ErrorKind::CrossesDevices {
                return Err(error.into());
            }
            fs::copy(&path, database)?;
        }
    } else if references.is_empty() {
        Connection::open(database)?
            .close()
            .map_err(|(_, error)| error)?;
    } else {
        data.publication_database()?
            .with_attached(database, false, |db, alias| {
                for table in references.keys() {
                    db.execute_batch(&format!(
                        "CREATE TABLE {alias}.main.{table} AS SELECT * FROM main.{table}"
                    ))?;
                }
                Ok(())
            })?;
    }
    Ok(())
}

pub(super) fn load(directory: &Path) -> Result<Bundle> {
    let package = read_package(directory)?;
    require(
        matches!(package.publication, PackagePublication::Single(_)),
        "需要单页看板包",
        "INVALID_DOCUMENT",
    )?;
    let references = publication_tables(&package.pages)?;
    check_database(&directory.join(DATABASE), &references, false)?;
    Ok(package
        .pages
        .into_iter()
        .next()
        .expect("single package has one page"))
}

pub(super) fn load_pages(directory: &Path) -> Result<Vec<Bundle>> {
    let package = read_package(directory)?;
    verify_page_databases(directory, &package.pages, false)?;
    Ok(package.pages)
}

pub(super) fn page_directory(directory: &Path, id: &str) -> Result<PathBuf> {
    model::check_identifier(id)?;
    Ok(if directory.join(PAGES).is_dir() {
        directory.join(PAGES).join(id)
    } else {
        directory.to_path_buf()
    })
}

pub(super) fn set_group_entry(directory: &Path, id: &str) -> Result<()> {
    let mut manifest: GroupPublication = read_publication(directory)?;
    require(
        manifest.pages.iter().any(|page| page == id),
        "入口页面必须属于当前看板",
        "INVALID_DOCUMENT",
    )?;
    if manifest.entry_page_id != id {
        manifest.entry_page_id = id.to_owned();
        super::store::write_json(
            &directory.join(PUBLICATION),
            &serde_json::to_value(manifest)?,
        )?;
    }
    Ok(())
}

fn verify_page_databases(directory: &Path, bundles: &[Bundle], deep: bool) -> Result<()> {
    for bundle in bundles {
        let id = super::service::string(&bundle.document, "id")?;
        let database = page_directory(directory, id)?.join(DATABASE);
        let references = publication_tables(std::slice::from_ref(bundle))?;
        check_database(&database, &references, deep)?;
    }
    Ok(())
}

pub(super) fn inspect(directory: &Path) -> Result<Value> {
    let package = read_package(directory)?;
    verify_page_databases(directory, &package.pages, true)?;
    let group = matches!(&package.publication, PackagePublication::Group(_));
    let mut report = serde_json::to_value(package.publication)?;
    report["ok"] = json!(true);
    report["group"] = json!(group);
    report["title"] = package.pages[0].document["manifest"]["title"].clone();
    let mut tables = Vec::new();
    for bundle in &package.pages {
        for (table, reference) in publication_tables(std::slice::from_ref(bundle))? {
            tables.push(json!({
                "pageId": bundle.document["id"], "table": table,
                "version": reference["version"], "rowCount": reference["rowCount"],
            }));
        }
    }
    report["tables"] = json!(tables);
    Ok(report)
}

pub(super) fn copy(source: &Path, target: &Path) -> Result<()> {
    copy_with(source, target, true, |from, to| {
        fs::copy(from, to)?;
        Ok(())
    })
}

pub(super) fn link_workspace_page(source: &Path, target: &Path) -> Result<()> {
    copy_with(source, target, false, |from, to| {
        fs::hard_link(from, to)?;
        Ok(())
    })
}

fn copy_with(
    source: &Path,
    target: &Path,
    check_rows: bool,
    copy_file: impl Fn(&Path, &Path) -> Result<()>,
) -> Result<()> {
    let source: PathBuf = source.components().collect();
    let package = read_package(&source)?;
    stage(target, Some(&source), |staged| {
        package.tree.create_directories(staged)?;
        for file in &package.tree.files {
            copy_file(&source.join(file), &staged.join(file))?;
        }
        let staged_package = read_package(staged)?;
        verify_page_databases(staged, &staged_package.pages, check_rows)
    })
}

fn read_publication<T: DeserializeOwned>(directory: &Path) -> Result<T> {
    let path = directory.join(PUBLICATION);
    require(
        fs::symlink_metadata(directory)?.is_dir() && fs::symlink_metadata(&path)?.is_file(),
        "看板包必须是目录并包含 publication.json",
        "INVALID_PATH",
    )?;
    read_json(&path)
}

fn read_package(directory: &Path) -> Result<Package> {
    let directory: PathBuf = directory.components().collect();
    let publication = read_publication(&directory)?;
    let (pages, tree) = match &publication {
        PackagePublication::Single(page) => {
            let (bundle, tree) = read_page(&directory, page)?;
            (vec![bundle], tree)
        }
        PackagePublication::Group(group) => read_group(&directory, group)?,
    };
    Ok(Package {
        publication,
        pages,
        tree,
    })
}

fn read_group(directory: &Path, group: &GroupPublication) -> Result<(Vec<Bundle>, PackageTree)> {
    check_version(group.format_version)?;
    model::check_identifier(&group.dashboard_id)?;
    require(
        group.pages.contains(&group.entry_page_id)
            && group.pages.iter().collect::<BTreeSet<_>>().len() == group.pages.len(),
        "多页看板必须包含入口页面，每个页面只能声明一次",
        "INVALID_DOCUMENT",
    )?;
    let pages_directory = directory.join(PAGES);
    require(
        fs::symlink_metadata(&pages_directory)?.is_dir(),
        "看板页面目录无效",
        "INVALID_PATH",
    )?;
    let mut tree = PackageTree::from_files([PathBuf::from(PUBLICATION)].into())?;
    let mut bundles = Vec::new();
    for page_id in &group.pages {
        model::check_identifier(page_id)?;
        let path = pages_directory.join(page_id);
        let page: Publication = read_publication(&path)?;
        require(
            page.origin == group.origin
                && page.navigation_group.as_deref() == Some(&group.dashboard_id)
                && &page.page_id == page_id,
            "页面身份或所属看板与多页清单不符",
            "INVALID_DOCUMENT",
        )?;
        let (bundle, page_tree) = read_page(&path, &page)?;
        tree.add_page(page_id, page_tree);
        bundles.push(bundle);
    }
    tree.check(directory)?;
    let entry = group
        .pages
        .iter()
        .position(|page| page == &group.entry_page_id)
        .unwrap();
    if entry != 0 {
        let selected = bundles.remove(entry);
        bundles.insert(0, selected);
    }
    Ok((bundles, tree))
}

fn check_version(version: u32) -> Result<()> {
    require(
        version == FORMAT_VERSION,
        "不支持的看板包格式版本",
        "INVALID_DOCUMENT",
    )
}

fn read_page(directory: &Path, publication: &Publication) -> Result<(Bundle, PackageTree)> {
    check_version(publication.format_version)?;
    let collector_dir = directory.join("collector");
    let collector_path = directory.join(COLLECTOR);
    let has_collector = match fs::symlink_metadata(collector_dir) {
        Ok(metadata) => {
            require(metadata.is_dir(), "采集目录无效", "INVALID_PATH")?;
            match fs::symlink_metadata(&collector_path) {
                Ok(_) => true,
                Err(error) if error.kind() == ErrorKind::NotFound => false,
                Err(error) => return Err(error.into()),
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => false,
        Err(error) => return Err(error.into()),
    };
    let tree = PackageTree::page(publication, has_collector)?;
    tree.check(directory)?;

    let mut document: Value = read_json(&directory.join(DASHBOARD))?;
    require(
        document["id"] == publication.page_id && document["revision"] == publication.revision,
        "看板身份或版本与 publication.json 不一致",
        "INVALID_DOCUMENT",
    )?;
    let datasets: Datasets = read_json(&directory.join(DATASETS))?;
    let manifest = section(&mut document, "manifest")?;
    require(
        !manifest.contains_key("datasets"),
        "数据集定义必须位于 datasets.json",
        "INVALID_DOCUMENT",
    )?;
    manifest.insert("datasets".into(), Value::Object(datasets.datasets));
    for id in &publication.sql_sources {
        let query = manifest
            .get_mut("sources")
            .and_then(|sources| sources.get_mut(id))
            .and_then(|source| source.get_mut("query"))
            .and_then(Value::as_object_mut)
            .ok_or_else(|| {
                Error::new("INVALID_DOCUMENT", format!("缺少 SQL 对应的数据源：{id}"))
            })?;
        require(
            !query.contains_key("sql"),
            "数据源 SQL 必须位于 queries/ 下",
            "INVALID_DOCUMENT",
        )?;
        query.insert(
            "sql".into(),
            json!(fs::read_to_string(directory.join(source_sql(id)))?),
        );
    }
    let snapshot = section(&mut document, "snapshot")?;
    for (name, refs) in [
        ("datasetRefs", datasets.dataset_refs),
        ("componentDataRefs", datasets.component_data_refs),
    ] {
        require(
            !snapshot.contains_key(name),
            "数据引用必须位于 datasets.json",
            "INVALID_DOCUMENT",
        )?;
        if let Some(refs) = refs {
            snapshot.insert(name.into(), Value::Object(refs));
        }
    }

    let executable_files: BTreeSet<_> = publication.executable_files.iter().cloned().collect();
    require(
        executable_files.len() == publication.executable_files.len(),
        "看板包重复声明可执行文件",
        "INVALID_DOCUMENT",
    )?;
    let mut files = BTreeMap::new();
    for name in &publication.files {
        let path = directory.join(SCRIPTS).join(name);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            require(
                (path.metadata()?.permissions().mode() & 0o111 != 0)
                    == executable_files.contains(name),
                format!("采集文件权限与清单不符：{name}"),
                "INVALID_DOCUMENT",
            )?;
        }
        files.insert(name.clone(), fs::read_to_string(path)?);
    }
    let bundle = Bundle {
        origin: publication.origin.clone(),
        project_name: publication.project_name.clone(),
        product: publication.product.clone(),
        navigation_group: publication.navigation_group.clone(),
        document,
        files,
        executable_files,
        collector: has_collector
            .then(|| read_json(&collector_path))
            .transpose()?,
    };
    validate_bundle(&bundle)?;
    Ok((bundle, tree))
}

fn validate_bundle(bundle: &Bundle) -> Result<()> {
    model::validate(&bundle.document)?;
    bundle.key()?;
    if let Some(group) = &bundle.navigation_group {
        model::check_identifier(group)?;
    }
    require(
        !bundle.product.trim().is_empty() && bundle.product.chars().count() <= 240,
        "产品名称无效",
        "INVALID_DOCUMENT",
    )?;
    require(
        bundle.document["snapshot"]["datasets"]
            .as_object()
            .is_some_and(Map::is_empty)
            && bundle.document["manifest"]["components"]
                .as_object()
                .into_iter()
                .flatten()
                .all(|(_, component)| {
                    component["family"] != "table"
                        || !component["config"]["rows"]
                            .as_array()
                            .is_some_and(|rows| !rows.is_empty())
                }),
        "看板包必须使用 DuckDB 数据引用",
        "QUERY_DATA_REQUIRED",
    )?;
    require(
        bundle
            .executable_files
            .iter()
            .all(|name| bundle.files.contains_key(name)),
        "可执行文件必须位于看板包文件清单中",
        "INVALID_DOCUMENT",
    )?;
    if let Some(collector) = &bundle.collector {
        require(
            bundle.files.contains_key(&collector.entry) && !collector.interpreter.trim().is_empty(),
            "采集配置必须指定已声明的入口文件和解释器",
            "INVALID_COLLECTOR",
        )?;
        if let Some(schedule) = collector.schedule()? {
            schedule.next_due(unix_seconds())?;
        }
    }
    Ok(())
}

fn check_database(
    path: &Path,
    references: &BTreeMap<String, Value>,
    check_row_counts: bool,
) -> Result<()> {
    let config = Config::default()
        .access_mode(AccessMode::ReadOnly)?
        .enable_external_access(false)?
        .enable_autoload_extension(false)?;
    let db = Connection::open_with_flags(path, config)?;
    let mut tables = db.prepare(
        "SELECT schema_name, table_name FROM system.main.duckdb_tables() WHERE NOT internal
         ORDER BY schema_name, table_name",
    )?;
    let tables = tables
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<duckdb::Result<Vec<_>>>()?;
    require(
        tables
            .iter()
            .map(|(schema, table)| (schema.as_str(), table.as_str()))
            .eq(references.keys().map(|table| ("main", table.as_str()))),
        "DuckDB 文件中的表与数据清单不一致",
        "DATA_CONFLICT",
    )?;
    let mut columns = db.prepare(
        "SELECT column_name, data_type FROM system.main.duckdb_columns()
         WHERE NOT internal AND schema_name = 'main' AND table_name = ? ORDER BY column_index",
    )?;
    for (table, reference) in references {
        let expected = physical_columns(reference)?;
        let actual = columns
            .query_map([table], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<duckdb::Result<Vec<(String, String)>>>()?;
        require(
            actual == expected,
            format!("数据表字段与清单不符：{table}"),
            "DATA_CONFLICT",
        )?;
        if check_row_counts {
            let count = db.query_row(&format!("SELECT count(*) FROM main.{table}"), [], |row| {
                row.get::<_, u64>(0)
            })?;
            require(
                reference["rowCount"].as_u64() == Some(count),
                format!("数据表行数与清单不符：{table}"),
                "DATA_CONFLICT",
            )?;
        }
    }
    Ok(())
}

fn physical_columns(reference: &Value) -> Result<Vec<(String, String)>> {
    let invalid = || Error::new("INVALID_DOCUMENT", "数据引用的字段或字段顺序无效");
    let fields = reference["fields"]
        .as_object()
        .filter(|fields| !fields.is_empty())
        .ok_or_else(invalid)?;
    let order = match reference.get("fieldOrder") {
        Some(order) => {
            let names = order.as_array().ok_or_else(invalid)?;
            let names = names
                .iter()
                .map(|name| name.as_str().ok_or_else(invalid))
                .collect::<Result<Vec<_>>>()?;
            require(
                names.len() == fields.len()
                    && names.iter().copied().collect::<BTreeSet<_>>().len() == fields.len()
                    && names.iter().all(|name| fields.contains_key(*name)),
                "数据引用的字段顺序必须与字段定义一致",
                "INVALID_DOCUMENT",
            )?;
            names
        }
        None => fields.keys().map(String::as_str).collect(),
    };
    // DuckData::stage uses ordinal positions to keep source field names out of SQL.
    let mut columns = vec![
        ("_ordinal".into(), "BIGINT".into()),
        ("_missing".into(), "VARCHAR".into()),
    ];
    for (index, field) in order.into_iter().enumerate() {
        let kind = match fields[field]["type"].as_str() {
            Some("number") => "DOUBLE",
            Some("boolean") => "BOOLEAN",
            Some("date" | "string") => "VARCHAR",
            _ => return Err(invalid()),
        };
        columns.push((format!("c{index}"), kind.into()));
        if kind == "DOUBLE" {
            columns.push((format!("i{index}"), "BIGINT".into()));
        }
    }
    Ok(columns)
}

struct PackageTree {
    files: BTreeSet<PathBuf>,
    directories: BTreeSet<PathBuf>,
}

fn source_sql(id: &str) -> PathBuf {
    Path::new("queries")
        .join("sources")
        .join(format!("{id}.sql"))
}

impl PackageTree {
    fn page(publication: &Publication, collector: bool) -> Result<Self> {
        let mut files: BTreeSet<_> = [PUBLICATION, DASHBOARD, DATASETS, DATABASE]
            .map(PathBuf::from)
            .into();
        if collector {
            files.insert(PathBuf::from(COLLECTOR));
        }
        for source in &publication.sql_sources {
            model::check_identifier(source)?;
            require(
                files.insert(source_sql(source)),
                "重复声明数据源 SQL",
                "INVALID_DOCUMENT",
            )?;
        }
        for name in &publication.files {
            require(
                !name.contains(['\\', ':', '\0'])
                    && name.split('/').all(|part| !matches!(part, "" | "." | ".."))
                    && Path::new(name)
                        .components()
                        .all(|part| matches!(part, Component::Normal(_))),
                format!("采集文件必须使用包内相对路径：{name}"),
                "INVALID_PATH",
            )?;
            require(
                files.insert(Path::new(SCRIPTS).join(name)),
                format!("看板包重复声明文件：{name}"),
                "INVALID_DOCUMENT",
            )?;
        }
        Self::from_files(files)
    }

    fn from_files(files: BTreeSet<PathBuf>) -> Result<Self> {
        let directories: BTreeSet<_> = files
            .iter()
            .flat_map(|file| file.ancestors().skip(1))
            .map(Path::to_path_buf)
            .collect();
        require(
            files.is_disjoint(&directories),
            "看板包文件路径与目录冲突",
            "INVALID_PATH",
        )?;
        Ok(Self { files, directories })
    }

    fn add_page(&mut self, page_id: &str, tree: Self) {
        let page = Path::new(PAGES).join(page_id);
        self.files
            .extend(tree.files.into_iter().map(|path| page.join(path)));
        self.directories
            .extend(tree.directories.into_iter().map(|path| page.join(path)));
        self.directories.insert(PathBuf::from(PAGES));
    }

    fn create_directories(&self, root: &Path) -> Result<()> {
        for directory in self
            .directories
            .iter()
            .filter(|path| !path.as_os_str().is_empty())
        {
            fs::create_dir(root.join(directory))?;
        }
        Ok(())
    }

    fn check(&self, root: &Path) -> Result<()> {
        let mut count = 0;
        for directory in &self.directories {
            for entry in fs::read_dir(root.join(directory))? {
                let entry = entry?;
                let path = directory.join(entry.file_name());
                let kind = entry.file_type()?;
                require(
                    (kind.is_file() && self.files.contains(&path))
                        || (kind.is_dir() && self.directories.contains(&path)),
                    format!("看板包包含意外路径：{}", path.display()),
                    "INVALID_PATH",
                )?;
                count += 1;
            }
        }
        require(
            count + 1 == self.files.len() + self.directories.len(),
            "看板包缺少声明的文件或目录",
            "INVALID_DOCUMENT",
        )
    }
}

fn stage(
    target: &Path,
    source: Option<&Path>,
    write: impl FnOnce(&Path) -> Result<()>,
) -> Result<()> {
    if let Some(source) = source {
        require(
            !super::server::absolute_path(target)?.starts_with(source.canonicalize()?),
            "目标不能位于源看板目录内",
            "INVALID_PATH",
        )?;
    }
    let target: PathBuf = target.components().collect();
    let parent = target
        .file_name()
        .and_then(|_| target.parent())
        .ok_or_else(|| Error::new("INVALID_PATH", "看板包需要有效的目标目录"))?;
    match fs::symlink_metadata(&target) {
        Ok(metadata) => require(
            metadata.is_dir() && fs::read_dir(&target)?.next().is_none(),
            "看板包目标目录必须为空",
            "INVALID_PATH",
        )?,
        Err(error) if error.kind() == ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    fs::create_dir_all(parent)?;
    let staged = tempfile::Builder::new()
        .prefix(".dashboard-package-")
        .tempdir_in(parent)?;
    write(staged.path())?;
    fs::rename(staged.path(), target)?;
    Ok(())
}

fn section<'a>(document: &'a mut Value, section: &str) -> Result<&'a mut Definitions> {
    document
        .get_mut(section)
        .and_then(Value::as_object_mut)
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", format!("看板缺少 {section} 对象")))
}

fn take_map(parent: &mut Value, name: &str) -> Option<Definitions> {
    parent
        .as_object_mut()?
        .remove(name)
        .and_then(|value| match value {
            Value::Object(map) => Some(map),
            _ => None,
        })
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    Ok(serde_json::from_reader(BufReader::new(File::open(path)?))?)
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let mut file = File::create(path)?;
    serde_json::to_writer_pretty(&mut file, value)?;
    file.write_all(b"\n")?;
    Ok(())
}

fn write_script(path: &Path, content: &str, executable: bool) -> Result<()> {
    fs::write(path, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut permissions = path.metadata()?.permissions();
        let mode = permissions.mode();
        permissions.set_mode(if executable {
            mode | 0o111
        } else {
            mode & !0o111
        });
        fs::set_permissions(path, permissions)?;
    }
    #[cfg(not(unix))]
    let _ = executable;
    Ok(())
}
