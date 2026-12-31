//! Native command-line entry points. JSON files remain optional author inputs.
use super::{
    assets, contract, discovery,
    error::{require, Error, Result},
    model, project_store,
    service::{string, Service},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, Read},
    path::PathBuf,
};
const COMMANDS: &[&str] = &[
    "init",
    "list",
    "get",
    "inspect-filters",
    "audit-project",
    "validate",
    "submit",
    "serve",
    "export",
    "import",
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

Authoring (standard Dashboard working tree):
  init PAGE_ID [--dashboard-id ID] [--title TITLE] [--mode dashboard|report] [--demo]
  list | get PAGE_ID | validate PAGE_ID
  inspect-filters PAGE_ID [--filter FILTER_ID] [--component COMPONENT_ID] [--check [--values JSON_ARRAY]]
  audit-project --project-root PATH
  validate --file DOCUMENT.json
  submit PAGE_ID --file OPERATIONS.json (--title TITLE | --expected REVISION)
  call TOOL [--json-file FILE|-]
  import PAGE_ID --file DOCUMENT.json
  export PAGE_ID --output PATH [--format html|json|csv] [--dataset ID|--component ID]
  catalog | contract

Services and transfer:
  serve [--port 8765] [--dashboard PAGE_ID] [--view] [--idle-timeout 60]
  mcp [--idle-timeout 60]
  server [--workspace PATH] [--host 127.0.0.1] [--port 8000] [--token TOKEN]
  remote read --project NAME --dashboard ID --output FILE
  remote upload --project NAME --root PATH --ref FILE --state FILE --output FILE
  transfer --manifest FILE --project NAME --state FILE [--check-only]

Maintenance commands:
  cleanup                                      Process configured cloud cleanup jobs
  cleanup-server                               Serve scheduled cleanup events using CHARTS_PORT
  healthcheck [--wait-seconds 60]               Check the local CHARTS_PORT endpoint
  migrate-cos --project NAME --workspace PATH [--partition-field FIELD] [--apply]
  export-parquet --database PATH --version SHA256 --output DIRECTORY [--single-file | --partition-field FIELD --include-options]
  inspect-parquet --input FILE

Use --help with any command. --idle-timeout 0 keeps a local service running.
Select the Dashboard project with projectRoot in MCP calls."#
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
        "init" => &["dashboard_id", "title", "demo", "mode"],
        "submit" => &["expected", "file", "title"],
        "serve" => &["port", "dashboard", "view", "idle_timeout"],
        "export" => &["output", "format", "dataset", "component"],
        "import" => &["file"],
        "validate" => &["file"],
        "inspect-filters" => &["filter", "component", "check", "values"],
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
        "init" | "get" | "validate" | "submit" | "export" | "import" | "call" | "remote"
        | "inspect-filters" => 1,
        "share" => 2,
        _ => 0,
    };
    let file_validation = command == "validate" && options.get("file").is_some();
    require(
        positionals.len() == count || file_validation && positionals.is_empty(),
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
    if command == "audit-project" {
        let project = options["project_root"].as_str().ok_or_else(|| {
            Error::new("PROJECT_REQUIRED", "audit-project requires --project-root")
        })?;
        println!("{}", super::project_audit::audit(&path(project)?)?);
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
            let directory = project.as_deref().ok_or_else(|| {
                Error::new(
                    "PROJECT_REQUIRED",
                    "inspect-filters requires --project-root",
                )
            })?;
            super::publication::check_draft_path(directory)?;
            project_store::read_page(directory, id)?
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
            !["init", "import"].contains(&command),
            "Specify --project-root for Dashboard commands",
            "PROJECT_REQUIRED",
        )?;
    }
    let result = match command {
        "init" => {
            let mode = options["mode"].as_str().unwrap_or("dashboard");
            require(
                ["dashboard", "report"].contains(&mode),
                "mode must be dashboard or report",
                "INVALID_ARGUMENT",
            )?;
            let title = options["title"].as_str().unwrap_or(if mode == "report" {
                "Analysis report"
            } else {
                "Dashboard"
            });
            let dashboard_id = options["dashboard_id"].as_str().unwrap_or_else(|| {
                project
                    .as_deref()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .filter(|s| project_store::validate_id(s, "dashboardId").is_ok())
                    .unwrap_or(id)
            });
            let init_res = service.call(
                "dashboard_init",
                &json!({
                    "dashboardId": dashboard_id,
                    "title": title,
                    "pageId": id,
                    "pageTitle": title,
                    "viewMode": mode
                }),
            )?;
            if options["demo"] == true {
                let example = discovery::examples(Some(if mode == "report" {
                    "academic-report"
                } else {
                    "executive-dashboard"
                }))?;
                let mut ops = example["operations"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                if let Some(t) = options.get("title") {
                    ops.push(json!({"op":"set_title","value":t}));
                }
                if mode == "report" {
                    ops.push(json!({"op":"set_view_mode","value":"report"}));
                }
                service.call(
                    "page_submit",
                    &json!({"pageId":id,"expectedRevision":1,"operations":ops}),
                )?
            } else {
                init_res
            }
        }
        "list" => service.call("page_list", &json!({}))?,
        "get" | "validate" => service.call(&format!("page_{command}"), &json!({"pageId":id}))?,
        "submit" => {
            let mut request =
                json!({"pageId":id,"operations":json_input(string(&options,"file")?)?});
            for (option, field) in [("title", "createTitle"), ("expected", "expectedRevision")] {
                if let Some(value) = options.get(option) {
                    request[field] = value.clone();
                }
            }
            service.call("page_submit", &request)?
        }
        "call" => {
            let tool = string(&options, "tool")?;
            require(
                contract::tool_schema(tool).is_some(),
                format!("Unsupported tool: {tool}"),
                "UNKNOWN_TOOL",
            )?;
            service.call(
                tool,
                &json_input(options["json_file"].as_str().unwrap_or("-"))?,
            )?
        }
        "catalog" => discovery::catalog(),
        "contract" => contract::discoverable_contract(false),
        "import" => {
            let doc = json_input(string(&options, "file")?)?;
            let title = doc["title"].as_str().unwrap_or(id);
            if matches!(service.store.format()?, project_store::ProjectFormat::Empty) {
                let dash_id = project
                    .as_deref()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .filter(|s| project_store::validate_id(s, "dashboardId").is_ok())
                    .unwrap_or(id);
                service.store.init_dashboard(
                    dash_id,
                    title,
                    id,
                    title,
                    doc["viewMode"].as_str(),
                    doc.get("dashboardPalette")
                        .map(|_| string(&doc, "dashboardPalette"))
                        .transpose()?,
                )?;
                let saved = service.store.save_page_document(id, 1, &doc)?;
                json!({"ok":true,"pageId":id,"document":saved})
            } else {
                service.call(
                    "page_create",
                    &json!({"pageId":id,"title":title,"document":doc}),
                )?
            }
        }
        "export" => {
            let doc = service.store.get(id, false)?;
            let output = path(string(&options, "output")?)?;
            if let Some(parent) = output.parent() {
                fs::create_dir_all(parent)?;
            }
            let format = options["format"].as_str().unwrap_or("html");
            require(
                ["html", "json", "csv"].contains(&format),
                "format must be html, json or csv",
                "INVALID_ARGUMENT",
            )?;
            let mut result = json!({"output":output,"revision":doc["revision"],"format":format});
            if format == "csv" {
                let mut request = json!({"pageId":id});
                if let Some(dataset) = options.get("dataset") {
                    request["datasetId"] = dataset.clone();
                }
                if let Some(component) = options.get("component") {
                    request["componentId"] = component.clone();
                }
                let mut exported = service.call("dataset_export", &request)?["export"].clone();
                if let Some(content) = exported.as_object_mut().unwrap().remove("content") {
                    fs::write(
                        &output,
                        STANDARD
                            .decode(content.as_str().unwrap_or(""))
                            .map_err(|e| Error::new("INVALID_RESULT", e.to_string()))?,
                    )?;
                } else {
                    let source = exported
                        .as_object_mut()
                        .unwrap()
                        .remove("path")
                        .ok_or_else(|| Error::new("INVALID_RESULT", "Export has no data"))?;
                    fs::copy(path(source.as_str().unwrap_or(""))?, &output)?;
                }
                result
                    .as_object_mut()
                    .unwrap()
                    .extend(exported.as_object().unwrap().clone());
            } else if format == "html" {
                let exported =
                    service.call("page_export", &json!({"pageId":id,"format":"html"}))?;
                fs::copy(path(string(&exported["export"], "path")?)?, &output)?;
            } else {
                fs::write(
                    &output,
                    serde_json::to_vec_pretty(&service.store.hydrate(&doc)?)?,
                )?;
            }
            super::exports::private_file(&output)?;
            result
        }
        "serve" => {
            let page = options["dashboard"].as_str();
            require(
                options["view"] != true || page.is_some(),
                "Choose --dashboard when opening a --view",
                "INVALID_ARGUMENT",
            )?;
            if let Some(id) = page {
                service.store.revision(id)?;
            }
            assets::require_preview()?;
            let port = options["port"].as_u64().unwrap_or(8765);
            require(
                port <= u16::MAX as u64,
                "Port must be from 0 to 65535",
                "INVALID_ARGUMENT",
            )?;
            super::server::serve_local(
                service,
                port as u16,
                options["idle_timeout"].as_f64().unwrap_or(60.0),
                page,
                options["view"] == true,
            )?;
            return Ok(());
        }
        "mcp" => {
            super::mcp::run(service, options["idle_timeout"].as_f64().unwrap_or(60.0))?;
            return Ok(());
        }
        _ => {
            return Err(Error::new(
                "INVALID_ARGUMENT",
                format!("Unsupported command: {command}"),
            ))
        }
    };
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
