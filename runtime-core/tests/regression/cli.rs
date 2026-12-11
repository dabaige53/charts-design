use charts_design_core::runtime::{cli, model, operations, service::Service};
use serde_json::{json, Value};
use std::{fs, path::Path};

fn args(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

fn invoke(root: &Path, values: &[&str]) -> charts_design_core::runtime::error::Result<()> {
    let mut arguments = vec![
        "--project-root".into(),
        root.join("project").to_string_lossy().into_owned(),
        "--runtime-root".into(),
        root.join("runtime").to_string_lossy().into_owned(),
    ];
    arguments.extend(args(values));
    cli::run(&arguments)
}

// @wu-test type=integration | scope=check-dashboard-packages | protects=漏报旧版页面和损坏的包，或检查时修改作者或发布索引
#[test]
fn check_dashboard_packages_reports_repairs_for_both_environments() {
    use rusqlite::{params, Connection};
    use std::process::Command;
    use uuid::Uuid;

    let directory = tempfile::tempdir().unwrap();
    let author = directory.path().join("author");
    let workspace = directory.path().join("workspace");
    let runtime = directory.path().join("runtime");
    let service = Service::new(&runtime, Some(&author)).unwrap();
    service
        .call(
            "dashboard_submit",
            &json!({"dashboardId":"sales","createTitle":"Sales","operations":[
                {"op":"put_source","id":"orders","value":{"kind":"fixture","name":"Orders"}}
            ]}),
        )
        .unwrap();
    let author_index = author.join("dashboards/dashboards.sqlite3");
    let author_db = Connection::open(&author_index).unwrap();
    let relative: String = author_db
        .query_row("SELECT directory FROM dashboard_packages", [], |row| {
            row.get(0)
        })
        .unwrap();
    let author_package = author.join("dashboards").join(relative);
    let mut page: Value =
        serde_json::from_slice(&fs::read(author_package.join("publication.json")).unwrap())
            .unwrap();
    let origin = Uuid::parse_str(page["origin"].as_str().unwrap()).unwrap();
    let published_id = format!("board-{}", Uuid::new_v5(&origin, b"sales"));
    let group = "1".repeat(32);
    let relative = format!("packages/{group}/pages/sales");
    let group_package = workspace.join("packages").join(&group);
    let published_package = workspace.join(&relative);
    fs::create_dir_all(&published_package).unwrap();
    for name in ["dashboard.json", "datasets.json", "data.duckdb"] {
        fs::copy(author_package.join(name), published_package.join(name)).unwrap();
    }
    page["navigationGroup"] = json!("group");
    fs::write(published_package.join("publication.json"), page.to_string()).unwrap();
    let mut group_manifest = json!({
        "formatVersion": 1, "origin": origin.to_string(), "dashboardId": "group",
        "entryPageId": "sales", "pages": ["sales"],
    });
    fs::write(
        group_package.join("publication.json"),
        group_manifest.to_string(),
    )
    .unwrap();
    fs::write(workspace.join(".charts-publication"), "").unwrap();
    let publication_index = workspace.join("current.sqlite3");
    let publication_db = Connection::open(&publication_index).unwrap();
    publication_db
        .execute(
            "CREATE TABLE current_boards(id TEXT, package_path TEXT)",
            [],
        )
        .unwrap();
    publication_db
        .execute(
            "INSERT INTO current_boards VALUES (?, ?)",
            params![published_id, relative],
        )
        .unwrap();

    let check = |flag: &str, root: &Path, ok: bool| {
        let output = Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .args(["check-dashboard-packages", flag])
            .arg(root)
            .output()
            .unwrap();
        let report: Value = serde_json::from_slice(&output.stdout)
            .unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&output.stderr)));
        assert_eq!(output.status.success(), ok, "{report}");
        assert_eq!(report["ok"], ok, "{report}");
        report
    };
    assert_eq!(check("--project-root", &author, true)["checkedPages"], 1);
    assert_eq!(check("--path", &workspace, true)["checkedPages"], 1);

    fs::remove_file(author_package.join("datasets.json")).unwrap();
    group_manifest["entryPageId"] = json!("missing");
    fs::write(
        group_package.join("publication.json"),
        group_manifest.to_string(),
    )
    .unwrap();
    publication_db
        .execute("INSERT INTO current_boards VALUES ('legacy', NULL)", [])
        .unwrap();
    let author_before = fs::read(&author_index).unwrap();
    let publication_before = fs::read(&publication_index).unwrap();
    let author_finding = &check("--project-root", &author, false)["findings"][0];
    assert_eq!(author_finding["pageId"], "sales");
    assert_eq!(author_finding["code"], "INVALID_DOCUMENT");
    assert!(author_finding["repair"]
        .as_str()
        .unwrap()
        .contains("revision"));
    let publication_report = check("--path", &workspace, false);
    let findings = publication_report["findings"].as_array().unwrap();
    assert_eq!(findings.len(), 2);
    assert_eq!(findings[0]["pageId"], published_id);
    assert_eq!(findings[0]["code"], "INVALID_DOCUMENT");
    assert!(findings[0]["repair"]
        .as_str()
        .unwrap()
        .contains("share name"));
    assert_eq!(findings[1]["code"], "PACKAGE_NOT_REGISTERED");
    assert!(findings[1]["repair"]
        .as_str()
        .unwrap()
        .contains("migrate-publication-packages"));
    assert_eq!(fs::read(author_index).unwrap(), author_before);
    assert_eq!(fs::read(publication_index).unwrap(), publication_before);
}

// @wu-test type=integration | scope=audit-project | protects=文件越界、未登记数据或发布配置问题漏报，或审计读取业务行和输出敏感值
#[test]
fn audit_project_reports_anomalies_without_opening_sources() {
    use rusqlite::Connection;
    use std::process::Command;

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let project = root.join("project");
    let service = Service::new(&root.join("runtime"), Some(&project)).unwrap();
    let fields = json!({"amount":{"type":"number"}});
    service.call("dashboard_submit", &json!({
        "dashboardId":"sales","createTitle":"Sales","operations":[
            {"op":"put_source","id":"file-source","value":{"kind":"file","name":"Orders"}},
            {"op":"put_dataset","id":"orders","meta":{"sourceId":"file-source","fields":fields},"rows":[{"amount":42}]}
        ]
    })).unwrap();
    let registry = root.join("live-sources.json");
    fs::write(&registry, serde_json::to_vec(&json!({
        "registered":{"engine":"duckdb","path":root.join("not-an-existing-source.duckdb"),"urlEnv":"AUDIT_PRIVATE_CREDENTIAL"}
    })).unwrap()).unwrap();
    let audit = || {
        let output = Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .arg("--project-root")
            .arg(&project)
            .arg("--runtime-root")
            .arg(root.join("audit-runtime"))
            .arg("audit-project")
            .env("CHARTS_LIVE_SOURCES", &registry)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let stdout = String::from_utf8(output.stdout).unwrap();
        assert!(!stdout.contains("AUDIT_PRIVATE"));
        serde_json::from_str::<Value>(&stdout).unwrap()
    };
    assert_eq!(audit()["status"], "clear");

    let mut doc = service.store.get("sales", false).unwrap();
    doc["manifest"]["sources"]["declared"] = json!({"kind":"declared","name":"Provided figure"});
    doc["manifest"]["datasets"]["manual"] = json!({"sourceId":"declared","fields":fields});
    doc["snapshot"]["datasetRefs"]["manual"] = json!({"version":"a".repeat(64)});
    for (id, name) in [
        ("official-live", "registered"),
        ("unknown-live", "unregistered"),
    ] {
        doc["manifest"]["datasets"][id] = json!({"sourceId":id,"mode":"live","fields":fields});
        doc["manifest"]["sources"][id] = json!({"kind":"query","query":{
            "id":id,"engine":"duckdb","connection":name,"executedAt":"2026-12-10T00:00:00Z",
            "sql":"SELECT 'AUDIT_PRIVATE_SQL'"
        }});
    }
    let db = Connection::open(project.join("dashboards/dashboards.sqlite3")).unwrap();
    let serialized = doc.to_string();
    db.execute(
        "UPDATE boards SET document=? WHERE id='sales'",
        [&serialized],
    )
    .unwrap();

    let publication = project.join("publication/sales");
    fs::create_dir_all(&publication).unwrap();
    fs::write(publication.join("publication.json"), br#"{"files":[".env","missing.jsonl"],"collector":{"entry":"collect.py","interpreter":"python"}}"#).unwrap();
    fs::write(publication.join(".env"), "AUDIT_PRIVATE_CREDENTIAL=test").unwrap();
    fs::write(publication.join("scratch.csv"), "unlisted").unwrap();
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&registry, project.join("outside.json")).unwrap();
        std::os::unix::fs::symlink("missing.csv", project.join("broken.csv")).unwrap();
    }
    let receipt = audit();
    assert_eq!(receipt["status"], "issues");
    assert_eq!(receipt["dashboardsChecked"], 1);
    let findings = receipt["findings"].as_array().unwrap();
    for code in [
        "SOURCE_DECLARATION_ONLY",
        "DATA_VERSION_NOT_REGISTERED",
        "LIVE_SOURCE_NOT_REGISTERED",
        "INVALID_PUBLICATION_FILE",
        "CREDENTIAL_FILE_IN_PUBLICATION",
        "COLLECTOR_ENTRY_NOT_LISTED",
        "UNLISTED_PUBLICATION_FILE",
    ] {
        assert!(
            findings.iter().any(|finding| finding["code"] == code),
            "missing finding {code}: {findings:?}"
        );
    }
    assert!(findings
        .iter()
        .any(|finding| finding["code"] == "INVALID_PUBLICATION_FILE"
            && finding["path"] == "publication/sales/publication.json"
            && finding["location"] == "files[1]"));
    assert!(findings
        .iter()
        .any(|finding| finding["code"] == "LIVE_SOURCE_NOT_REGISTERED"
            && finding["location"] == "manifest.datasets.unknown-live.sourceId"));
    assert!(!findings
        .iter()
        .any(|finding| finding["location"] == "manifest.datasets.official-live.sourceId"));
    #[cfg(unix)]
    for (code, path) in [
        ("LINK_OUTSIDE_PROJECT", "outside.json"),
        ("BROKEN_LINK", "broken.csv"),
    ] {
        assert!(findings
            .iter()
            .any(|finding| finding["code"] == code && finding["path"] == path));
    }
    let after: String = db
        .query_row("SELECT document FROM boards WHERE id='sales'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(after, serialized);
    assert!(!root.join("audit-runtime").exists());
    assert!(!root.join("not-an-existing-source.duckdb").exists());
}

// @wu-test type=integration | scope=migrate-query-data author and publication | protects=升级改动路径、丢失历史查询数据与读者权限，或失败后留下不一致的查询引用
#[test]
fn cli_migrates_legacy_query_data() {
    use charts_design_core::runtime::data::LocalData;
    use rusqlite::{params, Connection};
    use std::process::Command;

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let rows = vec![json!({"amount":4,"region":null}), json!({"amount":7})];
    let fields = json!({"amount":{"type":"number"},"region":{"type":"string"}});
    let mut document = model::apply_operations(
        &model::new_document("sales", "Sales").unwrap(),
        &[
            json!({"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Sales"}}),
            json!({"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":fields},"rows":rows}),
            json!({"op":"put_component","id":"detail","value":{"kind":"table","title":"Sales","datasetId":"sales"}}),
        ],
    )
    .unwrap();
    document["revision"] = json!(1);
    let migrate = |kind: &str, source: &Path, target: Option<&Path>| {
        Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .current_dir(root)
            .args(["migrate-query-data", kind])
            .arg(source)
            .args(target)
            .output()
            .unwrap()
    };
    let author = root.join("author");
    fs::create_dir_all(author.join("dashboards")).unwrap();
    let legacy = LocalData::new(Some(&author.join("data"))).unwrap();
    let mut author_document = document.clone();
    author_document["snapshot"]["datasetRefs"]["sales"] =
        legacy.import_rows(&rows, &fields).unwrap();
    author_document["snapshot"]["datasets"] = json!({});
    let history_rows = vec![json!({"amount":3})];
    let mut saved_document = author_document.clone();
    saved_document["revision"] = json!(2);
    saved_document["snapshot"]["datasetRefs"]["sales"] =
        legacy.import_rows(&history_rows, &fields).unwrap();
    let author_db = author.join("dashboards/dashboards.sqlite3");
    {
        let db = Connection::open(&author_db).unwrap();
        db.execute_batch(
            "CREATE TABLE boards(id TEXT PRIMARY KEY,revision INTEGER,document TEXT);
             CREATE TABLE revisions(board_id TEXT,revision INTEGER,created_at TEXT,action TEXT,document TEXT);
             CREATE TABLE releases(id INTEGER PRIMARY KEY,board_id TEXT,revision INTEGER,created_at TEXT,document TEXT);",
        )
        .unwrap();
        db.execute(
            "INSERT INTO revisions VALUES ('sales',2,'2026-12-01','save',?)",
            [saved_document.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO releases VALUES (1,'sales',2,'2026-12-01',?)",
            [saved_document.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO boards VALUES ('sales',1,?)",
            [author_document.to_string()],
        )
        .unwrap();
    }
    assert!(!migrate("author", &author, Some(&author.join("nested")))
        .status
        .success());
    assert!(!author.join("nested").exists());
    let author_out = root.join("author-updated");
    let publication = root.join("publication");
    fs::create_dir(&publication).unwrap();
    let publication_db = publication.join("current.sqlite3");
    {
        let db = Connection::open(&publication_db).unwrap();
        db.execute_batch(
            "CREATE TABLE current_boards(id TEXT,access_key TEXT,bundle BLOB,page BLOB,generation TEXT);
             CREATE TABLE saved_queries(id TEXT);
             INSERT INTO saved_queries VALUES ('saved-filter');",
        )
        .unwrap();
        db.execute(
            "INSERT INTO current_boards VALUES ('sales','fixture-key',?,?,'generation')",
            params![
                serde_json::to_vec(&json!({ "document": document })).unwrap(),
                serde_json::to_vec(&document).unwrap()
            ],
        )
        .unwrap();
    }
    let publication_out = root.join("publication-updated");
    for (kind, source, target, source_db) in [
        ("author", &author, &author_out, &author_db),
        (
            "publication",
            &publication,
            &publication_out,
            &publication_db,
        ),
    ] {
        let original = fs::read(source_db).unwrap();
        let outcome = migrate(kind, source, Some(target));
        assert!(
            outcome.status.success(),
            "{}",
            String::from_utf8_lossy(&outcome.stderr)
        );
        let receipt: Value = serde_json::from_slice(&outcome.stdout).unwrap();
        assert_eq!(receipt["boards"], 1);
        assert_eq!(receipt["datasets"], 1);
        assert_eq!(receipt["rows"], 2);
        assert_eq!(receipt["output"], json!(target.canonicalize().unwrap()));
        assert_eq!(fs::read(source_db).unwrap(), original);
        assert!(!migrate(kind, source, Some(target)).status.success());
        if kind == "author" {
            let mut broken = saved_document.clone();
            broken["snapshot"]["datasetRefs"]["sales"]["version"] = json!("0".repeat(64));
            let db = Connection::open(source_db).unwrap();
            db.execute(
                "INSERT INTO revisions VALUES ('sales',3,'2026-12-01','save',?)",
                [broken.to_string()],
            )
            .unwrap();
            assert!(!migrate(kind, source, None).status.success());
            let reference = &author_document["snapshot"]["datasetRefs"]["sales"];
            assert_eq!(
                legacy
                    .describe(reference["version"].as_str().unwrap())
                    .unwrap(),
                *reference
            );
            assert_eq!(
                db.query_row("SELECT document FROM boards WHERE id='sales'", [], |row| {
                    row.get::<_, String>(0)
                })
                .unwrap(),
                author_document.to_string()
            );
            db.execute("DELETE FROM revisions WHERE revision=3", [])
                .unwrap();
        }
        let outcome = migrate(kind, source, None);
        assert!(
            outcome.status.success(),
            "{}",
            String::from_utf8_lossy(&outcome.stderr)
        );
        let receipt: Value = serde_json::from_slice(&outcome.stdout).unwrap();
        assert_eq!(receipt["output"], json!(source.canonicalize().unwrap()));
        assert!(source.join("data/data.duckdb").is_file());
        let repeated = migrate(kind, source, None);
        assert!(
            repeated.status.success(),
            "{}",
            String::from_utf8_lossy(&repeated.stderr)
        );
        let receipt: Value = serde_json::from_slice(&repeated.stdout).unwrap();
        assert_eq!(receipt["rows"], 0);
    }
    let service = Service::new(&root.join("runtime"), Some(&author)).unwrap();
    let result = service
        .call(
            "component_data",
            &json!({"dashboardId":"sales","componentId":"detail"}),
        )
        .unwrap();
    assert_eq!(result["rows"], json!(rows));
    let history_db = Connection::open(&author_db).unwrap();
    for table in ["revisions", "releases"] {
        let raw: String = history_db
            .query_row(
                &format!("SELECT document FROM {table} WHERE board_id='sales' AND revision=2"),
                [],
                |row| row.get(0),
            )
            .unwrap();
        let doc: Value = serde_json::from_str(&raw).unwrap();
        let reference = &doc["snapshot"]["datasetRefs"]["sales"];
        assert_eq!(
            service
                .store
                .data
                .describe(reference["version"].as_str().unwrap())
                .unwrap(),
            *reference
        );
        let result = service
            .store
            .data
            .rows(reference, &[], None, &[], 0, 10, "")
            .unwrap();
        assert_eq!(result["rows"], json!(history_rows));
    }

    let db = Connection::open(&publication_db).unwrap();
    let (key, bundle, page): (String, Vec<u8>, Vec<u8>) = db
        .query_row(
            "SELECT access_key,bundle,page FROM current_boards WHERE id='sales'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(key, "fixture-key");
    assert_eq!(
        db.query_row("SELECT id FROM saved_queries", [], |row| row
            .get::<_, String>(0))
            .unwrap(),
        "saved-filter"
    );
    let page: Value = serde_json::from_slice(&page).unwrap();
    assert_eq!(page["dataQueryEndpoint"], "read/generation");
    assert!(page["snapshot"].get("datasets").is_none());
    let bundle: Value = serde_json::from_slice(&bundle).unwrap();
    let migrated = LocalData::new_query_store(&publication.join("data")).unwrap();
    let mut publication_rows = Vec::new();
    migrated
        .for_each_row(
            &bundle["document"]["snapshot"]["datasetRefs"]["sales"],
            &[],
            None,
            &[],
            "",
            |row| {
                publication_rows.push(row);
                Ok(())
            },
        )
        .unwrap();
    assert_eq!(publication_rows, rows);
}

// @wu-test type=boundary | scope=native CLI parsing | protects=invalid numeric arguments or command-specific options reach stateful operations
#[test]
fn cli_rejects_invalid_flags_and_preserves_repeated_and_literal_arguments() {
    for input in [
        vec![],
        vec!["unknown"],
        vec!["init"],
        vec!["init", "board", "--demo=true"],
        vec!["get", "board", "--title", "changed"],
        vec!["serve", "--port", "65536"],
        vec!["serve", "--port", "-1"],
        vec!["serve", "--port", "NaN"],
        vec!["serve", "--idle-timeout", "-1"],
        vec!["serve", "--idle-timeout", "NaN"],
        vec!["share", "project", "board", "--hours", "0"],
        vec!["patch", "board", "--expected", "0"],
        vec!["remote", "upload", "--concurrency", "5"],
        vec!["remote", "upload", "--concurrency", "0"],
        vec!["remote", "delete"],
        vec!["init", "board", "--title"],
    ] {
        assert_eq!(
            cli::parse(&args(&input)).unwrap_err().code,
            "INVALID_ARGUMENT",
            "{input:?}"
        );
    }
    let parsed = cli::parse(&args(&[
        "server",
        "--token",
        "one",
        "--token=two",
        "--allowed-host",
        "localhost",
        "--allowed-host=127.0.0.1",
        "--port=0",
        "--stateless",
        "--insecure-no-auth",
    ]))
    .unwrap();
    assert_eq!(parsed["token"], json!(["one", "two"]));
    assert_eq!(parsed["allowed_host"], json!(["localhost", "127.0.0.1"]));
    assert_eq!(parsed["port"], 0);
    assert_eq!(parsed["stateless"], true);
    assert_eq!(parsed["insecure_no_auth"], true);
    assert_eq!(
        cli::parse(&args(&["init", "--", "--literal"])).unwrap()["id"],
        "--literal"
    );
    assert_eq!(
        cli::parse(&args(&["validate", "--file=board.json"])).unwrap()["file"],
        "board.json"
    );
    assert_eq!(
        cli::parse(&args(&["share", "sales", "board", "--hours=0.5"])).unwrap()["project"],
        "sales"
    );
    assert_eq!(
        cli::parse(&args(&["mcp", "--idle-timeout", "0"])).unwrap()["idle_timeout"],
        0.0
    );
    assert_eq!(
        cli::parse(&args(&[
            "migrate-project",
            "--board",
            "one",
            "--board",
            "two",
            "--apply"
        ]))
        .unwrap()["board"],
        json!(["one", "two"])
    );
}

// @wu-test type=integration | scope=native CLI submit | protects=one operation file creates and edits a readable dashboard while stale revisions leave saved data intact
#[test]
fn cli_submits_new_and_existing_dashboard_operations() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let operations = root.join("operations.json");
    fs::write(&operations, br#"[{"op":"set_status","value":"fixture"}]"#).unwrap();
    let file = operations.to_str().unwrap();
    invoke(
        root,
        &["submit", "sales", "--title", "Sales", "--file", file],
    )
    .unwrap();
    let service = Service::new(&root.join("runtime"), Some(&root.join("project"))).unwrap();
    let created = service.store.readable("sales").unwrap();
    assert_eq!(created["manifest"]["title"], "Sales");
    let revision = created["revision"].as_i64().unwrap().to_string();
    fs::write(
        &operations,
        br#"[{"op":"set_title","value":"Monthly sales"}]"#,
    )
    .unwrap();
    let args = ["submit", "sales", "--expected", &revision, "--file", file];
    invoke(root, &args).unwrap();
    assert_eq!(invoke(root, &args).unwrap_err().code, "REVISION_CONFLICT");
    assert_eq!(
        service.store.readable("sales").unwrap()["manifest"]["title"],
        "Monthly sales"
    );
}

// @wu-test type=integration | scope=native CLI authoring | protects=CLI patches, saved revisions and exports diverge from the shared runtime
#[test]
fn cli_edits_saves_restores_and_exports_the_same_project() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    invoke(root, &["init", "sales", "--title", "Sales"]).unwrap();
    let service = Service::new(&root.join("runtime"), Some(&root.join("project"))).unwrap();
    assert_eq!(
        service.store.get("sales", false).unwrap()["manifest"]["title"],
        "Sales"
    );
    let operations = root.join("operations.json");
    fs::write(&operations, serde_json::to_vec(&json!([
        {"op":"set_title","value":"Updated sales"},
        {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Sales"}},
        {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{"amount":{"type":"number"}}},"rows":[{"amount":10},{"amount":20}]},
        {"op":"put_component","id":"detail","value":{"kind":"table","title":"Details","datasetId":"sales"}}
    ])).unwrap()).unwrap();
    invoke(
        root,
        &[
            "patch",
            "sales",
            "--expected",
            "1",
            "--file",
            operations.to_str().unwrap(),
        ],
    )
    .unwrap();
    assert_eq!(service.store.get("sales", false).unwrap()["revision"], 2);
    assert_eq!(
        invoke(
            root,
            &[
                "patch",
                "sales",
                "--expected",
                "1",
                "--file",
                operations.to_str().unwrap()
            ]
        )
        .unwrap_err()
        .code,
        "REVISION_CONFLICT"
    );
    let request = root.join("submit.json");
    fs::write(&request, br#"{"dashboardId":"sales","expectedRevision":2}"#).unwrap();
    invoke(
        root,
        &[
            "call",
            "dashboard_submit",
            "--json-file",
            request.to_str().unwrap(),
        ],
    )
    .unwrap();
    for command in ["list", "catalog", "contract"] {
        invoke(root, &[command]).unwrap();
    }
    for command in ["get", "validate", "history"] {
        invoke(root, &[command, "sales"]).unwrap();
    }
    let output = root.join("exports/sales.json");
    invoke(
        root,
        &[
            "export",
            "sales",
            "--format",
            "json",
            "--output",
            output.to_str().unwrap(),
        ],
    )
    .unwrap();
    let exported: Value = serde_json::from_slice(&fs::read(&output).unwrap()).unwrap();
    assert_eq!(exported["manifest"]["title"], "Updated sales");
    assert_eq!(
        exported["snapshot"]["datasets"]["sales"],
        json!([{"amount":10},{"amount":20}])
    );
    invoke(root, &["validate", "--file", output.to_str().unwrap()]).unwrap();
    let csv = root.join("exports/sales.csv");
    invoke(
        root,
        &[
            "export",
            "sales",
            "--format",
            "csv",
            "--dataset",
            "sales",
            "--output",
            csv.to_str().unwrap(),
        ],
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(csv).unwrap(),
        "\u{feff}amount\r\n10\r\n20\r\n"
    );
    let html = root.join("exports/sales.html");
    invoke(
        root,
        &["export", "sales", "--output", html.to_str().unwrap()],
    )
    .unwrap();
    assert!(fs::read_to_string(html).unwrap().contains("Updated sales"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(output).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    service.call("dashboard_patch", &json!({"dashboardId":"sales","expectedRevision":2,"operations":[{"op":"set_title","value":"Draft"}]})).unwrap();
    invoke(
        root,
        &["restore", "sales", "--expected", "3", "--revision", "2"],
    )
    .unwrap();
    assert_eq!(
        service.store.get("sales", false).unwrap()["manifest"]["title"],
        "Updated sales"
    );
}

// @wu-test type=integration | scope=native CLI creation modes | protects=report initialization and explicit demos accidentally share or lose content
#[test]
fn cli_report_import_and_invalid_requests_preserve_project_state() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    invoke(
        root,
        &["init", "report", "--mode", "report", "--title", "Research"],
    )
    .unwrap();
    invoke(root, &["init", "demo", "--demo"]).unwrap();
    invoke(root, &["init", "report-demo", "--demo", "--mode", "report"]).unwrap();
    let service = Service::new(&root.join("runtime"), Some(&root.join("project"))).unwrap();
    assert_eq!(
        service.store.get("report", false).unwrap()["manifest"]["viewMode"],
        "report"
    );
    assert_eq!(
        service.store.get("report", false).unwrap()["manifest"]["components"],
        json!({})
    );
    assert!(
        !service.store.get("demo", false).unwrap()["manifest"]["components"]
            .as_object()
            .unwrap()
            .is_empty()
    );
    let doc = model::new_document("imported", "Imported").unwrap();
    let path = root.join("imported.json");
    fs::write(&path, serde_json::to_vec(&doc).unwrap()).unwrap();
    invoke(
        root,
        &["import", "imported", "--file", path.to_str().unwrap()],
    )
    .unwrap();
    assert_eq!(
        service.store.get("imported", false).unwrap()["manifest"]["title"],
        "Imported"
    );
    for input in [
        vec!["init", "invalid", "--mode", "unknown"],
        vec!["serve", "--view"],
        vec![
            "export",
            "imported",
            "--format",
            "pdf",
            "--output",
            path.to_str().unwrap(),
        ],
    ] {
        assert_eq!(invoke(root, &input).unwrap_err().code, "INVALID_ARGUMENT");
    }
    assert_eq!(
        invoke(
            root,
            &["call", "not_a_tool", "--json-file", path.to_str().unwrap()]
        )
        .unwrap_err()
        .code,
        "UNKNOWN_TOOL"
    );
    assert!(service.store.get("invalid", false).is_err());
    cli::run(&args(&["--help"])).unwrap();
    cli::run(&args(&["--version"])).unwrap();
    assert_eq!(
        cli::run(&args(&[
            "--root",
            root.join("standalone").to_str().unwrap(),
            "init",
            "missing-project"
        ]))
        .unwrap_err()
        .code,
        "PROJECT_REQUIRED"
    );
}

// @wu-test type=integration | scope=workspace import | protects=legacy chart/KPI/table source and layout are lost or file references escape the workspace
#[test]
fn workspace_import_retains_original_content_and_bounds_paths() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    for (name, value) in [
        (
            "dashboard.json",
            json!({"schemaVersion":1,"meta":{"title":"Legacy"},"components":{"charts":["chart.json","wide.json"],"kpis":["kpi.json"],"table":"table.json","filters":"filters.json"}}),
        ),
        (
            "chart.json",
            json!({"id":"trend","title":"Trend","code":"custom-trend","renderer":"echarts","type":"line","data":{"values":[1,2]},"echarts":{"xAxis":{"type":"category","data":["A","B"]},"yAxis":{"type":"value"},"series":[{"type":"line","data":[1,2]}]}}),
        ),
        (
            "wide.json",
            json!({"id":"wide","title":"Wide","colSpan":2,"code":"custom-wide","renderer":"html","html":"<div>Wide</div>"}),
        ),
        (
            "kpi.json",
            json!({"id":"revenue","type":"mc01","label":"Revenue","value":"30"}),
        ),
        (
            "table.json",
            json!({"id":"detail","title":"Details","columns":[{"key":"v","label":"Value"}],"rows":[{"v":30}]}),
        ),
        ("filters.json", json!([{"id":"region","values":["East"]}])),
    ] {
        fs::write(root.join(name), serde_json::to_vec(&value).unwrap()).unwrap();
    }
    let (doc, notes) = cli::import_workspace(root, "legacy").unwrap();
    assert_eq!(
        doc["manifest"]["components"]["trend"]["config"]["data"],
        json!({"values":[1, 2]})
    );
    assert_eq!(
        doc["manifest"]["originalWorkspace"]["filters"][0]["values"],
        json!(["East"])
    );
    assert!(!notes.as_array().unwrap().is_empty());
    assert_eq!(doc["manifest"]["layout"]["desktop"][0]["id"], "revenue");
    assert!(doc["manifest"]["layout"]["mobile"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p["w"] == 4));
    invoke(
        root,
        &[
            "import-workspace",
            "legacy",
            "--path",
            root.to_str().unwrap(),
        ],
    )
    .unwrap();
    #[cfg(unix)]
    {
        let outside = tempfile::NamedTempFile::new().unwrap();
        fs::remove_file(root.join("chart.json")).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("chart.json")).unwrap();
        assert_eq!(
            cli::import_workspace(root, "unsafe").unwrap_err().code,
            "PATH_OUTSIDE_WORKSPACE"
        );
    }
    fs::write(root.join("dashboard.json"), br#"{"schemaVersion":2}"#).unwrap();
    assert_eq!(
        cli::import_workspace(root, "invalid").unwrap_err().code,
        "INVALID_ARGUMENT"
    );
}

// @wu-test type=boundary | scope=native remote endpoint configuration | protects=credentials are sent to insecure URLs or invalid configuration creates an apparent successful output
#[test]
fn remote_cli_rejects_insecure_endpoints_and_missing_credentials() {
    let directory = tempfile::tempdir().unwrap();
    let output = directory.path().join("result.json");
    for (endpoint, token, expected) in [
        ("", "test-token", "CHARTS_MCP_URL must"),
        (
            "http://127.0.0.1:9/mcp",
            "test-token",
            "CHARTS_MCP_URL must",
        ),
        (
            "https://user:secret@127.0.0.1:9/mcp",
            "test-token",
            "CHARTS_MCP_URL must",
        ),
        (
            "https://127.0.0.1:9/mcp#fragment",
            "test-token",
            "CHARTS_MCP_URL must",
        ),
        ("https://127.0.0.1:9/mcp", "", "CHARTS_SERVER_TOKENS must"),
        (
            "https://127.0.0.1:9/mcp",
            "test\r\ntoken",
            "CHARTS_SERVER_TOKENS must",
        ),
        (
            "https://127.0.0.1:9/mcp",
            "test-token",
            "Could not confirm the MCP response",
        ),
    ] {
        let result = std::process::Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .args([
                "remote",
                "read",
                "--project",
                "project",
                "--dashboard",
                "sales",
                "--output",
            ])
            .arg(&output)
            .env("CHARTS_MCP_URL", endpoint)
            .env("CHARTS_SERVER_TOKENS", token)
            .env("NO_PROXY", "127.0.0.1")
            .output()
            .unwrap();
        assert!(!result.status.success(), "{endpoint}");
        let error = String::from_utf8(result.stderr).unwrap();
        assert!(error.contains(expected), "{error}");
        assert!(!output.exists());
        assert!(result.stdout.is_empty());
        assert!(!error.contains("user:secret"));
    }
}

// @wu-test type=boundary | scope=operator commands | protects=malformed maintenance arguments initiate storage or network operations
#[test]
fn invalid_maintenance_arguments_fail_before_side_effects() {
    for args in [
        vec!["cleanup", "extra"],
        vec!["cleanup-server", "extra"],
        vec!["migrate-cos"],
        vec!["healthcheck", "--wait-seconds", "NaN"],
    ] {
        let args: Vec<_> = args.into_iter().map(String::from).collect();
        assert_eq!(
            operations::run(&args).unwrap().unwrap_err().code,
            "INVALID_ARGUMENT"
        );
    }
    assert!(operations::run(&["dashboard_get".into()]).is_none());
}
