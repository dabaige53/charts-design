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

// @wu-test type=boundary | scope=publication_collector::read_datasets | protects=invalid collector output replacing current datasets
#[test]
fn accepts_only_dataset_maps_with_array_values() {
    let output = tempfile::tempdir().unwrap();
    let path = output.path().join("datasets.json");
    fs::write(&path, r#"{"sales":[{"value":3}]}"#).unwrap();
    assert_eq!(
        read_datasets(output.path()).unwrap(),
        json!({"sales": [{"value": 3}]})
    );
    fs::write(&path, r#"{"sales":{}}"#).unwrap();
    assert!(read_datasets(output.path()).is_err());
    fs::write(&path, "[]").unwrap();
    assert!(read_datasets(output.path()).is_err());
}

// @wu-test type=boundary | scope=publication_collector::read_datasets | protects=collector output links reading files outside the output directory
#[cfg(unix)]
#[test]
fn rejects_output_symlinks() {
    let output = tempfile::tempdir().unwrap();
    std::os::unix::fs::symlink("/etc/passwd", output.path().join("datasets.json")).unwrap();
    assert!(read_datasets(output.path()).is_err());
}
