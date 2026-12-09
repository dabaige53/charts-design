use super::*;
use serde_json::json;

fn configuration() -> (BTreeMap<String, String>, CollectorSpec, RunnerConfig) {
    let files = BTreeMap::from([("scripts/collect.py".into(), "print('ok')".into())]);
    let collector = CollectorSpec {
        entry: "scripts/collect.py".into(),
        interpreter: "python".into(),
        interval_seconds: Some(60),
        cron: None,
    };
    let runtime = RunnerConfig {
        image: "collector:local".into(),
        environment: vec!["DATABASE_URL".into()],
        interpreters: BTreeMap::from([("python".into(), vec!["/usr/bin/python3".into()])]),
        run_root: std::env::temp_dir(),
        timeout_seconds: 30,
    };
    (files, collector, runtime)
}

// @wu-test type=boundary | scope=publication_collector::validate | protects=workspace files escaping the disposable directory
#[test]
fn rejects_escaping_file_paths() {
    let (mut files, collector, runtime) = configuration();
    files.insert("../outside.sql".into(), String::new());
    assert!(validate(&files, &collector, &runtime).is_err());
    files.remove("../outside.sql");
    files.insert("/absolute.sql".into(), String::new());
    assert!(validate(&files, &collector, &runtime).is_err());
}

// @wu-test type=boundary | scope=publication_collector::validate | protects=execution of an unconfigured interpreter or missing entry
#[test]
fn requires_configured_interpreter_and_existing_entry() {
    let (files, mut collector, runtime) = configuration();
    assert!(validate(&files, &collector, &runtime).is_ok());
    collector.interpreter = "shell".into();
    assert!(validate(&files, &collector, &runtime).is_err());
    collector.interpreter = "python".into();
    collector.entry = "missing.py".into();
    assert!(validate(&files, &collector, &runtime).is_err());
}

// @wu-test type=boundary | scope=publication_collector::read_dataset_stream | protects=malformed output prevents committing a collected dataset
#[test]
fn rejects_malformed_collector_rows() {
    let output = tempfile::tempdir().unwrap();
    let data = super::super::data::LocalData::new_query_store(output.path()).unwrap();
    let path = output.path().join("dataset-sales.ndjson");
    let fields = json!({"value":{"type":"number"}});
    fs::write(&path, "{\"value\":3}\n{\"value\":4}\n").unwrap();
    assert_eq!(
        read_dataset_stream(&path, &fields, &data).unwrap()["rowCount"],
        2
    );
    fs::write(&path, "{\"value\":3}\n[]\n").unwrap();
    assert!(read_dataset_stream(&path, &fields, &data).is_err());
}

// @wu-test type=boundary | scope=publication_collector::read_dataset_stream | protects=collector output links reading files outside the output directory
#[cfg(unix)]
#[test]
fn rejects_output_symlinks() {
    let output = tempfile::tempdir().unwrap();
    let data = super::super::data::LocalData::new_query_store(output.path()).unwrap();
    let path = output.path().join("dataset-sales.ndjson");
    std::os::unix::fs::symlink("/etc/passwd", &path).unwrap();
    assert!(read_dataset_stream(&path, &json!({"value":{"type":"number"}}), &data).is_err());
}
