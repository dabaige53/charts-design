use super::*;

// @wu-test type=boundary | scope=validate_workspace_url | protects=局域网 IP 无法生成 HTTP 预览链接或公网 HTTP 被当成局域网地址接受
#[test]
fn workspace_urls_allow_private_ipv4_over_http() {
    for address in [
        "http://10.1.2.3:8000",
        "http://172.16.1.2:8000",
        "http://192.168.1.2:8000",
        "http://localhost:8000",
        "https://charts.example.com",
    ] {
        publication::validate_workspace_url(address).unwrap();
    }
    for address in [
        "http://172.32.1.2:8000",
        "http://charts.example.com",
        "http://0.0.0.0:8000",
        "http://user@192.168.1.2:8000",
        "http://192.168.1.2:8000?query=1",
    ] {
        assert_eq!(
            publication::validate_workspace_url(address)
                .unwrap_err()
                .code,
            "INVALID_CONFIG",
            "{address}"
        );
    }
    assert!(!publication::local_publication_url(
        "http://192.168.1.2:8000"
    ));
}

// @wu-test type=behavior | scope=采集 Cron 调度 | protects=把工作日规则按 UTC 解释、在周末采集或接受六字段表达式
#[test]
fn cron_schedule_uses_configured_zone_and_skips_weekends() {
    let timestamp = |text| {
        chrono::DateTime::parse_from_rfc3339(text)
            .unwrap()
            .timestamp()
    };
    let after = timestamp("2026-12-04T05:24:00Z");
    let cron = Schedule::Cron {
        enabled: true,
        expression: "0 9 * * 1-5".into(),
        time_zone: "Asia/Shanghai".into(),
    };
    assert_eq!(
        cron.next_due(after).unwrap(),
        Some(timestamp("2026-12-07T01:00:00Z"))
    );
    assert_eq!(cron.with_enabled(false).next_due(after).unwrap(), None);
    let invalid = Schedule::Cron {
        enabled: true,
        expression: "0 0 9 * * 1-5".into(),
        time_zone: "Asia/Shanghai".into(),
    };
    assert_eq!(
        invalid.next_due(after).unwrap_err().code,
        "INVALID_SCHEDULE"
    );
}
use std::os::unix::fs::MetadataExt;

// @wu-test type=integration | scope=publication_server::publish_dashboard | protects=重新发布丢失元素批注，或迟到的采集结果替换新页面
#[test]
fn stale_collection_cannot_replace_a_new_publication() {
    let temp = tempfile::tempdir().unwrap();
    let token_name = format!("CHARTS_TEST_{}", Uuid::new_v4().simple());
    env::set_var(&token_name, Uuid::new_v4().to_string());
    let workspace = Workspace::open(Settings {
        root: temp.path().join("current"),
        run_root: temp.path().join("run"),
        service_uid: fs::metadata(temp.path()).unwrap().uid(),
        listen: "127.0.0.1:0".parse().unwrap(),
        public_url: "http://127.0.0.1:8080".into(),
        manager_token_env: Some(token_name.clone()),
        manager_token: None,
        reader_token_env: None,
        runner: None,
    })
    .unwrap();
    env::remove_var(token_name);
    let mut page_doc = super::super::model::new_document("overview", "原页面").unwrap();
    page_doc["revision"] = json!(1);
    let mut bundle = DashboardBundle {
        dashboard_id: "sales".into(),
        title: "原页面".into(),
        default_page: "overview".into(),
        page_order: vec!["overview".into()],
        product: "产品".into(),
        pages: vec![publication::PageBundle {
            page_id: "overview".into(),
            title: "原页面".into(),
            document: page_doc,
            files_base64: Default::default(),
            public_annotations: Vec::new(),
        }],
        collector: None,
        collector_files: Default::default(),
        executable_files: Default::default(),
    };
    let first = workspace.publish_dashboard(&bundle, None).unwrap();
    let pending = first["generation"].as_str().unwrap().to_owned();
    let ann_path = workspace
        .dashboard_dir("sales")
        .join("pages/overview/annotations.sqlite3");
    let note = json!({"id":"note","text":"核对标题","createdAt":"2026-12-02","anchor":{
        "scope":"page","kind":"element","quote":"原页面","target":{"type":"element","key":"page-title"},
        "rect":{"x":0.1,"y":0.1,"width":0.3,"height":0.1}
    }});
    page_annotations::append(
        &ann_path,
        note.clone(),
        "reader",
        "public",
        Some("v1"),
        Some(200),
    )
    .unwrap();

    let old_bundle = bundle.clone();
    bundle.title = "新页面".into();
    bundle.pages[0].title = "新页面".into();
    bundle.pages[0].document["title"] = json!("新页面");
    bundle.pages[0].document["manifest"]["title"] = json!("新页面");
    let second = workspace.publish_dashboard(&bundle, None).unwrap();
    assert_eq!(first["viewUrl"], second["viewUrl"]);

    let error = workspace
        .publish_dashboard(&old_bundle, Some(&pending))
        .unwrap_err();
    assert_eq!(error.code, "PUBLICATION_CHANGED");

    let catalog = workspace.list_dashboards(false).unwrap();
    assert_eq!(catalog["dashboards"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["dashboards"][0]["title"], "新页面");
    let notes = page_annotations::list(&ann_path, None, None).unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["anchor"], note["anchor"]);
    assert_eq!(notes[0]["origin"], "reader");
}
