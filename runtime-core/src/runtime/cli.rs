//! Native command-line entry points. JSON files remain optional author inputs.
use super::{
    assets, contract, discovery,
    error::{require, Error, Result},
    model,
    service::{integer, string, Service},
    store,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
const REDESIGN_PROMPT: &str =
    include_str!("../../../docs/migrations/redesign-dashboard-project-prompt.md");

const COMMANDS: &[&str] = &[
    "init",
    "migrate-project",
    "migrate-dashboard-packages",
    "migrate-publication-packages",
    "check-dashboard-packages",
    "redesign-dashboard-project",
    "verify-dashboard-package",
    "serve-dashboard-package",
    "migrate-query-data",
    "list",
    "get",
    "inspect-filters",
    "audit-project",
    "validate",
    "history",
    "patch",
    "submit",
    "restore",
    "serve",
    "export",
    "import",
    "import-workspace",
    "call",
    "catalog",
    "contract",
    "mcp",
    "server",
    "share",
    "transfer",
    "remote",
];
pub fn help() {
    println!(
        r#"Charts Design native runtime

Usage: charts-design-core [--project-root PATH] [--runtime-root PATH] COMMAND

Publication workspace service:
  publication-server --config FILE

Authoring:
  init ID [--title TITLE] [--mode dashboard|report] [--demo]
  list | get ID | validate ID | history ID
  inspect-filters ID [--filter FILTER_ID] [--component COMPONENT_ID] [--check [--values JSON_ARRAY]]
  audit-project --project-root PATH
  validate --file DOCUMENT.json
  patch ID --expected REVISION --file OPERATIONS.json
  submit ID --file OPERATIONS.json (--title TITLE | --expected REVISION)
  restore ID --expected REVISION --revision SAVED_REVISION
  call TOOL [--json-file FILE|-]
  import ID --file DOCUMENT.json
  import-workspace ID --path DIRECTORY
  migrate-project --source-root PATH --board ID [--board ID] [--apply]
  export ID --output PATH [--format html|json|csv] [--dataset ID|--component ID]
  catalog | contract

Dashboard packages:
  check-dashboard-packages (--project-root PATH | --path WORKSPACE)
      Check current packages and report repair guidance without changing files.
  migrate-dashboard-packages --project-root PATH [--apply] [--available-only]
      Preview the migration for all dashboards in the project. Use --apply to write packages.
      Use --available-only to skip dashboards whose data is unavailable.
  migrate-publication-packages --path ROOT [--apply]
      Preview the publication workspace migration. Stop the publication service before using --apply.
  redesign-dashboard-project --project-root PATH [--output FILE]
      Print a redesign prompt. Use --output to write it to a new file instead.
  verify-dashboard-package --path DIRECTORY
  serve-dashboard-package --path DIRECTORY [--port 8765]

Services and transfer:
  serve [--port 8765] [--dashboard ID] [--view] [--idle-timeout 60]
  mcp [--idle-timeout 60]
  server [--workspace PATH] [--host 127.0.0.1] [--port 8000] [--token TOKEN]
  remote read --project NAME --dashboard ID --output FILE
  remote upload --project NAME --root PATH --ref FILE --state FILE --output FILE
  transfer --manifest FILE --project NAME --state FILE [--check-only]

Maintenance commands:
  migrate-query-data author|publication ROOT [OUTPUT_ROOT]
  cleanup                                      Process configured cloud cleanup jobs
  cleanup-server                               Serve scheduled cleanup events using CHARTS_PORT
  healthcheck [--wait-seconds 60]               Check the local CHARTS_PORT endpoint
  migrate-cos --project NAME --workspace PATH [--partition-field FIELD] [--apply]
  export-parquet --database PATH --version SHA256 --output DIRECTORY [--single-file | --partition-field FIELD --include-options]
  inspect-parquet --input FILE

Use --help with any command. --idle-timeout 0 keeps a local service running.
Select the authoring project with projectRoot in MCP calls."#
    );
}
pub fn parse(args: &[String]) -> Result<Value> {
    let mut options = json!({"root":".charts-runtime"});
    let mut positionals = Vec::new();
    let mut command = None;
    let mut iterator = args.iter();
    while let Some(argument) = iterator.next() {
        if argument == "--" {
            positionals.extend(iterator.cloned());
            break;
        }
        if let Some(option) = argument.strip_prefix("--") {
            let (name, inline) = option
                .split_once('=')
                .map_or((option, None), |(a, b)| (a, Some(b)));
            let key = name.replace('-', "_");
            if [
                "demo",
                "apply",
                "available-only",
                "view",
                "stateless",
                "insecure-no-auth",
                "legacy",
                "check-only",
                "check",
            ]
            .contains(&name)
            {
                require(
                    inline.is_none(),
                    format!("--{name} does not accept a value"),
                    "INVALID_ARGUMENT",
                )?;
                options[&key] = json!(true);
            } else {
                let raw = inline
                    .map(String::from)
                    .or_else(|| iterator.next().cloned())
                    .ok_or_else(|| {
                        Error::new("INVALID_ARGUMENT", format!("--{name} requires a value"))
                    })?;
                let value = if ["port", "expected", "revision", "concurrency"].contains(&name) {
                    let number = raw.parse::<i64>().map_err(|_| {
                        Error::new("INVALID_ARGUMENT", format!("--{name} must be an integer"))
                    })?;
                    require(
                        if name == "concurrency" {
                            (1..=4).contains(&number)
                        } else if name == "port" {
                            (0..=65535).contains(&number)
                        } else {
                            number > 0
                        },
                        format!("--{name} is outside the allowed range"),
                        "INVALID_ARGUMENT",
                    )?;
                    json!(number)
                } else if ["idle-timeout", "share-ttl-hours", "hours"].contains(&name) {
                    let number = raw.parse::<f64>().map_err(|_| {
                        Error::new("INVALID_ARGUMENT", format!("--{name} must be numeric"))
                    })?;
                    require(
                        number.is_finite()
                            && if name == "idle-timeout" {
                                number >= 0.0
                            } else {
                                number > 0.0
                            },
                        format!(
                            "--{name} must be {}",
                            if name == "idle-timeout" {
                                "non-negative"
                            } else {
                                "positive"
                            }
                        ),
                        "INVALID_ARGUMENT",
                    )?;
                    json!(number)
                } else {
                    json!(raw)
                };
                if ["board", "token", "allowed-host"].contains(&name) {
                    if options.get(&key).is_none() {
                        options[&key] = json!([]);
                    }
                    options[&key].as_array_mut().unwrap().push(value);
                } else {
                    options[&key] = value;
                }
            }
        } else if command.is_none() {
            require(
                COMMANDS.contains(&argument.as_str()),
                format!("Unsupported command: {argument}"),
                "INVALID_ARGUMENT",
            )?;
            command = Some(argument.clone());
        } else {
            positionals.push(argument.clone());
        }
    }
    let command = command
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", "A command is required; use --help"))?;
    let mut allowed: BTreeSet<&str> = ["root", "project_root", "runtime_root"]
        .into_iter()
        .collect();
    let specifics: &[&str] = match command.as_str() {
        "init" => &["title", "demo", "mode"],
        "migrate-project" => &["source_root", "board", "apply"],
        "migrate-dashboard-packages" => &["apply", "available_only"],
        "migrate-publication-packages" => &["path", "apply"],
        "check-dashboard-packages" => &["path"],
        "redesign-dashboard-project" => &["output"],
        "verify-dashboard-package" => &["path"],
        "serve-dashboard-package" => &["path", "port"],
        "patch" => &["expected", "file"],
        "submit" => &["expected", "file", "title"],
        "restore" => &["expected", "revision"],
        "serve" => &["port", "dashboard", "view", "idle_timeout"],
        "export" => &["output", "format", "dataset", "component"],
        "import" => &["file"],
        "validate" => &["file"],
        "inspect-filters" => &["filter", "component", "check", "values"],
        "import-workspace" => &["path"],
        "call" => &["json_file"],
        "mcp" => &["idle_timeout"],
        "transfer" => &[
            "manifest",
            "project",
            "state",
            "concurrency",
            "legacy",
            "check_only",
            "resume_staged",
        ],
        "remote" => &[
            "project",
            "dashboard",
            "output",
            "ref",
            "rows",
            "fields",
            "state",
            "concurrency",
            "check_only",
            "legacy",
            "resume_staged",
        ],
        "server" | "share" => &[
            "workspace",
            "public_url",
            "token",
            "token_file",
            "share_ttl_hours",
            "default_project",
            "host",
            "port",
            "stateless",
            "allowed_host",
            "forwarded_allow_ips",
            "insecure_no_auth",
            "access",
            "hours",
        ],
        _ => &[],
    };
    allowed.extend(specifics.iter().copied());
    for key in options.as_object().unwrap().keys() {
        require(
            allowed.contains(key.as_str()),
            format!("Unknown option --{} for {command}", key.replace('_', "-")),
            "INVALID_ARGUMENT",
        )?;
    }
    let count = match command.as_str() {
        "init" | "get" | "validate" | "history" | "patch" | "submit" | "restore" | "export"
        | "import" | "import-workspace" | "call" | "remote" | "inspect-filters" => 1,
        "share" => 2,
        "migrate-query-data" => 2,
        _ => 0,
    };
    let file_validation = command == "validate" && options.get("file").is_some();
    require(
        positionals.len() == count
            || command == "migrate-query-data" && positionals.len() == 3
            || file_validation && positionals.is_empty(),
        format!("{command} expects {count} positional arguments"),
        "INVALID_ARGUMENT",
    )?;
    options["command"] = json!(command);
    if count == 1 && !positionals.is_empty() {
        options[match command.as_str() {
            "call" => "tool",
            "remote" => "action",
            _ => "id",
        }] = json!(positionals[0]);
    }
    if command == "remote" {
        require(
            ["read", "upload"].contains(&options["action"].as_str().unwrap_or("")),
            "remote expects read or upload",
            "INVALID_ARGUMENT",
        )?;
    }
    if command == "share" {
        options["project"] = json!(positionals[0]);
        options["dashboard"] = json!(positionals[1]);
    }
    if command == "migrate-query-data" {
        options["kind"] = json!(positionals[0]);
        options["source"] = json!(positionals[1]);
        if let Some(output) = positionals.get(2) {
            options["output"] = json!(output);
        }
    }
    Ok(options)
}
fn path(value: &str) -> Result<PathBuf> {
    let expanded = if value == "~" || value.starts_with("~/") {
        let home = std::env::var_os("HOME")
            .ok_or_else(|| Error::new("INVALID_PATH", "Home directory is unavailable"))?;
        PathBuf::from(home).join(value.strip_prefix("~/").unwrap_or(""))
    } else {
        PathBuf::from(value)
    };
    Ok(if expanded.is_absolute() {
        expanded
    } else {
        std::env::current_dir()?.join(expanded)
    })
}
fn required_path(options: &Value, option: &str, code: &str) -> Result<PathBuf> {
    let value = options[option]
        .as_str()
        .filter(|value| !value.is_empty() && !value.starts_with("--"))
        .ok_or_else(|| {
            let command = options["command"].as_str().unwrap();
            let flag = option.replace('_', "-");
            Error::new(code, format!("{command} requires --{flag} with a path"))
        })?;
    path(value)
}

fn redesign_prompt(project: &Path, output: Option<&str>) -> Result<()> {
    let audit = super::project_audit::audit(project)?;
    let context = serde_json::to_string_pretty(&audit)?;
    let prompt = format!(
        "{}\n\n```json\n{context}\n```\n",
        REDESIGN_PROMPT.trim_end()
    );
    let Some(output) = output else {
        io::stdout().lock().write_all(prompt.as_bytes())?;
        return Ok(());
    };

    require(
        !output.is_empty() && !output.starts_with("--"),
        "--output requires a new file path",
        "INVALID_ARGUMENT",
    )?;
    let output = path(output)?;
    let write_error = |error: io::Error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            Error::new(
                "OUTPUT_EXISTS",
                format!(
                    "Output '{}' already exists. Choose a new --output file.",
                    output.display()
                ),
            )
        } else {
            Error::new(
                "IO_ERROR",
                format!(
                    "Cannot write '{}' ({error}). Choose a new file in a writable directory.",
                    output.display()
                ),
            )
            .with_status(500)
        }
    };
    let parent = output
        .parent()
        .ok_or_else(|| Error::new("INVALID_PATH", "--output must name a new file"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(write_error)?;
    file.write_all(prompt.as_bytes()).map_err(write_error)?;
    file.persist_noclobber(&output)
        .map_err(|error| write_error(error.error))?;
    Ok(())
}

fn json_input(name: &str) -> Result<Value> {
    let mut bytes = Vec::new();
    if name == "-" {
        io::stdin()
            .lock()
            .take(17 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
    } else {
        fs::File::open(path(name)?)?
            .take(17 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
    }
    require(
        bytes.len() <= 17 * 1024 * 1024,
        "JSON input exceeds the document limit",
        "PAYLOAD_TOO_LARGE",
    )?;
    Ok(serde_json::from_slice(&bytes)?)
}
pub fn run(args: &[String]) -> Result<()> {
    if args.iter().any(|v| v == "--help" || v == "-h") {
        help();
        return Ok(());
    }
    if args == ["--version"] {
        println!("charts-design-core {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let options = parse(args)?;
    let command = string(&options, "command")?;
    match command {
        "check-dashboard-packages" => {
            let author = options["project_root"].is_string();
            require(
                author != options["path"].is_string(),
                "check-dashboard-packages requires exactly one of --project-root or --path",
                "INVALID_ARGUMENT",
            )?;
            let report = if author {
                let root = required_path(&options, "project_root", "PROJECT_REQUIRED")?;
                super::dashboard_package_check::author(&root)?
            } else {
                let root = required_path(&options, "path", "INVALID_ARGUMENT")?;
                super::dashboard_package_check::publication(&root)?
            };
            println!("{report}");
            return require(
                report["ok"] == true,
                "Package check found issues. See findings in the JSON report.",
                "PACKAGE_CHECK_FAILED",
            );
        }
        "migrate-publication-packages" => {
            let root = required_path(&options, "path", "INVALID_ARGUMENT")?;
            println!(
                "{}",
                super::publication_package_migration::migrate(&root, options["apply"] == true)?
            );
            return Ok(());
        }
        "redesign-dashboard-project" => {
            return redesign_prompt(
                &required_path(&options, "project_root", "PROJECT_REQUIRED")?,
                options["output"].as_str(),
            );
        }
        "verify-dashboard-package" => {
            let package = required_path(&options, "path", "INVALID_ARGUMENT")?;
            println!("{}", super::dashboard_package::inspect(&package)?);
            return Ok(());
        }
        "serve-dashboard-package" => {
            let package = required_path(&options, "path", "INVALID_ARGUMENT")?;
            let port = options["port"].as_u64().unwrap_or(8765) as u16;
            return super::publication_server::serve_package(&package, port);
        }
        _ => {}
    }
    if command == "audit-project" {
        let project = options["project_root"].as_str().ok_or_else(|| {
            Error::new("PROJECT_REQUIRED", "audit-project requires --project-root")
        })?;
        println!("{}", super::project_audit::audit(&path(project)?)?);
        return Ok(());
    }
    if command == "migrate-query-data" {
        let receipt = super::query_migration::migrate(
            string(&options, "kind")?,
            &path(string(&options, "source")?)?,
            options["output"].as_str().map(path).transpose()?.as_deref(),
        )?;
        println!("{receipt}");
        return Ok(());
    }
    if command == "validate" && options.get("file").is_some() {
        let value = json_input(string(&options, "file")?)?;
        model::validate(value.get("document").unwrap_or(&value))?;
        println!("{}", json!({"valid":true}));
        return Ok(());
    }
    if command == "transfer" {
        println!(
            "{}",
            serde_json::to_string(&super::transfer::command(&options)?)?
        );
        return Ok(());
    }
    if command == "remote" {
        println!(
            "{}",
            serde_json::to_string(&super::transfer::remote_command(&options)?)?
        );
        return Ok(());
    }
    if matches!(command, "server" | "share") {
        if let Some(result) = super::server::command(&options)? {
            println!("{}", serde_json::to_string(&result)?);
        }
        return Ok(());
    }
    let root = path(
        options["runtime_root"]
            .as_str()
            .unwrap_or(options["root"].as_str().unwrap_or(".charts-runtime")),
    )?;
    if command == "migrate-dashboard-packages" {
        let project = required_path(&options, "project_root", "PROJECT_REQUIRED")?;
        println!(
            "{}",
            super::dashboard_package::migrate_project(
                &root,
                &project,
                options["apply"] == true,
                options["available_only"] == true,
            )?
        );
        return Ok(());
    }
    let project = options["project_root"].as_str().map(path).transpose()?;
    let id = options["id"].as_str().unwrap_or("");
    if command == "inspect-filters" {
        model::check_identifier(id)?;
        if options["check"] == true {
            string(&options, "filter")?;
            let service = Service::new(&root, project.as_deref())?;
            let document = service.store.get(id, false)?;
            let mut receipt = super::filter_inspection::describe(&document, &options)?;
            receipt["check"] =
                super::filter_inspection::check(&service, document, &receipt["filters"], &options)?;
            println!("{receipt}");
            return Ok(());
        }
        require(
            options.get("values").is_none(),
            "--values requires --check",
            "INVALID_ARGUMENT",
        )?;
        let document = if super::cloud::cloud_enabled()? {
            Service::new(&root, project.as_deref())?
                .store
                .get(id, false)?
        } else {
            let directory = project.as_deref().unwrap_or(&root);
            super::publication::check_draft_path(directory)?;
            let database = if project.is_some() {
                directory.join("dashboards")
            } else {
                directory.to_path_buf()
            };
            let db = rusqlite::Connection::open_with_flags(
                database.join("dashboards.sqlite3"),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )?;
            let (_, raw) = store::Store::read_board_document(&db, id)?
                .ok_or_else(|| Error::new("NOT_FOUND", "Dashboard not found"))?;
            serde_json::from_str(&raw)?
        };
        println!(
            "{}",
            super::filter_inspection::describe(&document, &options)?
        );
        return Ok(());
    }
    let service = Service::new(&root, project.as_deref())?;
    if project.is_none() && command != "mcp" {
        require(
            !["init", "import", "import-workspace"].contains(&command),
            "Specify --project-root for new dashboards",
            "PROJECT_REQUIRED",
        )?;
    }
    let result = match command {
        "init" => {
            let mode = options["mode"].as_str().unwrap_or("dashboard");
            require(["dashboard", "report"].contains(&mode), "mode must be dashboard or report", "INVALID_ARGUMENT")?;
            let title = options["title"].as_str().unwrap_or(if mode == "report" {"Analysis report"} else {"Dashboard"});
            let mut doc = model::new_document(id, title)?;
            if options["demo"] == true {
                let example = discovery::examples(Some(if mode == "report" {"academic-report"} else {"executive-dashboard"}))?;
                doc = model::apply_operations(&doc, example["operations"].as_array().unwrap())?;
            }
            if let Some(title) = options.get("title") { doc["manifest"]["title"] = title.clone(); }
            if mode == "report" && doc["manifest"]["viewMode"] != "report" {
                doc = model::apply_operations(&doc, &[json!({"op":"set_view_mode","value":"report"})])?;
            }
            service.call("dashboard_create", &json!({"dashboardId":id,"document":doc}))?
        }
        "list" => service.call("dashboard_list", &json!({}))?,
        "get" | "validate" | "history" => service.call(&format!("dashboard_{command}"), &json!({"dashboardId":id}))?,
        "patch" => service.call("dashboard_patch", &json!({"dashboardId":id,"expectedRevision":integer(&options,"expected")?,"operations":json_input(string(&options,"file")?)?}))?,
        "submit" => {
            let mut request = json!({"dashboardId":id,"operations":json_input(string(&options,"file")?)?});
            for (option, field) in [("title", "createTitle"), ("expected", "expectedRevision")] {
                if let Some(value) = options.get(option) {
                    request[field] = value.clone();
                }
            }
            service.call("dashboard_submit", &request)?
        }
        "restore" => service.call("dashboard_restore", &json!({"dashboardId":id,"expectedRevision":integer(&options,"expected")?,"revision":integer(&options,"revision")?}))?,
        "call" => {
            let tool = string(&options, "tool")?;
            require(contract::tool_schema(tool).is_some(), format!("Unsupported tool: {tool}"), "UNKNOWN_TOOL")?;
            service.call(tool, &json_input(options["json_file"].as_str().unwrap_or("-"))?)?
        }
        "catalog" => discovery::catalog(),
        "contract" => contract::discoverable_contract(false),
        "import" => service.call("dashboard_create", &json!({"dashboardId":id,"document":json_input(string(&options,"file")?)?}))?,
        "import-workspace" => {
            let (doc, notes) = import_workspace(&path(string(&options, "path")?)?, id)?;
            let mut result = service.call("dashboard_create", &json!({"dashboardId":id,"document":doc}))?;
            result["migrationNotes"] = notes;
            result
        }
        "migrate-project" => {
            let project = project.as_ref().ok_or_else(|| Error::new("PROJECT_REQUIRED", "Migration requires --project-root"))?;
            let boards = options["board"].as_array().filter(|v| !v.is_empty())
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Migration requires --board"))?
                .iter().map(|v| v.as_str().map(String::from).ok_or_else(|| Error::new("INVALID_ARGUMENT", "Invalid board")))
                .collect::<Result<Vec<_>>>()?;
            store::migrate_project(&path(string(&options, "source_root")?)?, project, &root, &boards, options["apply"] == true)?
        }
        "export" => {
            let doc = service.store.get(id, false)?;
            let output = path(string(&options, "output")?)?;
            if let Some(parent) = output.parent() { fs::create_dir_all(parent)?; }
            let format = options["format"].as_str().unwrap_or("html");
            require(["html", "json", "csv"].contains(&format), "format must be html, json or csv", "INVALID_ARGUMENT")?;
            let mut result = json!({"output":output,"revision":doc["revision"],"format":format});
            if format == "csv" {
                let mut request = json!({"dashboardId":id});
                if let Some(dataset) = options.get("dataset") { request["datasetId"] = dataset.clone(); }
                if let Some(component) = options.get("component") { request["componentId"] = component.clone(); }
                let mut exported = service.call("dataset_export", &request)?["export"].clone();
                if let Some(content) = exported.as_object_mut().unwrap().remove("content") {
                    fs::write(&output, STANDARD.decode(content.as_str().unwrap_or("")).map_err(|e| Error::new("INVALID_RESULT", e.to_string()))?)?;
                } else {
                    let source = exported.as_object_mut().unwrap().remove("path").ok_or_else(|| Error::new("INVALID_RESULT", "Export has no data"))?;
                    fs::copy(path(source.as_str().unwrap_or(""))?, &output)?;
                }
                result.as_object_mut().unwrap().extend(exported.as_object().unwrap().clone());
            } else if format == "html" {
                let exported = service.call("dashboard_export", &json!({"dashboardId":id,"format":"html"}))?;
                fs::copy(path(string(&exported["export"], "path")?)?, &output)?;
            } else {
                fs::write(&output, serde_json::to_vec_pretty(&service.store.hydrate(&doc)?)?)?;
            }
            super::exports::private_file(&output)?;
            result
        }
        "serve" => {
            let dashboard = options["dashboard"].as_str();
            require(options["view"] != true || dashboard.is_some(), "Choose --dashboard when opening a saved-version --view", "INVALID_ARGUMENT")?;
            if let Some(id) = dashboard { service.store.revision(id)?; }
            assets::require_preview()?;
            let port = options["port"].as_u64().unwrap_or(8765);
            require(port <= u16::MAX as u64, "Port must be from 0 to 65535", "INVALID_ARGUMENT")?;
            super::server::serve_local(service, port as u16, options["idle_timeout"].as_f64().unwrap_or(60.0), dashboard, options["view"] == true)?;
            return Ok(());
        }
        "mcp" => {
            super::mcp::run(service, options["idle_timeout"].as_f64().unwrap_or(60.0))?;
            return Ok(());
        }
        _ => return Err(Error::new("INVALID_ARGUMENT", format!("Unsupported command: {command}"))),
    };
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}

pub fn import_workspace(root: &Path, board: &str) -> Result<(Value, Value)> {
    let root = root.canonicalize()?;
    let read = |relative: &str| -> Result<Value> {
        let target = root.join(relative).canonicalize()?;
        require(
            target.starts_with(&root),
            "Workspace reference escapes its root",
            "PATH_OUTSIDE_WORKSPACE",
        )?;
        Ok(serde_json::from_slice(&fs::read(target)?)?)
    };
    let old = read("dashboard.json")?;
    require(
        old["schemaVersion"] == 1,
        "Expected workspace schemaVersion 1",
        "INVALID_ARGUMENT",
    )?;
    let doc = model::new_document(
        board,
        old["meta"]["title"]
            .as_str()
            .unwrap_or("Imported dashboard"),
    )?;
    let mut ops = vec![
        json!({"op":"put_source","id":"workspace-import","value":{"kind":"file","name":root.file_name().unwrap_or_default().to_string_lossy(),"verification":"supplied"}}),
    ];
    let refs = &old["components"];
    for (collection, family, label) in [("charts", "chart", "title"), ("kpis", "kpi", "label")] {
        for (index, relative) in refs[collection]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let item =
                read(relative.as_str().ok_or_else(|| {
                    Error::new("INVALID_ARGUMENT", "Invalid workspace reference")
                })?)?;
            let id = item["id"]
                .as_str()
                .map(String::from)
                .unwrap_or_else(|| format!("{family}-{index}"));
            model::check_identifier(&id)?;
            ops.push(json!({"op":"put_component","id":id,"value":{"kind":"legacy","family":family,"title":item[label].as_str().unwrap_or(&id),"config":item,"sourceId":"workspace-import"}}));
        }
    }
    if let Some(relative) = refs["table"].as_str() {
        let table = read(relative)?;
        if table["columns"].as_array().is_some_and(|v| !v.is_empty()) {
            let id = table["id"].as_str().unwrap_or("import-table");
            model::check_identifier(id)?;
            ops.push(json!({"op":"put_component","id":id,"value":{"kind":"legacy","family":"table","title":table["title"].as_str().unwrap_or("Details"),"config":table,"sourceId":"workspace-import"}}));
        }
    }
    let mut result = model::apply_operations(&doc, &ops)?;
    result["manifest"]["originalWorkspace"] = json!({"meta":old.get("meta").unwrap_or(&json!({})),"manifest":old,"filters":if let Some(path)=refs["filters"].as_str(){read(path)?}else{json!([])}});
    let mut order = result["manifest"]["components"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect::<Vec<_>>();
    order.sort_by_key(
        |id| match result["manifest"]["components"][id]["family"].as_str() {
            Some("kpi") => 0,
            Some("chart") => 1,
            _ => 2,
        },
    );
    for (breakpoint, columns) in [("desktop", 12), ("tablet", 8), ("mobile", 4)] {
        let (mut x, mut y, mut height) = (0, 0, 0);
        let mut positions = Vec::new();
        for id in &order {
            let component = &result["manifest"]["components"][id];
            let kpi = component["family"] == "kpi";
            let table = component["family"] == "table";
            let width = if breakpoint == "mobile" || table || component["config"]["colSpan"] == 2 {
                columns
            } else if kpi && breakpoint == "desktop" {
                columns / 4
            } else {
                columns / 2
            };
            let h = if kpi {
                4
            } else if table {
                12
            } else {
                8
            };
            if x + width > columns {
                y += height;
                x = 0;
                height = 0;
            }
            positions.push(json!({"id":id,"x":x,"y":y,"w":width,"h":h}));
            x += width;
            height = height.max(h);
        }
        result["manifest"]["layout"][breakpoint] = json!(positions);
    }
    model::validate(&result)?;
    Ok((result,json!(["Original chart, KPI and table configurations are preserved; bind verified data paths before enabling cross-component filters."])))
}
