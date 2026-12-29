use charts_design_core::runtime::{
    contract, page_annotations, project_store,
    publication::{DashboardBundle, PageBundle},
    publication_server::{Settings, Workspace},
    service::Service,
};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    net::SocketAddr,
    path::Path,
};

fn current_uid() -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let f = tempfile::tempfile().unwrap();
        f.metadata().unwrap().uid()
    }
    #[cfg(not(unix))]
    {
        1000
    }
}

fn open_test_workspace(base: &Path) -> Workspace {
    let ws_root = base.join("pub-workspace");
    let run_root = base.join("pub-run");
    let settings = Settings {
        root: ws_root,
        run_root,
        service_uid: current_uid(),
        listen: "127.0.0.1:0".parse::<SocketAddr>().unwrap(),
        public_url: "http://127.0.0.1:9999".to_owned(),
        manager_token_env: None,
        manager_token: Some("test-manager-token-0123456789abcdef".to_owned()),
        reader_token_env: None,
        runner: None,
    };
    Workspace::open(settings).unwrap()
}

fn sample_page_ops(dataset_id: &str, rev_value: f64) -> Vec<serde_json::Value> {
    vec![
        json!({"op":"put_source","id":"src","value":{"kind":"fixture","name":"Sales data"}}),
        json!({"op":"put_dataset","id":dataset_id,"meta":{"sourceId":"src","fields":{"month":{"type":"string"},"revenue":{"type":"number"}}},"rows":[{"month":"2026-01","revenue":rev_value},{"month":"2026-02","revenue":rev_value + 20.0}]}),
        json!({"op":"put_metric","id":"rev","value":{"datasetId":dataset_id,"field":"revenue","aggregation":"sum","label":"营收","unit":"万元","definition":"按月汇总营收","status":"unverified"}}),
        json!({"op":"put_component","id":"kpi_rev","value":{"kind":"kpi","title":"总营收","datasetId":dataset_id,"measures":["rev"]}}),
        json!({"op":"set_layout","breakpoint":"desktop","value":[{"id":"kpi_rev","x":0,"y":0,"w":4,"h":4}]}),
        json!({"op":"set_layout","breakpoint":"tablet","value":[{"id":"kpi_rev","x":0,"y":0,"w":4,"h":4}]}),
        json!({"op":"set_layout","breakpoint":"mobile","value":[{"id":"kpi_rev","x":0,"y":0,"w":4,"h":4}]}),
    ]
}

// @wu-test type=boundary | scope=MCP contract and retired tools | protects=retired migration or backup tools leaking into MCP contract or dispatch
#[test]
fn mcp_contract_excludes_retired_tools_and_rejects_legacy_directory() {
    let defs = contract::tool_definitions(false, true);
    let names: BTreeSet<&str> = defs.iter().filter_map(|d| d["name"].as_str()).collect();
    for retired in [
        "dashboard_migrate",
        "dashboard_migration_rollback",
        "dashboard_patch",
        "dashboard_checkpoint",
        "dashboard_history",
        "dashboard_restore",
        "dashboard_version_status",
        "dashboard_share_revoke",
    ] {
        assert!(!names.contains(retired), "Retired tool leaked: {retired}");
        assert!(contract::tool_schema(retired).is_none());
    }
    assert!(names.contains("dashboard_init"));
    assert!(names.contains("page_create"));
    assert!(names.contains("page_submit"));
    assert!(names.contains("page_feedback_sync"));

    // Opening a legacy directory must fail with INVALID_PROJECT_FORMAT and leave it untouched.
    let tmp = tempfile::tempdir().unwrap();
    let legacy = tmp.path().join("legacy-proj");
    fs::create_dir_all(legacy.join("dashboards")).unwrap();
    fs::write(legacy.join("dashboards/dashboards.sqlite3"), b"legacy-db").unwrap();
    fs::write(
        legacy.join("charts-project.json"),
        r#"{"history":{"keepCheckpoints":100}}"#,
    )
    .unwrap();

    let err = Service::new(&tmp.path().join("rt"), Some(&legacy))
        .err()
        .expect("legacy dir must be rejected");
    assert_eq!(err.code, "INVALID_PROJECT_FORMAT");
    assert_eq!(
        fs::read(legacy.join("dashboards/dashboards.sqlite3")).unwrap(),
        b"legacy-db"
    );
    assert!(!legacy.join("pages").exists());
}

// @wu-test type=behavior | scope=standard author working tree | protects=auto-creating optional directories, mirror files, or backups during authoring
#[test]
fn blank_init_and_page_save_keep_minimal_tree_and_no_mirrors() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("sales-overview");
    fs::create_dir_all(project.join("scripts")).unwrap();
    fs::write(project.join("scripts/check.py"), "print('ok')\n").unwrap();
    fs::write(project.join(".gitignore"), "data/\n").unwrap();

    let svc = Service::new(&tmp.path().join("rt"), Some(&project)).unwrap();
    let init = svc
        .call(
            "dashboard_init",
            &json!({"dashboardId":"sales-overview","title":"销售总览","pageId":"overview","pageTitle":"总览"}),
        )
        .unwrap();
    assert_eq!(init["ok"], true);
    assert!(project.join("charts-project.json").is_file());
    assert!(project.join("pages/overview/page.json").is_file());
    // Optional directories & data & annotations must NOT be auto-created on blank init.
    for absent in [
        "data",
        "dashboards",
        "collector",
        "pages/overview/annotations.sqlite3",
        "pages/overview/datasets",
        "pages/overview/sql",
        "pages/overview/metrics",
        "pages/overview/assets",
    ] {
        assert!(
            !project.join(absent).exists(),
            "unexpected path created: {absent}"
        );
    }
    // User files remain untouched.
    assert_eq!(
        fs::read_to_string(project.join(".gitignore")).unwrap(),
        "data/\n"
    );
    assert_eq!(
        fs::read_to_string(project.join("scripts/check.py")).unwrap(),
        "print('ok')\n"
    );

    // Edit page directly updates formal page.json and lazily creates data/ when dataset is imported.
    let saved = svc
        .call(
            "page_submit",
            &json!({"pageId":"overview","expectedRevision":1,"operations":sample_page_ops("monthly_sales", 100.0)}),
        )
        .unwrap();
    assert_eq!(saved["ok"], true);
    assert_eq!(saved["revision"], 2);
    assert!(project.join("data/data.sqlite3").is_file());
    assert!(project.join("data/data.duckdb").is_file());
    assert!(!project.join("dashboards").exists());
    assert!(!project.join("pages/overview/draft.json").exists());
    let persisted: serde_json::Value =
        serde_json::from_slice(&fs::read(project.join("pages/overview/page.json")).unwrap())
            .unwrap();
    assert_eq!(persisted["revision"], 2);
    assert!(persisted["manifest"]["components"]["kpi_rev"].is_object());
    // Metrics and dataset definitions are externalized to standalone files by default.
    assert_eq!(
        persisted["manifest"]["metrics"]["rev"],
        json!({"definitionFile": "metrics/rev.json"})
    );
    assert_eq!(
        persisted["manifest"]["datasets"]["monthly_sales"],
        json!({"definitionFile": "datasets/monthly_sales.json"})
    );
    assert!(project.join("pages/overview/metrics/rev.json").is_file());
    assert!(project
        .join("pages/overview/datasets/monthly_sales.json")
        .is_file());

    // Editing standalone metric file directly is picked up on read without modifying page.json.
    let metric_path = project.join("pages/overview/metrics/rev.json");
    let mut metric_json: serde_json::Value =
        serde_json::from_slice(&fs::read(&metric_path).unwrap()).unwrap();
    metric_json["definition"] = json!("独立指标文件中的更新口径");
    fs::write(
        &metric_path,
        serde_json::to_vec_pretty(&metric_json).unwrap(),
    )
    .unwrap();
    let reloaded = svc
        .call("page_get", &json!({"pageId": "overview"}))
        .unwrap();
    assert_eq!(
        reloaded["document"]["manifest"]["metrics"]["rev"]["definition"],
        "独立指标文件中的更新口径"
    );
}

// @wu-test type=integration | scope=single-to-multi-page publication and annotations | protects=fixed URL rotation on page addition, reader annotation loss, or duplicate rows on publish retry
#[test]
fn publish_expand_pages_annotations_and_atomic_collection() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("sales-overview");
    let svc = Service::new(&tmp.path().join("rt"), Some(&project)).unwrap();

    svc.call(
        "dashboard_init",
        &json!({"dashboardId":"sales-overview","title":"销售总览","pageId":"overview","pageTitle":"总览"}),
    )
    .unwrap();
    svc.call(
        "page_submit",
        &json!({"pageId":"overview","expectedRevision":1,"operations":sample_page_ops("monthly_sales", 100.0)}),
    )
    .unwrap();

    // Add 1 private + 1 public author annotation.
    svc.call(
        "page_annotations_update",
        &json!({"pageId":"overview","append":{"id":"a-priv","componentId":"kpi_rev","text":"内部复核","visibility":"private","createdAt":"2026-12-11T00:00:00Z"}}),
    )
    .unwrap();
    svc.call(
        "page_annotations_update",
        &json!({"pageId":"overview","append":{"id":"a-pub","componentId":"kpi_rev","text":"含税口径","visibility":"public","createdAt":"2026-12-11T00:01:00Z"}}),
    )
    .unwrap();

    let ws = open_test_workspace(tmp.path());
    let pub_svc = ws.dashboard_service("sales-overview").unwrap();

    // Helper to build bundle directly from author project and mirror data into published DuckDB.
    let build_bundle = |svc: &Service| -> DashboardBundle {
        let manifest = svc.store.manifest().unwrap();
        let mut pages = Vec::new();
        for p in &manifest.pages {
            let mut doc = svc.store.get(&p.id, false).unwrap();
            // Copy author datasets into published workspace DuckDB (simulating publication.duckdb handoff).
            if let Some(refs) = doc["snapshot"]["datasetRefs"].as_object().cloned() {
                for (ds_id, r) in refs {
                    let rows = svc.store.data.all_rows(&r).unwrap();
                    let imported = pub_svc.store.data.import_rows(&rows, &r["fields"]).unwrap();
                    doc["snapshot"]["datasetRefs"][&ds_id] = imported;
                }
            }
            let public_annotations = svc.store.public_author_annotations(&p.id).unwrap();
            pages.push(PageBundle {
                page_id: p.id.clone(),
                title: p.title.clone(),
                document: doc,
                files_base64: BTreeMap::new(),
                public_annotations,
            });
        }
        DashboardBundle {
            dashboard_id: manifest.dashboard_id,
            title: manifest.title,
            default_page: manifest.default_page,
            page_order: manifest.pages.into_iter().map(|p| p.id).collect(),
            product: "Sales".to_owned(),
            pages,
            collector: None,
            collector_files: BTreeMap::new(),
            executable_files: BTreeSet::new(),
        }
    };

    // 1. Single-page first publish
    let r1 = ws.publish_dashboard(&build_bundle(&svc), None).unwrap();
    let url1 = r1["viewUrl"].as_str().unwrap().to_owned();
    assert_eq!(r1["publicationVersion"], "v1");
    assert_eq!(r1["pageOrder"], json!(["overview"]));
    let pub_ann_path = ws
        .dashboard_dir("sales-overview")
        .join("pages/overview/annotations.sqlite3");
    let pub_notes_v1 = page_annotations::list(&pub_ann_path, None, None).unwrap();
    // Only the public author annotation is published; private stays author-only.
    assert_eq!(pub_notes_v1.len(), 1);
    assert_eq!(pub_notes_v1[0]["id"], "a-pub");
    assert_eq!(pub_notes_v1[0]["origin"], "author");

    // 2. Reader adds feedback annotation on published page (recorded with sourcePublicationVersion = v1).
    page_annotations::append(
        &pub_ann_path,
        json!({"id":"r-1","componentId":"kpi_rev","text":"二月数据偏高请复核","createdAt":"2026-12-11T01:00:00Z"}),
        "reader",
        "public",
        Some("v1"),
        Some(200),
    )
    .unwrap();

    // 3. Expand single-page Dashboard to multi-page, reorder, rename title, update author public note, republish + retry.
    svc.call("page_create", &json!({"pageId":"detail","title":"明细页"}))
        .unwrap();
    svc.call(
        "page_submit",
        &json!({"pageId":"detail","expectedRevision":1,"operations":sample_page_ops("monthly_sales", 100.0)}),
    )
    .unwrap();
    svc.call(
        "dashboard_update",
        &json!({"title":"销售总览（新版）","pageOrder":["detail","overview"],"defaultPage":"overview"}),
    )
    .unwrap();

    let bundle_v2 = build_bundle(&svc);
    let r2 = ws.publish_dashboard(&bundle_v2, None).unwrap();
    let r3_retry = ws.publish_dashboard(&bundle_v2, None).unwrap();
    // Fixed reader URL MUST remain identical across single->multi page expansion, reorder, and title change!
    assert_eq!(r2["viewUrl"].as_str().unwrap(), url1);
    assert_eq!(r3_retry["viewUrl"].as_str().unwrap(), url1);
    assert_eq!(r2["pageOrder"], json!(["detail", "overview"]));
    assert_eq!(r2["defaultPage"], "overview");

    // Verify published page annotations: author public note preserved, reader feedback preserved, zero duplicates on retry.
    let pub_notes_after = page_annotations::list(&pub_ann_path, None, None).unwrap();
    assert_eq!(pub_notes_after.len(), 2);
    let reader_note = pub_notes_after.iter().find(|n| n["id"] == "r-1").unwrap();
    assert_eq!(reader_note["origin"], "reader");
    assert_eq!(reader_note["sourcePublicationVersion"], "v1");
    assert_eq!(reader_note["componentId"], "kpi_rev");

    // 4. Author syncs reader feedback back to author page annotations.sqlite3 (idempotent).
    let fb = ws
        .page_reader_feedback("sales-overview", "overview")
        .unwrap();
    let reader_list = fb["annotations"].as_array().unwrap();
    let sync1 = svc
        .store
        .sync_reader_feedback("overview", reader_list)
        .unwrap();
    let sync2 = svc
        .store
        .sync_reader_feedback("overview", reader_list)
        .unwrap();
    assert_eq!(sync1["inserted"], 1);
    assert_eq!(sync2["inserted"], 0);
    assert_eq!(sync2["unchanged"], 1);
    let author_all = svc
        .call("page_annotations", &json!({"pageId":"overview"}))
        .unwrap();
    assert_eq!(author_all["count"], 3); // a-priv + a-pub + synced r-1

    // 5. Atomic Dashboard-wide collection: valid run updates BOTH pages to the same dataVersion; failed run preserves previous version.
    let good_out = tmp.path().join("col-good");
    fs::create_dir_all(&good_out).unwrap();
    fs::write(
        good_out.join("dataset-monthly_sales.ndjson"),
        "{\"month\":\"2026-01\",\"revenue\":300}\n{\"month\":\"2026-02\",\"revenue\":400}\n",
    )
    .unwrap();
    let col_ok = ws
        .apply_collected_output("sales-overview", &good_out, "manual")
        .unwrap();
    let good_data_version = col_ok["dataVersion"].as_str().unwrap().to_owned();
    assert!(!good_data_version.is_empty());
    let overview_pub: serde_json::Value = serde_json::from_slice(
        &fs::read(
            ws.dashboard_dir("sales-overview")
                .join("pages/overview/page.json"),
        )
        .unwrap(),
    )
    .unwrap();
    let detail_pub: serde_json::Value = serde_json::from_slice(
        &fs::read(
            ws.dashboard_dir("sales-overview")
                .join("pages/detail/page.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(overview_pub["dataVersion"], good_data_version);
    assert_eq!(detail_pub["dataVersion"], good_data_version);

    // Failed collection (corrupt row type) must fail cleanly without touching published pages.
    let bad_out = tmp.path().join("col-bad");
    fs::create_dir_all(&bad_out).unwrap();
    fs::write(
        bad_out.join("dataset-monthly_sales.ndjson"),
        "{\"month\":\"2026-01\",\"revenue\":\"NOT_A_NUMBER\"}\n",
    )
    .unwrap();
    assert!(ws
        .apply_collected_output("sales-overview", &bad_out, "manual")
        .is_err());
    let overview_after_fail: serde_json::Value = serde_json::from_slice(
        &fs::read(
            ws.dashboard_dir("sales-overview")
                .join("pages/overview/page.json"),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(overview_after_fail["dataVersion"], good_data_version);

    // Verify published workspace directory layout matches spec.
    assert!(ws.root.join("current.sqlite3").is_file());
    assert!(ws.run_root.join("operations.sqlite3").is_file());
    assert!(ws
        .dashboard_dir("sales-overview")
        .join("dashboard.json")
        .is_file());
    assert!(ws
        .dashboard_dir("sales-overview")
        .join("data/data.sqlite3")
        .is_file());
    assert!(ws
        .dashboard_dir("sales-overview")
        .join("data/data.duckdb")
        .is_file());
    assert!(project_store::read_manifest(&project).is_ok());
}

// @wu-test type=integration | scope=Dashboard 色盘 | protects=初始化和切换色盘时漏掉子页、覆盖页面文件或接受非法标识
#[test]
fn dashboard_palette_is_inherited_without_rewriting_pages() {
    let tmp = tempfile::tempdir().unwrap();
    let project = tmp.path().join("sales");
    let svc = Service::new(&tmp.path().join("rt"), Some(&project)).unwrap();
    let mut init = json!({"dashboardId":"sales","title":"销售","palette":"invalid"});
    assert!(svc.call("dashboard_init", &init).is_err());
    assert!(!project.join("pages/overview/page.json").exists());
    init["palette"] = json!("PuPk");
    contract::validate_args("dashboard_init", &init).unwrap();
    svc.call("dashboard_init", &init).unwrap();
    svc.call("page_create", &json!({"pageId":"detail","title":"明细"}))
        .unwrap();
    let read = |id| project_store::read_page(&project, id).unwrap();
    let path = project.join("pages/detail/page.json");
    let doc = read("detail");
    assert_eq!(doc["dashboardPalette"], "PuPk");
    project_store::write_page(&project, "detail", &doc).unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    assert!(!saved.contains("dashboardPalette"));

    let update = json!({"palette":"GnYl"});
    contract::validate_args("dashboard_update", &update).unwrap();
    svc.call("dashboard_update", &update).unwrap();
    assert!(svc
        .call("dashboard_update", &json!({"palette":"bad"}))
        .is_err());
    for page in ["overview", "detail"] {
        assert_eq!(read(page)["dashboardPalette"], "GnYl");
    }
    svc.call("dashboard_update", &json!({"palette":null}))
        .unwrap();
    assert!(read("detail").get("dashboardPalette").is_none());
    assert_eq!(fs::read_to_string(path).unwrap(), saved);
}
