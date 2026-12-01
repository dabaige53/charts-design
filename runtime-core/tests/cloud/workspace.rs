//! Cloud configuration and maintenance without external services.
use charts_design_core::runtime::{
    cloud::{self, CloudDatabase},
    operations,
};
use std::{
    env,
    ffi::OsString,
    sync::{Mutex, MutexGuard},
};

static ENVIRONMENT: Mutex<()> = Mutex::new(());

struct TestEnvironment {
    values: Vec<(&'static str, Option<OsString>)>,
    _guard: MutexGuard<'static, ()>,
}

impl TestEnvironment {
    fn preserve(keys: &[&'static str]) -> Self {
        let guard = ENVIRONMENT
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let values = keys.iter().map(|&key| (key, env::var_os(key))).collect();
        Self {
            values,
            _guard: guard,
        }
    }
}

impl Drop for TestEnvironment {
    fn drop(&mut self) {
        for (key, value) in &self.values {
            match value {
                Some(value) => env::set_var(key, value),
                None => env::remove_var(key),
            }
        }
    }
}

// @wu-test type=boundary | scope=cloud backend configuration | protects=invalid backend or credentials are accepted, or CloudBase uses the wrong RPC endpoint
#[test]
fn cloud_backend_configuration_rejects_invalid_settings() {
    let _environment = TestEnvironment::preserve(&[
        "CHARTS_STORAGE_BACKEND",
        "CHARTS_DATABASE_BACKEND",
        "DATABASE_URL",
        "CLOUDBASE_ENV_ID",
        "CLOUDBASE_API_KEY",
    ]);
    for (backend, enabled) in [
        ("local", false),
        ("cloudflare", false),
        ("cloudbase", true),
        ("postgres", true),
        ("neon", true),
    ] {
        env::set_var("CHARTS_STORAGE_BACKEND", backend);
        assert_eq!(cloud::cloud_enabled().unwrap(), enabled);
    }
    env::set_var("CHARTS_STORAGE_BACKEND", "unknown");
    assert_eq!(cloud::cloud_enabled().unwrap_err().code, "INVALID_CONFIG");
    env::set_var("CHARTS_DATABASE_BACKEND", "unknown");
    assert_eq!(CloudDatabase::new().err().unwrap().code, "INVALID_CONFIG");
    env::set_var("CHARTS_DATABASE_BACKEND", "neon");
    env::set_var("DATABASE_URL", "");
    assert_eq!(CloudDatabase::new().err().unwrap().code, "INVALID_CONFIG");
    #[cfg(feature = "postgres-storage")]
    {
        env::set_var("DATABASE_URL", "not a database connection");
        assert_eq!(
            CloudDatabase::new()
                .unwrap()
                .call("list", "test-project", &serde_json::json!({}))
                .unwrap_err()
                .code,
            "INVALID_CONFIG"
        );
    }
    env::set_var("CHARTS_DATABASE_BACKEND", "cloudbase");
    env::set_var("CLOUDBASE_ENV_ID", "invalid/id");
    assert_eq!(CloudDatabase::new().err().unwrap().code, "INVALID_CONFIG");
    env::set_var("CLOUDBASE_ENV_ID", "test-environment");
    env::set_var("CLOUDBASE_API_KEY", "");
    assert_eq!(CloudDatabase::new().err().unwrap().code, "INVALID_CONFIG");
    env::set_var("CLOUDBASE_API_KEY", "synthetic-test-key");
    let gateway = CloudDatabase::new().unwrap();
    assert_eq!(
        gateway.url,
        "https://test-environment.api.tcloudbasegateway.com/v1/rdb/rest/rpc"
    );
    for function in [
        "charts_runtime",
        "charts_assets",
        "charts_release",
        "charts_delete_checkpoint",
        "charts_data_inventory",
        "charts_share_annotations",
    ] {
        assert_eq!(gateway.with_function(function).unwrap().function, function);
    }
}

// @wu-test type=integration | scope=maintenance readiness and retry bounds | protects=deployment reports a broken runtime as healthy or waits indefinitely after a failed startup
#[test]
fn maintenance_healthchecks_retry_only_within_the_requested_window() {
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };
    let _environment = TestEnvironment::preserve(&["CHARTS_PORT", "TENCENTCLOUD_RUNENV"]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    env::set_var(
        "CHARTS_PORT",
        listener.local_addr().unwrap().port().to_string(),
    );
    let responses = thread::spawn(move || {
        for (status, body) in [
            (503, r#"{"ok":false}"#),
            (200, "invalid JSON"),
            (200, r#"{"ok":false}"#),
            (200, r#"{"ok":true,"version":"test-runtime"}"#),
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            let n = stream.read(&mut request).unwrap();
            assert!(std::str::from_utf8(&request[..n])
                .unwrap()
                .starts_with("GET /health "));
            write!(stream, "HTTP/1.1 {status} Response\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        }
    });
    assert_eq!(
        operations::healthcheck(5.0).unwrap()["version"],
        "test-runtime"
    );
    responses.join().unwrap();
    assert_eq!(
        operations::healthcheck(0.0).unwrap_err().code,
        "HEALTHCHECK_FAILED"
    );
    env::set_var("CHARTS_PORT", "invalid");
    assert_eq!(
        operations::healthcheck(0.0).unwrap_err().code,
        "INVALID_CONFIG"
    );
    for wait in [f64::NAN, -1.0, 301.0] {
        assert_eq!(
            operations::healthcheck(wait).unwrap_err().code,
            "INVALID_ARGUMENT"
        );
    }
    env::remove_var("TENCENTCLOUD_RUNENV");
    assert_eq!(
        operations::cleanup_server().unwrap_err().code,
        "INVALID_CONFIG"
    );
}

// @wu-test type=integration | scope=cleanup function HTTP entry point | protects=failed cleanup is acknowledged as success or the native event function cannot serve health and durable cleanup requests
#[cfg(unix)]
#[test]
fn cleanup_event_server_preserves_failures_and_exits_gracefully() {
    use std::{
        fs,
        process::{Child, Command, Stdio},
        thread,
        time::{Duration, Instant},
    };
    struct Cleanup(Child);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if self.0.try_wait().ok().flatten().is_some() {
                return;
            }
            let _ = Command::new("kill")
                .args(["-INT", &self.0.id().to_string()])
                .status();
            for _ in 0..100 {
                if self.0.try_wait().ok().flatten().is_some() {
                    return;
                }
                thread::sleep(Duration::from_millis(20));
            }
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let runtime = tempfile::tempdir().unwrap();
    let mut process = Cleanup(
        Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .arg("cleanup-server")
            .env("TENCENTCLOUD_RUNENV", "SCF")
            .env("CHARTS_STORAGE_BACKEND", "cloudflare")
            .env("CHARTS_RUNTIME_ROOT", runtime.path())
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap();
    let started = Instant::now();
    let health = loop {
        if let Ok(response) = client.get("http://127.0.0.1:9000/health").send() {
            break response.json::<serde_json::Value>().unwrap();
        }
        assert!(
            process.0.try_wait().unwrap().is_none(),
            "cleanup server exited before readiness"
        );
        assert!(started.elapsed() < Duration::from_secs(10));
        thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(health["role"], "cleanup");
    assert_eq!(health["version"], env!("CARGO_PKG_VERSION"));
    let ready = client
        .post("http://127.0.0.1:9000/event-invoke")
        .send()
        .unwrap();
    assert!(ready.status().is_success());
    assert!(ready.json::<serde_json::Value>().unwrap()["failed"]
        .as_array()
        .unwrap()
        .is_empty());
    let bad_job = runtime
        .path()
        .join("private-shares/publication-intents/invalid.json");
    fs::create_dir_all(bad_job.parent().unwrap()).unwrap();
    fs::write(&bad_job, "corrupt").unwrap();
    let failure = client
        .post("http://127.0.0.1:9000/event-invoke")
        .send()
        .unwrap();
    assert_eq!(failure.status().as_u16(), 500);
    assert_eq!(
        failure.json::<serde_json::Value>().unwrap()["error"]["code"],
        "CLEANUP_FAILED"
    );
    assert!(bad_job.exists());
    fs::remove_file(&bad_job).unwrap();
    assert!(Command::new("kill")
        .args(["-INT", &process.0.id().to_string()])
        .status()
        .unwrap()
        .success());
    let stopping = Instant::now();
    loop {
        if let Some(status) = process.0.try_wait().unwrap() {
            assert!(status.success());
            break;
        }
        assert!(
            stopping.elapsed() < Duration::from_secs(5),
            "cleanup did not stop gracefully"
        );
        thread::sleep(Duration::from_millis(20));
    }
}
