use super::*;
use std::os::unix::fs::MetadataExt;

// @wu-test type=integration | scope=publication_server::publish | protects=迟到的采集结果替换同时发布的新页面或生成历史内容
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
        manager_token_env: token_name.clone(),
        reader_token_env: None,
        runner: None,
    })
    .unwrap();
    env::remove_var(token_name);
    let mut bundle = Bundle {
        origin: Uuid::new_v4().to_string(),
        project_name: Some("门店项目".into()),
        product: "产品".into(),
        files: Default::default(),
        executable_files: Default::default(),
        collector: None,
        document: super::super::model::new_document("sales", "原页面").unwrap(),
    };
    let id = bundle.key().unwrap();
    let first = workspace.publish(&id, &bundle, None).unwrap();
    let (old, pending) = workspace.current(&id).unwrap();
    bundle.document["manifest"]["title"] = json!("新页面");
    let second = workspace.publish(&id, &bundle, None).unwrap();
    assert_eq!(first["viewUrl"], second["viewUrl"]);
    let error = workspace.publish(&id, &old, Some(&pending)).unwrap_err();
    assert_eq!(error.code, "PUBLICATION_CHANGED");
    let catalog = workspace.list(false).unwrap();
    assert_eq!(catalog["dashboards"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["dashboards"][0]["title"], "新页面");
    assert_eq!(
        workspace.current(&id).unwrap().0.document["manifest"]["title"],
        "新页面"
    );
}
