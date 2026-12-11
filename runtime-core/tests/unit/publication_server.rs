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
    assert_eq!(cron.disabled().next_due(after).unwrap(), None);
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

// @wu-test type=integration | scope=publication_server::publish | protects=重新发布丢失元素批注，或迟到的采集结果替换新页面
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
    let mut bundle = Bundle {
        origin: Uuid::new_v4().to_string(),
        project_name: Some("门店项目".into()),
        product: "产品".into(),
        navigation_group: None,
        files: Default::default(),
        executable_files: Default::default(),
        collector: None,
        document: super::super::model::new_document("sales", "原页面").unwrap(),
    };
    let id = bundle.key().unwrap();
    let first = workspace.publish(&id, &bundle, None).unwrap();
    let (old, pending) = workspace.current(&id).unwrap();
    let note = json!({"id":"note","text":"核对标题","createdAt":"2026-12-02","anchor":{
        "scope":"page","kind":"element","quote":"原页面","target":{"type":"element","key":"page-title"},
        "rect":{"x":0.1,"y":0.1,"width":0.3,"height":0.1}
    }});
    let append = serde_json::to_vec(&json!({"append":note})).unwrap();
    workspace.annotations(&id, &pending, Some(&append)).unwrap();
    bundle.document["manifest"]["title"] = json!("新页面");
    let second = workspace.publish(&id, &bundle, None).unwrap();
    assert_eq!(first["viewUrl"], second["viewUrl"]);
    let error = workspace.publish(&id, &old, Some(&pending)).unwrap_err();
    assert_eq!(error.code, "PUBLICATION_CHANGED");
    let catalog = workspace.list(false).unwrap();
    assert_eq!(catalog["dashboards"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["dashboards"][0]["title"], "新页面");
    let (_, generation) = workspace.current(&id).unwrap();
    let notes = workspace.annotations(&id, &generation, None).unwrap();
    assert_eq!(notes["annotations"][0]["anchor"], note["anchor"]);
    assert_eq!(
        workspace.current(&id).unwrap().0.document["manifest"]["title"],
        "新页面"
    );
}
