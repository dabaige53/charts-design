//! Packaged declarations are data; native validators and services execute them.
use super::error::{require, Error, Result};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::OnceLock,
};

pub const DOCUMENT_WRITES: &[&str] = &["page_create", "page_submit", "dataset_import"];
pub const WRITE_RESPONSE_HELP: &str = " MCP defaults to a compact receipt without the full document: dashboardId, pageId, revision, affectedComponentIds, counts and operation metadata. Saving directly updates the formal declaration in pages/<pageId>/page.json for Git tracking. Use top-level revision for the next expectedRevision. Request responseMode=full or page_get when the document is needed.";

pub fn data() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../resources/contract.json"))
            .expect("packaged tool declarations")
    })
}
pub fn member(collection: &str, name: &str) -> bool {
    data()[collection]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v.as_str() == Some(name)))
}
pub fn author_tool(name: &str) -> bool {
    member("authorTools", name)
}
pub fn maintenance_tool(name: &str) -> bool {
    member("maintenanceTools", name)
}
pub fn read_only(name: &str) -> bool {
    member("readOnly", name)
}
pub fn tool_schema(name: &str) -> Option<&'static Value> {
    data()["tools"].get(name).map(|v| &v["inputSchema"])
}
pub fn chart_palette_schema() -> &'static Value {
    &data()["tools"]["dashboard_init"]["inputSchema"]["properties"]["palette"]
}

pub fn valid_palette(value: &Value) -> bool {
    chart_palette_schema()["enum"]
        .as_array()
        .is_some_and(|ids| ids.contains(value))
}

pub fn validate_args(name: &str, args: &Value) -> Result<()> {
    type Validator = OnceLock<std::result::Result<jsonschema::Validator, String>>;
    static VALIDATORS: OnceLock<BTreeMap<&'static str, Validator>> = OnceLock::new();
    let validators = VALIDATORS.get_or_init(|| {
        data()["tools"]
            .as_object()
            .expect("tools object")
            .keys()
            .map(|name| (name.as_str(), OnceLock::new()))
            .collect()
    });
    let validator = validators.get(name).ok_or_else(|| {
        Error::new("UNKNOWN_TOOL", format!("Unsupported tool: {name}")).with_status(404)
    })?;
    validator
        .get_or_init(|| {
            jsonschema::validator_for(&data()["tools"][name]["inputSchema"])
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(|error| Error::new("INVALID_SCHEMA", format!("{name}: {error}")))?
        .validate(args)
        .map_err(|e| Error::new("INVALID_ARGUMENT", e.to_string()))
}
pub fn tool_definitions(remote: bool, include_clients: bool) -> Vec<Value> {
    data()["tools"].as_object().expect("tools object").iter().filter_map(|(name, value)| {
        if maintenance_tool(name) || remote && name == "page_export_open" || !include_clients && !author_tool(name) { return None; }
        let mut definition = value.clone();
        definition["name"] = json!(name);
        if remote && ["page_get", "page_preview"].contains(&name.as_str()) {
            definition["description"] = json!(format!("{} Remote document.publicationAvailable indicates whether the caller can access publication workspace tools.", definition["description"].as_str().unwrap_or_default()));
        }
        definition["inputSchema"]["properties"]["projectRoot"] = json!({"type":"string", "description": if remote { "Project name inside the server workspace. Pass it on every call; omission uses the startup default, never the last project." } else { "Absolute path to the Dashboard standard author project directory. Pass it on every call; omission uses only the startup default, never the last project." }});
        if DOCUMENT_WRITES.contains(&name.as_str()) {
            definition["description"] = json!(format!("{}{}", definition["description"].as_str().unwrap_or_default(), WRITE_RESPONSE_HELP));
            definition["inputSchema"]["properties"]["responseMode"] = json!({"type":"string","enum":["summary","full"],"default":"summary","description":"summary returns a compact write receipt; full retains the complete document for editors. MCP only."});
        }
        definition["annotations"] = json!({"readOnlyHint":read_only(name),"destructiveHint":member("destructive",name),"idempotentHint":read_only(name) && name!="runtime_keepalive","openWorldHint":(["workspace_publish","workspace_collect","workspace_collection_status","workspace_schedule","workspace_catalog","workspace_inspect","page_feedback_sync"].contains(&name.as_str()))});
        if !author_tool(name) { definition["_meta"] = json!({"ui":{"visibility":["app"]}}); }
        if name == "page_preview" && super::assets::ui_build_id() != "unavailable" { definition["_meta"] = json!({"ui":{"resourceUri":super::assets::ui_resource_uri()}}); }
        Some(definition)
    }).collect()
}
pub fn discoverable_contract(remote: bool) -> Value {
    contract_with_tools(remote, tool_definitions(remote, true))
}

pub(super) fn contract_with_tools(remote: bool, definitions: Vec<Value>) -> Value {
    let mut contract = data()["contract"].clone();
    let mut tools = serde_json::Map::new();
    let mut clients = serde_json::Map::new();
    for mut item in definitions {
        let name = item["name"].as_str().unwrap().to_owned();
        item.as_object_mut().unwrap().remove("name");
        if author_tool(&name) {
            tools.insert(name, item);
        } else {
            clients.insert(name, item["inputSchema"].clone());
        }
    }
    contract["tools"] = tools.into();
    contract["clientTools"] = clients.into();
    contract["operationSchemas"] = data()["operationSchemas"].clone();
    contract["projectRouting"] = json!({"selector":"projectRoot","scope":"request","description":if remote {"Workspace project name"} else {"Absolute Dashboard standard author project directory"},"omitted":"startup project default; never the last selected project","preview":"bind once from result.projectRoot; include it in all subsequent calls, including chunks"});
    contract["statistical"] = super::statistics::statistical_declarations();
    contract
}

pub(super) fn selected_contract(
    uri: &str,
    definition: impl Fn(&str) -> Option<Value>,
) -> Result<Value> {
    let uri = url::Url::parse(uri)
        .map_err(|_| Error::new("INVALID_ARGUMENT", "Invalid contract resource URI"))?;
    require(
        uri.fragment().is_none(),
        "Contract resource does not support fragments",
        "INVALID_ARGUMENT",
    )?;
    let mut tools = serde_json::Map::new();
    let mut operations = serde_json::Map::new();
    let mut seen = BTreeSet::new();
    for (section, names) in uri.query_pairs() {
        require(
            seen.insert(section.to_string()),
            "Select each contract section once",
            "INVALID_ARGUMENT",
        )?;
        let output = match section.as_ref() {
            "tools" => &mut tools,
            "operations" => &mut operations,
            _ => return Err(Error::new("INVALID_ARGUMENT", "Use tools or operations")),
        };
        for name in names.split(',') {
            require(
                !name.is_empty() && !output.contains_key(name),
                "Contract selections must be nonempty and unique",
                "INVALID_ARGUMENT",
            )?;
            let schema = if section == "tools" {
                definition(name)
                    .ok_or_else(|| Error::new("UNKNOWN_TOOL", format!("Unknown tool: {name}")))?
            } else {
                operation_schema(name)?.clone()
            };
            output.insert(name.to_owned(), schema);
        }
    }
    require(
        !seen.is_empty(),
        "Select tools or operations",
        "INVALID_ARGUMENT",
    )?;
    if !operations.is_empty() {
        for tool in tools.values_mut() {
            if let Some(items) = tool.pointer_mut("/inputSchema/properties/operations/items") {
                *items = json!({
                    "type":"object",
                    "required":["op"],
                    "properties":{"op":{"enum":operations.keys().collect::<Vec<_>>()}},
                    "description":"See operationSchemas for each operation's fields."
                });
            }
        }
    }
    Ok(json!({"tools":tools,"operationSchemas":operations}))
}
pub fn write_receipt(name: &str, args: &Value, result: &Value) -> Result<Value> {
    if !DOCUMENT_WRITES.contains(&name) || !result["document"].is_object() || result["ok"] == false
    {
        return Ok(result.clone());
    }
    let doc = &result["document"];
    let manifest = &doc["manifest"];
    let components = manifest["components"]
        .as_object()
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Missing components"))?;
    let mut receipt = result.clone();
    let output = receipt.as_object_mut().unwrap();
    output.remove("document");
    output.remove("statisticalArtifacts");
    let mut affected = BTreeSet::new();
    match name {
        "page_submit" => {
            for operation in args["operations"].as_array().into_iter().flatten() {
                match operation["op"].as_str().unwrap_or_default() {
                    "put_component" | "remove_component" | "set_original_chart" => {
                        if let Some(id) = operation["id"].as_str() {
                            affected.insert(id.to_owned());
                        }
                    }
                    "put_metric"
                    | "put_dataset"
                    | "put_dataset_ref"
                    | "put_dataset_file"
                    | "set_filters"
                    | "set_layout"
                    | "apply_layout_template" => affected.extend(components.keys().cloned()),
                    _ => {}
                }
            }
        }
        "dataset_import" => {
            let id = args["datasetId"]
                .as_str()
                .ok_or_else(|| Error::new("INVALID_ARGUMENT", "datasetId required"))?;
            let meta = &manifest["datasets"][id];
            let reference = &doc["snapshot"]["datasetRefs"][id];
            let metrics: serde_json::Map<String, Value> = manifest["metrics"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(_, m)| m["datasetId"] == id)
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            let mut dataset = json!({"id":id,"mode":meta.get("mode").unwrap_or(&json!("snapshot")),"fields":meta["fields"],"sourceId":meta["sourceId"],"metrics":metrics});
            if reference.is_object() {
                dataset["rowCount"] = reference["rowCount"].clone();
                dataset["version"] = reference["version"].clone();
            } else if dataset["mode"] != "live" {
                dataset["rowCount"] = json!(doc["snapshot"]["datasets"][id]
                    .as_array()
                    .map_or(0, Vec::len));
            }
            receipt["dataset"] = dataset;
            let mut context = json!({"pageId":doc["id"]});
            if !result["projectRoot"].is_null() {
                context["projectRoot"] = result["projectRoot"].clone();
            }
            let mut preview = context.clone();
            preview["datasetId"] = json!(id);
            preview["expectedRevision"] = doc["revision"].clone();
            preview["limit"] = json!(20);
            if !doc["dataVersion"].is_null() {
                preview["dataVersion"] = doc["dataVersion"].clone();
            }
            receipt["nextCalls"] = json!([{"tool":"dataset_preview","arguments":preview},{"tool":"page_get","arguments":context}]);
            affected.extend(
                components
                    .iter()
                    .filter(|(_, c)| c["datasetId"] == id || c["binding"]["datasetId"] == id)
                    .map(|(k, _)| k.clone()),
            );
        }
        _ => affected.extend(components.keys().cloned()),
    }
    receipt["ok"] = json!(true);
    receipt["pageId"] = doc["id"].clone();
    receipt["revision"] = doc["revision"].clone();
    receipt["affectedComponentIds"] = json!(affected);
    receipt["counts"] = json!({"components":components.len(),"datasets":manifest["datasets"].as_object().map_or(0,|v|v.len()),"metrics":manifest["metrics"].as_object().map_or(0,|v|v.len())});
    receipt["readTool"] = json!("page_get");
    Ok(receipt)
}
pub fn operation_schema(name: &str) -> Result<&'static Value> {
    let schemas = data()["operationSchemas"].as_array();
    if let Some(found) =
        schemas.and_then(|a| a.iter().find(|s| s["properties"]["op"]["const"] == name))
    {
        return Ok(found);
    }
    if let Some(found) = data()["operationSchemas"].get(name) {
        return Ok(found);
    }
    require(
        false,
        format!("Unknown operation: {name}"),
        "INVALID_OPERATION",
    )?;
    unreachable!()
}
