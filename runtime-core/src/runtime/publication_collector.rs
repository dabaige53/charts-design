//! Run publication collectors in an isolated, disposable container.
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, OpenOptions};
use std::io::{BufReader, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::error::{Error, Result};
use super::publication_schedule::{CronSpec, Schedule};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectorSpec {
    pub entry: String,
    pub interpreter: String,
    pub interval_seconds: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cron: Option<CronSpec>,
}

impl CollectorSpec {
    pub(super) fn schedule(&self) -> Result<Option<Schedule>> {
        match (&self.cron, self.interval_seconds) {
            (Some(_), Some(_)) => Err(invalid("采集配置只能声明 Cron 或间隔中的一种")),
            (Some(cron), None) => Ok(Some(Schedule::cron(cron))),
            (None, interval) => Ok(interval.map(Schedule::interval)),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerConfig {
    pub image: String,
    pub environment: Vec<String>,
    pub interpreters: BTreeMap<String, Vec<String>>,
    pub run_root: PathBuf,
    pub timeout_seconds: u64,
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("INVALID_COLLECTOR", message)
}

fn relative_file(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\\')
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
        && Path::new(path)
            .components()
            .all(|component| matches!(component, Component::Normal(_)))
}

pub fn validate(
    files: &BTreeMap<String, String>,
    collector: &CollectorSpec,
    runtime: &RunnerConfig,
) -> Result<()> {
    if files.keys().any(|path| !relative_file(path)) || !relative_file(&collector.entry) {
        return Err(invalid(
            "collector files must use relative paths within the workspace",
        ));
    }
    if !files.contains_key(&collector.entry) {
        return Err(invalid("collector entry is missing from workspace files"));
    }
    let interpreter = runtime
        .interpreters
        .get(&collector.interpreter)
        .ok_or_else(|| invalid("collector interpreter is not configured"))?;
    if interpreter.is_empty() || !Path::new(&interpreter[0]).is_absolute() {
        return Err(invalid(
            "interpreter must start with an absolute executable path",
        ));
    }
    if runtime.image.is_empty() || runtime.image.starts_with('-') || runtime.timeout_seconds == 0 {
        return Err(invalid(
            "collector image and a positive timeout are required",
        ));
    }
    if collector.interval_seconds == Some(0) {
        return Err(invalid("collector interval must be positive"));
    }
    if !runtime.run_root.is_absolute() {
        return Err(invalid("collector run root must be absolute"));
    }
    for name in &runtime.environment {
        let mut chars = name.chars();
        if !matches!(chars.next(), Some('A'..='Z' | 'a'..='z' | '_'))
            || !chars.all(|ch| ch.is_ascii_alphanumeric() || ch == '_')
        {
            return Err(invalid("invalid collector environment variable name"));
        }
    }
    Ok(())
}

fn open_output(path: &Path) -> Result<fs::File> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        #[cfg(target_os = "linux")]
        let flags = 0x20000 | 0x800;
        #[cfg(target_os = "macos")]
        let flags = 0x100 | 0x4;
        OpenOptions::new()
            .read(true)
            .custom_flags(flags)
            .open(path)?
    };
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let file = {
        let _ = path;
        return Err(invalid(
            "collector output reading is unsupported on this platform",
        ));
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(invalid("collector output must be a regular file"));
    }
    Ok(file)
}

pub(super) fn read_dataset_stream(
    path: &Path,
    fields: &Value,
    data: &super::data::LocalData,
) -> Result<Value> {
    let mut input = BufReader::new(open_output(path)?);
    let mut line = Vec::new();
    let rows =
        std::iter::from_fn(
            move || match super::publication::stream_line(&mut input, &mut line) {
                Ok(true) => Some(serde_json::from_slice(&line).map_err(Into::into)),
                Ok(false) => None,
                Err(error) => Some(Err(error)),
            },
        );
    data.import_iter(rows, fields)
}

fn docker(args: &[&str]) -> Result<()> {
    let status = Command::new("docker")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?;
    if !status.success() {
        return Err(Error::new("COLLECTOR_FAILED", "container operation failed").with_status(500));
    }
    Ok(())
}

fn run_with_timeout(command: &mut Command, timeout_seconds: u64) -> Result<()> {
    let mut child = command.spawn()?;
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(Error::new("COLLECTOR_FAILED", "container operation failed").with_status(500))
            };
        }
        if started.elapsed() >= Duration::from_secs(timeout_seconds) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::new("COLLECTOR_TIMEOUT", "collector timed out").with_status(500));
        }
        thread::sleep(Duration::from_millis(50));
    }
}

pub fn collect<T>(
    files: &BTreeMap<String, String>,
    executable_files: &BTreeSet<String>,
    collector: &CollectorSpec,
    runtime: &RunnerConfig,
    read_output: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    validate(files, collector, runtime)?;
    #[cfg(not(unix))]
    let _ = executable_files;
    let root = fs::canonicalize(&runtime.run_root)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(&root)?.permissions().mode() & 0o777 != 0o700 {
            return Err(invalid("collector run root must have permissions 0700"));
        }
    }
    if root.to_string_lossy().contains(',') {
        return Err(invalid("collector run root cannot contain a comma"));
    }
    let directory = tempfile::Builder::new()
        .prefix("collector-")
        .tempdir_in(root)?;
    let workspace = directory.path().join("workspace");
    let output = directory.path().join("output");
    fs::create_dir(&workspace)?;
    fs::create_dir(&output)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700))?;
        fs::set_permissions(&output, fs::Permissions::from_mode(0o777))?;
    }

    for (name, content) in files {
        let target = workspace.join(name);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mut current = parent;
                while current.starts_with(&workspace) {
                    fs::set_permissions(current, fs::Permissions::from_mode(0o755))?;
                    if current == workspace {
                        break;
                    }
                    current = current.parent().expect("workspace has a parent");
                }
            }
        }
        fs::write(&target, content)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if executable_files.contains(name) {
                0o755
            } else {
                0o644
            };
            fs::set_permissions(target, fs::Permissions::from_mode(mode))?;
        }
    }
    for name in &runtime.environment {
        if std::env::var_os(name).is_none() {
            return Err(invalid(format!(
                "collector environment variable {name} is unavailable"
            )));
        }
    }

    let name = format!("charts-collector-{}", uuid::Uuid::new_v4());
    let workspace_mount = format!(
        "type=bind,src={},dst=/workspace,readonly",
        workspace.display()
    );
    let output_mount = format!("type=bind,src={},dst=/output", output.display());
    let interpreter = &runtime.interpreters[&collector.interpreter];
    let entry = format!("/workspace/{}", collector.entry);
    let mut create = Command::new("docker");
    create
        .args([
            "create",
            "--name",
            &name,
            "--user",
            "65534:65534",
            "--read-only",
        ])
        .args(["--cap-drop", "ALL", "--security-opt", "no-new-privileges"])
        .args(["--pids-limit", "128", "--memory", "512m"])
        .args(["--log-driver", "none"])
        .args(["--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m"])
        .args([
            "--workdir",
            "/workspace",
            "--mount",
            &workspace_mount,
            "--mount",
            &output_mount,
        ]);
    for name in &runtime.environment {
        create.arg("--env").arg(name);
    }
    create
        .arg("--entrypoint")
        .arg(&interpreter[0])
        .arg(&runtime.image)
        .args(&interpreter[1..])
        .arg(entry)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Err(error) = run_with_timeout(&mut create, runtime.timeout_seconds) {
        let _ = docker(&["rm", "-f", "-v", &name]);
        directory.close()?;
        return Err(error);
    }

    let result = (|| {
        let mut start = Command::new("docker");
        start
            .args(["start", "--attach", &name])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        run_with_timeout(&mut start, runtime.timeout_seconds)?;
        let status_file = tempfile::tempfile_in(directory.path())?;
        let mut inspect = Command::new("docker");
        inspect
            .args([
                "inspect",
                "--format",
                "{{.State.Status}} {{.State.ExitCode}}",
                &name,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::from(status_file.try_clone()?))
            .stderr(Stdio::null());
        run_with_timeout(&mut inspect, runtime.timeout_seconds)?;
        let mut status = String::new();
        use std::io::{Seek, SeekFrom};
        let mut status_file = status_file;
        status_file.seek(SeekFrom::Start(0))?;
        status_file.take(128).read_to_string(&mut status)?;
        if status.trim() != "exited 0" {
            return Err(
                Error::new("COLLECTOR_FAILED", "collector did not exit successfully")
                    .with_status(500),
            );
        }
        Ok(())
    })();
    let cleanup = docker(&["rm", "-f", "-v", &name]);
    cleanup?;
    let result = result.and_then(|()| read_output(&output));
    directory.close()?;
    result
}

#[cfg(test)]
#[path = "../../tests/unit/publication_collector.rs"]
mod tests;
