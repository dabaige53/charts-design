use charts_design_core::runtime::{doctor, service::Service, store::Store};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    sync::{Arc, Barrier},
};
use tempfile::TempDir;

fn service(root: &Path, project: bool) -> Service {
    Service::new(
        &root.join("cache"),
        project.then(|| root.join("project")).as_deref(),
    )
    .unwrap()
}

fn sales_operations() -> Vec<Value> {
    vec![
        json!({"op":"put_source","id":"source","value":{"kind":"file","name":"Reviewed fixture"}}),
        json!({"op":"put_dataset","id":"sales","meta":{"sourceId":"source","fields":{
            "region":{"type":"string"},"month":{"type":"date"},"amount":{"type":"number"},"baseline":{"type":"number"}
        }},"rows":[
            {"region":"East","month":"2026-01-01","amount":12,"baseline":10},
            {"region":"West","month":"2026-01-01","amount":20,"baseline":16},
            {"region":"East","month":"2026-02-01","amount":18,"baseline":15}
        ]}),
        json!({"op":"put_metric","id":"revenue","value":{"datasetId":"sales","field":"amount","aggregation":"sum","label":"Revenue","unit":"USD","definition":"Net booked revenue","status":"reviewed"}}),
        json!({"op":"put_metric","id":"prior","value":{"datasetId":"sales","field":"baseline","aggregation":"sum","label":"Prior revenue","unit":"USD","definition":"Comparable prior revenue","status":"reviewed"}}),
        json!({"op":"put_component","id":"total","value":{"kind":"kpi","title":"Revenue","datasetId":"sales","measures":["revenue"]}}),
        json!({"op":"put_component","id":"detail","value":{"kind":"table","title":"Rows","datasetId":"sales"}}),
        json!({"op":"set_filters","value":[{"id":"region","field":"region","op":"in","values":[],"componentIds":["total","detail"]}]}),
    ]
}

fn saved(service: &Service) -> i64 {
    service
        .call(
            "dashboard_init",
            &json!({"dashboardId":"sales-board","title":"Sales","pageId":"board","pageTitle":"Sales"}),
        )
        .unwrap();
    let result = service
        .call(
            "page_submit",
            &json!({"pageId":"board","expectedRevision":1,"operations":sales_operations()}),
        )
        .unwrap();
    assert_eq!(result["ok"], true, "{result}");
    result["revision"].as_i64().unwrap()
}

fn error(service: &Service, tool: &str, args: Value, code: &str) {
    let failure = service.call(tool, &args).unwrap_err();
    assert_eq!(failure.code, code, "{tool}: {failure:?}");
    assert!(
        failure.request_id.is_some(),
        "diagnostics must retain the failed request"
    );
}

fn setup() -> (TempDir, Store) {
    let root = TempDir::new().unwrap();
    let store = Store::new(
        &root.path().join("cache"),
        Some(&root.path().join("project")),
    )
    .unwrap();
    store
        .init_dashboard("review-board", "Review", "board", "Review", None, None)
        .unwrap();
    (root, store)
}

fn annotation(id: &str, text: &str) -> Value {
    json!({"id":id,"text":text,"createdAt":"2026-11-28T00:00:00Z"})
}

// @wu-test type=integration | scope=annotation target resolution | protects=comments retain original anchors and remain independently saved when components are removed
#[test]
fn annotation_targets_and_conflicts_are_explicit_after_structure_changes() {
    let root = TempDir::new().unwrap();
    let service = service(root.path(), true);
    let revision = saved(&service);
    let anchor = json!({"scope":"component","kind":"area","quote":"Revenue","rect":{"x":0.1,"y":0.2,"width":0.3,"height":0.4}});
    let note = json!({"id":"note","componentId":"total","text":"Check source","createdAt":"2026-11-28","anchor":anchor});
    service
        .call(
            "page_annotations_update",
            &json!({"pageId":"board","append":note}),
        )
        .unwrap();
    let notes = service
        .call("page_annotations", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(notes["targets"]["note"]["componentExists"], true);
    assert_eq!(notes["targets"]["note"]["title"], "Revenue");
    assert_eq!(
        notes["annotations"][0]["context"]["designRevision"],
        revision
    );
    error(
        &service,
        "page_annotations_update",
        json!({"pageId":"board","append":note,"expectedRevision":revision}),
        "INVALID_ARGUMENT",
    );
    error(
        &service,
        "page_annotations_update",
        json!({"pageId":"board","expectedAnnotations":{},"annotations":[]}),
        "INVALID_ARGUMENT",
    );
    error(
        &service,
        "page_annotations",
        json!({"pageId":"board","includeTargets":"yes"}),
        "INVALID_ARGUMENT",
    );
    service
        .call(
            "page_submit",
            &json!({"pageId":"board","expectedRevision":revision,"operations":[{"op":"remove_component","id":"total"}]}),
        )
        .unwrap();
    let result = service
        .call("page_annotations", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(result["count"], 1);
    assert_eq!(result["targets"]["note"]["componentExists"], false);
    assert_eq!(
        result["annotations"][0]["context"]["designRevision"],
        revision
    );
    error(
        &service,
        "page_annotations_update",
        json!({"pageId":"board","expectedAnnotations":[],"annotations":[]}),
        "REVISION_CONFLICT",
    );
}

// @wu-test type=integration | scope=preloaded filter options and dataset import | protects=filter option cache corruption or stale revision views return inconsistent data
#[test]
fn import_preview_and_preloaded_options_share_real_immutable_data() {
    let root = TempDir::new().unwrap();
    let service = service(root.path(), true);
    service
        .call(
            "dashboard_init",
            &json!({"dashboardId":"sales-board","title":"Sales","pageId":"board","pageTitle":"Sales"}),
        )
        .unwrap();
    let imported = service
        .call(
            "dataset_import",
            &json!({"pageId":"board","datasetId":"sales","expectedRevision":1,"rows":[{"region":"East","amount":12},{"region":"West","amount":20}]}),
        )
        .unwrap();
    assert_eq!(
        imported["document"]["manifest"]["datasets"]["sales"]["fields"]["region"]["type"],
        "string"
    );
    let added = service
        .call(
            "page_submit",
            &json!({"pageId":"board","expectedRevision":2,"operations":[
                {"op":"put_component","id":"detail","value":{"kind":"table","datasetId":"sales","title":"Details"}},
                {"op":"set_filters","value":[{"id":"region","field":"region","op":"in","values":[],"componentIds":["detail"]}]}
            ]}),
        )
        .unwrap();
    assert_eq!(added["ok"], true);
    service
        .call(
            "dashboard_update",
            &json!({"loading":{"preloadFilterIds":["region"]}}),
        )
        .unwrap();
    let first = service
        .call("page_get", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(
        first["document"]["computed"]["filterOptions"]["region"],
        json!(["East", "West"])
    );
    let cached = service
        .call("page_get", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(
        cached["document"]["computed"]["filterPages"]["region"],
        first["document"]["computed"]["filterPages"]["region"]
    );
    let dir = service.store.runtime_root.join("filter-options");
    let cache = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    fs::write(&cache, b"invalid cache").unwrap();
    let repaired = service
        .call("page_get", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(
        repaired["document"]["computed"]["filterOptions"]["region"],
        json!(["East", "West"])
    );
    assert!(serde_json::from_slice::<Value>(&fs::read(&cache).unwrap()).is_ok());
    let revision = added["revision"].clone();
    let changed = service
        .call(
            "page_submit",
            &json!({"pageId":"board","expectedRevision":revision,"operations":[{"op":"set_title","value":"Updated"}]}),
        )
        .unwrap();
    let saved_view = service
        .call(
            "page_view",
            &json!({"pageId":"board","expectedRevision":changed["revision"],"responseMode":"patch","componentIds":["detail"]}),
        )
        .unwrap();
    assert_eq!(saved_view["revision"], changed["revision"]);
    error(
        &service,
        "page_view",
        json!({"pageId":"board","dataVersion":"stale","expectedRevision":changed["revision"]}),
        "REVISION_CONFLICT",
    );
    assert_eq!(
        doctor::data_version(&service.store.get("board", false).unwrap()).unwrap(),
        first["document"]["dataVersion"].as_str().unwrap()
    );
}

// @wu-test type=boundary | scope=service argument validation | protects=malformed read, edit and diagnostic requests cannot mutate valid project state
#[test]
fn service_invalid_arguments_fail_with_traceable_errors() {
    let root = TempDir::new().unwrap();
    let service = service(root.path(), true);
    let revision = saved(&service);
    for (tool, args, code) in [
        ("unknown", json!({}), "UNKNOWN_TOOL"),
        ("page_list", json!([]), "INVALID_ARGUMENT"),
        (
            "page_submit",
            json!({"pageId":"board","expectedRevision":revision,"operations":{}}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_submit",
            json!({"pageId":"board","expectedRevision":revision,"operations":[{"op":"set_chart","id":"detail","chartType":"bar"}]}),
            "UNSUPPORTED_CHART_FAMILY",
        ),
        (
            "page_submit",
            json!({"pageId":"board","expectedRevision":revision,"operations":[{"op":"set_annotations","value":[]}]}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_view",
            json!({"pageId":"board","includeEvidence":"yes"}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_view",
            json!({"pageId":"board","includeEvidence":true,"responseMode":"full"}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_view",
            json!({"pageId":"board","responseMode":"patch","componentIds":[1]}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_view",
            json!({"pageId":"board","responseMode":"patch","includeFilterOptions":1}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_view",
            json!({"pageId":"board","responseMode":"patch","tableStates":[]}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"pageId":"board","componentId":"detail","limit":0}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"pageId":"board","componentId":"detail","offset":-1}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"pageId":"board","componentId":"detail","search":"x".repeat(1001)}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"pageId":"board","componentId":"missing"}),
            "INVALID_ARGUMENT",
        ),
        (
            "dataset_export",
            json!({"pageId":"board","datasetId":"missing"}),
            "INVALID_ARGUMENT",
        ),
        (
            "page_doctor",
            json!({"pageId":"board","mode":"invalid"}),
            "INVALID_ARGUMENT",
        ),
        (
            "runtime_report_error",
            json!({"requestId":"x".repeat(65)}),
            "INVALID_ARGUMENT",
        ),
        (
            "runtime_report_error",
            json!({"code":"EXECUTE"}),
            "INVALID_ARGUMENT",
        ),
        (
            "runtime_report_error",
            json!({"code":"CLIENT_DATA_APPLIED","durationMs":-1}),
            "INVALID_ARGUMENT",
        ),
    ] {
        error(&service, tool, args, code);
    }
    assert_eq!(service.store.revision("board").unwrap(), revision);
    assert_eq!(
        service.call("runtime_keepalive", &json!({})).unwrap(),
        json!({"ok":true})
    );
    assert_eq!(
        service
            .call("page_validate", &json!({"pageId":"board"}))
            .unwrap(),
        json!({"valid":true})
    );
    let report = service
        .call(
            "runtime_report_error",
            &json!({"requestId":"client-request","code":"CLIENT_DATA_APPLIED","durationMs":12.5}),
        )
        .unwrap();
    assert_eq!(report["ok"], true);
    let diagnostics = service
        .call(
            "runtime_diagnostics",
            &json!({"requestId":"client-request"}),
        )
        .unwrap();
    assert!(diagnostics.to_string().contains("CLIENT_DATA_APPLIED"));
    let info = service
        .call("runtime_info", &json!({"pageId":"board"}))
        .unwrap();
    assert_eq!(info["runtimeLanguage"], "rust");
}

// @wu-test type=integration | scope=page annotations CAS and parallel appends | protects=concurrent annotation writes overwrite or duplicate committed page notes
#[test]
fn annotation_compare_and_swap_and_parallel_appends_preserve_every_commit() {
    let (_root, store) = setup();
    let store = Arc::new(store);
    let ready = Arc::new(Barrier::new(3));
    let writers = ["first", "second"].map(|id| {
        let store = Arc::clone(&store);
        let ready = Arc::clone(&ready);
        std::thread::spawn(move || {
            ready.wait();
            store.update_annotations("board", Some(&[]), vec![annotation(id, id)])
        })
    });
    ready.wait();
    let results = writers.map(|writer| writer.join().unwrap());
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .find_map(|result| result.as_ref().err())
            .unwrap()
            .code,
        "REVISION_CONFLICT"
    );
    let ready = Arc::new(Barrier::new(3));
    let writers = ["third", "fourth"].map(|id| {
        let store = Arc::clone(&store);
        let ready = Arc::clone(&ready);
        std::thread::spawn(move || {
            ready.wait();
            store.append_annotation("board", &annotation(id, id), None)
        })
    });
    ready.wait();
    let receipts = writers.map(|writer| writer.join().unwrap().unwrap());
    for receipt in &receipts {
        let id = receipt["annotation"]["id"].as_str().unwrap();
        let retried = store
            .append_annotation("board", &annotation(id, id), None)
            .unwrap();
        assert_eq!(retried["annotation"]["id"], receipt["annotation"]["id"]);
    }
    let state = store.annotation_state("board", None).unwrap();
    assert_eq!(state["annotations"].as_array().unwrap().len(), 3);
}
