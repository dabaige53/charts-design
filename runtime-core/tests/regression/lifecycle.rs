use charts_design_core::runtime::{
    data::LocalData,
    doctor, model,
    service::Service,
    store::{self, Store},
    versions::Versions,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    sync::{mpsc, Arc, Barrier},
    time::Duration,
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
    let result = service
        .call(
            "dashboard_submit",
            &json!({"dashboardId":"board","createTitle":"Sales","operations":sales_operations()}),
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

// @wu-test type=integration | scope=saved version lifecycle | protects=edit batches, historical queries and reviewed deletion cannot alter a draft or publication silently
#[test]
fn saved_versions_batches_and_reviewed_deletion_preserve_separate_heads() {
    let root = TempDir::new().unwrap();
    let service = service(root.path(), true);
    let first = saved(&service);
    let batch = service
        .call(
            "dashboard_edit_begin",
            &json!({"dashboardId":"board","expectedRevision":first}),
        )
        .unwrap();
    assert_eq!(
        service
            .call(
                "dashboard_edit_begin",
                &json!({"dashboardId":"board","expectedRevision":first})
            )
            .unwrap(),
        batch
    );
    let edited = service.call("dashboard_patch", &json!({"dashboardId":"board","expectedRevision":first,"operations":[{"op":"set_title","value":"Revised sales"}]})).unwrap();
    let second = edited["document"]["revision"].as_i64().unwrap();
    assert_eq!(second, first + 1);
    assert_eq!(
        service.store.readable("board").unwrap()["manifest"]["title"],
        "Sales"
    );
    error(
        &service,
        "dashboard_edit_finish",
        json!({"dashboardId":"board","expectedRevision":second,"batchId":"wrong"}),
        "INVALID_DOCUMENT",
    );
    let finished = service.call("dashboard_edit_finish", &json!({"dashboardId":"board","expectedRevision":second,"batchId":batch["batch_id"],"name":"Reviewed"})).unwrap();
    assert_eq!(finished["ok"], true);
    assert_eq!(finished["checkpoint"]["revision"], second);
    assert_eq!(finished["nextAction"], "dashboard_preview");
    let diff = service
        .call(
            "dashboard_history_diff",
            &json!({"dashboardId":"board","fromRevision":first,"toRevision":second}),
        )
        .unwrap();
    assert!(diff["diff"].as_str().unwrap().contains("Revised sales"));
    let history = service
        .call(
            "dashboard_history",
            &json!({"dashboardId":"board","offset":0,"limit":2}),
        )
        .unwrap();
    assert_eq!(history["history"][0]["revision"], second);
    assert_eq!(history["history"][0]["name"], "Reviewed");
    assert_eq!(history["history"].as_array().unwrap().len(), 2);
    let labeled = service.call("dashboard_version_label", &json!({"dashboardId":"board","expectedRevision":second,"revision":first,"name":"Baseline","published":true})).unwrap();
    assert_eq!(labeled["name"], "Baseline");
    let published = Versions::new(&service.store)
        .unwrap()
        .publish("board", second, first)
        .unwrap();
    assert_eq!(published["publishedRevision"], first);
    let historical = service.call("dashboard_version_query", &json!({"dashboardId":"board","revision":first,"operation":"details","request":{"componentId":"detail","sort":[{"field":"amount","direction":"desc"}],"limit":1}})).unwrap();
    assert_eq!(historical["rows"][0]["amount"], 20);
    assert_eq!(historical["totalRows"], 3);
    let historical_view = service.call("dashboard_version_query", &json!({"dashboardId":"board","revision":first,"operation":"view","request":{"responseMode":"patch","componentIds":["total"],"includeEvidence":true}})).unwrap();
    assert_eq!(historical_view["revision"], first);
    assert_eq!(
        historical_view["evidence"]["total"]["metrics"]["revenue"]["unit"],
        "USD"
    );
    let options = service.call("dashboard_version_query", &json!({"dashboardId":"board","revision":first,"operation":"options","request":{"filterId":"region"}})).unwrap();
    assert_eq!(options["values"], json!(["East", "West"]));
    let semantics = service.call("dashboard_version_query", &json!({"dashboardId":"board","revision":first,"operation":"semantic","request":{"componentId":"total"}})).unwrap();
    assert_eq!(semantics["certified"], false);
    assert_eq!(
        semantics["metrics"]["revenue"]["definition"],
        "Net booked revenue"
    );
    let csv = service.call("dashboard_version_query", &json!({"dashboardId":"board","revision":first,"operation":"export","request":{"datasetId":"sales"}})).unwrap();
    assert_eq!(csv["export"]["rowCount"], 3);
    error(
        &service,
        "dashboard_version_query",
        json!({"dashboardId":"board","revision":first,"operation":"delete"}),
        "INVALID_ARGUMENT",
    );
    error(
        &service,
        "dashboard_version_query",
        json!({"dashboardId":"board","revision":first,"operation":"view","request":[]}),
        "INVALID_ARGUMENT",
    );
    let restored = service.call("dashboard_restore", &json!({"dashboardId":"board","expectedRevision":second,"revision":first,"useCurrentData":true})).unwrap();
    let third = restored["document"]["revision"].as_i64().unwrap();
    assert_eq!(restored["document"]["manifest"]["title"], "Sales");
    let before = service
        .call("dashboard_version_status", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(before["draftRevision"], third);
    assert_eq!(before["savedRevision"], second);
    assert_eq!(before["publishedRevision"], first);
    error(
        &service,
        "dashboard_version_delete",
        json!({"dashboardId":"board","expectedRevision":third,"revision":first}),
        "CONFIRMATION_REQUIRED",
    );
    let plan = service
        .call(
            "dashboard_version_delete_preview",
            &json!({"dashboardId":"board","expectedRevision":third,"revision":first}),
        )
        .unwrap();
    assert_eq!(plan["clearsPublication"], true);
    service.call("dashboard_annotations_update", &json!({"dashboardId":"board","append":{"id":"note","text":"Review changed","createdAt":"2026-11-28"}})).unwrap();
    error(
        &service,
        "dashboard_version_delete",
        json!({"dashboardId":"board","expectedRevision":third,"revision":first,"confirmation":plan["token"]}),
        "PLAN_CHANGED",
    );
    let plan = service
        .call(
            "dashboard_version_delete_preview",
            &json!({"dashboardId":"board","expectedRevision":third,"revision":first}),
        )
        .unwrap();
    let deleted = service.call("dashboard_version_delete", &json!({"dashboardId":"board","expectedRevision":third,"revision":first,"confirmation":plan["token"]})).unwrap();
    assert_eq!(deleted["deleted"], true);
    assert_eq!(service.store.revision("board").unwrap(), third);
    let state = service
        .call("dashboard_version_status", &json!({"dashboardId":"board"}))
        .unwrap();
    assert!(state["publishedRevision"].is_null());
    error(
        &service,
        "dashboard_version_get",
        json!({"dashboardId":"board","revision":first}),
        "NOT_FOUND",
    );
    error(
        &service,
        "dashboard_version_delete_status",
        json!({"dashboardId":"board","jobId":"local"}),
        "UNSUPPORTED_OPERATION",
    );
    assert_eq!(
        service
            .call(
                "dashboard_annotations",
                &json!({"dashboardId":"board","includeTargets":false})
            )
            .unwrap()["count"],
        1
    );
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
            "dashboard_annotations_update",
            &json!({"dashboardId":"board","append":note}),
        )
        .unwrap();
    let notes = service
        .call("dashboard_annotations", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(notes["targets"]["note"]["componentExists"], true);
    assert_eq!(notes["targets"]["note"]["title"], "Revenue");
    assert_eq!(
        notes["annotations"][0]["context"]["designRevision"],
        revision
    );
    error(
        &service,
        "dashboard_annotations_update",
        json!({"dashboardId":"board","append":note,"expectedRevision":revision}),
        "INVALID_ARGUMENT",
    );
    error(
        &service,
        "dashboard_annotations_update",
        json!({"dashboardId":"board","expectedRevision":revision,"expectedAnnotations":{},"annotations":[]}),
        "INVALID_ARGUMENT",
    );
    error(
        &service,
        "dashboard_annotations",
        json!({"dashboardId":"board","includeTargets":"yes"}),
        "INVALID_ARGUMENT",
    );
    service.call("dashboard_patch", &json!({"dashboardId":"board","expectedRevision":revision,"operations":[{"op":"remove_component","id":"total"}]})).unwrap();
    let result = service
        .call("dashboard_annotations", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(result["count"], 1);
    assert_eq!(result["targets"]["note"]["componentExists"], false);
    assert_eq!(
        result["annotations"][0]["context"]["designRevision"],
        revision
    );
    error(
        &service,
        "dashboard_annotations_update",
        json!({"dashboardId":"board","expectedRevision":revision,"expectedAnnotations":notes["annotations"],"annotations":[]}),
        "REVISION_CONFLICT",
    );
}

// @wu-test type=integration | scope=imported annotation provenance | protects=creating a destination at revision one must retain the original annotation revision, data versions and filters without trusting forged context on subsequent edits
#[test]
fn importing_annotations_preserves_source_context_and_recomputes_new_notes() {
    let root = TempDir::new().unwrap();
    let source = service(&root.path().join("source"), true);
    let source_revision = saved(&source);
    assert!(source_revision > 1);
    let annotated = source.store.append_annotation(
        "board",
        &json!({"id":"original-note","componentId":"total","text":"Source review","createdAt":"2026-11-28"}),
        None,
    ).unwrap()["annotation"].clone();
    let context = annotated["context"].clone();
    let original = source.store.get("board", false).unwrap();
    assert_eq!(context["designRevision"], source_revision);
    assert_eq!(context["dataVersions"], original["snapshot"]["datasetRefs"]);
    assert_eq!(context["filters"], original["manifest"]["filters"]);
    source.call("dashboard_patch", &json!({"dashboardId":"board","expectedRevision":source_revision,"operations":[{"op":"set_title","value":"Newer source draft"}]})).unwrap();
    let document = source
        .store
        .hydrate(&source.store.get("board", false).unwrap())
        .unwrap();
    assert_eq!(document["revision"], source_revision + 1);

    let destination_root = root.path().join("destination");
    let destination = service(&destination_root, true);
    let imported = destination
        .store
        .create("board", "Imported", Some(&document))
        .unwrap();
    assert_eq!(imported["revision"], 1);
    assert_eq!(imported["manifest"]["annotations"], json!([annotated]));
    assert_eq!(imported["manifest"]["annotations"][0]["context"], context);
    assert_eq!(
        destination.store.readable("board").unwrap()["manifest"]["annotations"][0]["context"],
        context
    );
    let compact = destination.store.get("board", false).unwrap();
    assert_eq!(
        compact["snapshot"]["datasetRefs"],
        original["snapshot"]["datasetRefs"]
    );
    let new_context = json!({"designRevision":1,"dataVersions":compact["snapshot"]["datasetRefs"],"filters":compact["manifest"]["filters"]});
    let added = destination.store.append_annotation(
        "board",
        &json!({"id":"destination-note","text":"Destination review","createdAt":"2026-11-28","context":{"designRevision":999,"dataVersions":{},"filters":[]}}),
        None,
    ).unwrap();
    assert_eq!(added["annotation"]["context"], new_context);
    let previous =
        destination.store.annotation_state("board", false).unwrap()["annotations"].clone();
    let mut edited = previous.clone();
    edited[0]["text"] = json!("Reviewed again");
    edited[0]["context"] = json!({"designRevision":999});
    let updated = destination
        .store
        .update_annotations("board", 1, &previous, &edited)
        .unwrap();
    assert_eq!(updated["annotations"][0]["context"], context);
    assert_eq!(updated["annotations"][1]["context"], new_context);
    assert_eq!(destination.store.revision("board").unwrap(), 1);
    drop(destination);
    let reopened = service(&destination_root, true);
    assert_eq!(
        reopened.store.get("board", false).unwrap()["manifest"]["annotations"],
        updated["annotations"]
    );

    let mut without_context = model::new_document("fresh", "Imported without provenance").unwrap();
    without_context["manifest"]["annotations"] =
        json!([{"id":"note","text":"Initial review","createdAt":"2026-11-28"}]);
    let initialized = reopened
        .store
        .create("fresh", "Imported", Some(&without_context))
        .unwrap();
    assert_eq!(
        initialized["manifest"]["annotations"][0]["context"],
        json!({"designRevision":1,"dataVersions":{},"filters":[]})
    );
}

// @wu-test type=integration | scope=legacy SQLite migrations | protects=legacy edits, data references and migration rollback remain readable without project-only APIs
#[test]
fn legacy_store_migration_and_rollback_keep_rows_and_history() {
    let root = TempDir::new().unwrap();
    let service = service(root.path(), false);
    let doc = model::apply_operations(
        &model::new_document("board", "Legacy").unwrap(),
        &sales_operations(),
    )
    .unwrap();
    let created = service
        .call(
            "dashboard_create",
            &json!({"dashboardId":"board","document":doc}),
        )
        .unwrap();
    assert_eq!(created["document"]["revision"], 1);
    assert_eq!(
        created["document"]["manifest"]["sources"]["source"]["verification"],
        "supplied"
    );
    error(
        &service,
        "dashboard_submit",
        json!({"dashboardId":"board","expectedRevision":1}),
        "PROJECT_REQUIRED",
    );
    let migration = service
        .call(
            "dashboard_migrate",
            &json!({"dashboardId":"board","expectedRevision":1}),
        )
        .unwrap();
    let backup = migration["migration"]["backupId"].clone();
    assert_eq!(migration["migration"]["revisionsMigrated"], 1);
    assert_eq!(migration["document"]["snapshot"]["localMode"], true);
    let compact = service.store.get("board", false).unwrap();
    assert_eq!(compact["snapshot"]["datasetRefs"]["sales"]["rowCount"], 3);
    let inspect = service
        .call("dashboard_data_inspect", &json!({"dashboardId":"board"}))
        .unwrap();
    assert!(inspect["configBytes"].as_u64().unwrap() > 0);
    assert_eq!(inspect["datasets"]["sales"]["rowCount"], 3);
    error(
        &service,
        "dashboard_migration_rollback",
        json!({"dashboardId":"board","expectedRevision":1,"backupId":"../outside"}),
        "INVALID_DOCUMENT",
    );
    let rolled = service
        .call(
            "dashboard_migration_rollback",
            &json!({"dashboardId":"board","expectedRevision":1,"backupId":backup}),
        )
        .unwrap();
    assert_eq!(rolled["document"]["revision"], 2);
    let rows = service.call("component_data", &json!({"dashboardId":"board","componentId":"detail","sort":[{"field":"amount","direction":"asc"}]})).unwrap();
    assert_eq!(rows["rows"][0]["amount"], 12);
    assert_eq!(rows["totalRows"], 3);
    let history = service
        .call("dashboard_history", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(history["history"][0]["action"], "migration-rollback");
    let annotations = service
        .call("dashboard_annotations", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(annotations["independentSave"], false);
    assert_eq!(annotations["count"], 0);
    let list = service.call("dashboard_list", &json!({})).unwrap();
    assert_eq!(list["dashboards"].as_array().unwrap().len(), 1);
    error(
        &service,
        "dashboard_migrate",
        json!({"dashboardId":"board","expectedRevision":1}),
        "REVISION_CONFLICT",
    );
}

// @wu-test type=integration | scope=SQLite table attach | protects=table attachment validates the revision before importing and preserves declared field order
#[test]
fn import_preview_and_preloaded_options_share_real_immutable_data() {
    let root = TempDir::new().unwrap();
    let mut service = service(root.path(), true);
    service
        .call("dashboard_create", &json!({"dashboardId":"board"}))
        .unwrap();
    let imported = service.call("dataset_import", &json!({"dashboardId":"board","datasetId":"sales","expectedRevision":1,"rows":[{"region":"East","amount":12},{"region":"West","amount":20}]})).unwrap();
    assert_eq!(
        imported["document"]["manifest"]["datasets"]["sales"]["fields"]["region"]["type"],
        "string"
    );
    let added = service.call("dashboard_submit", &json!({"dashboardId":"board","expectedRevision":2,"operations":[{"op":"put_component","id":"detail","value":{"kind":"table","datasetId":"sales","title":"Details"}},{"op":"set_filters","value":[{"id":"region","field":"region","op":"in","values":[],"componentIds":["detail"]}]}]})).unwrap();
    assert_eq!(added["ok"], true);
    service.store.config["loading"]["preloadFilterIds"] = json!(["region"]);
    let first = service
        .call("dashboard_get", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(
        first["document"]["computed"]["filterOptions"]["region"],
        json!(["East", "West"])
    );
    let cached = service
        .call("dashboard_get", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(
        cached["document"]["computed"]["filterPages"]["region"],
        first["document"]["computed"]["filterPages"]["region"]
    );
    let dir = service.store.runtime_root.join("filter-options");
    let cache = fs::read_dir(&dir).unwrap().next().unwrap().unwrap().path();
    fs::write(&cache, b"invalid cache").unwrap();
    let repaired = service
        .call("dashboard_get", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(
        repaired["document"]["computed"]["filterOptions"]["region"],
        json!(["East", "West"])
    );
    assert!(serde_json::from_slice::<Value>(&fs::read(&cache).unwrap()).is_ok());
    let revision = added["revision"].clone();
    let changed = service.call("dashboard_patch", &json!({"dashboardId":"board","expectedRevision":revision,"operations":[{"op":"set_title","value":"Unsaved"}]})).unwrap();
    let saved_view = service.call("dashboard_view", &json!({"dashboardId":"board","expectedRevision":revision,"responseMode":"patch","componentIds":["detail"]})).unwrap();
    assert_eq!(saved_view["revision"], revision);
    error(
        &service,
        "dashboard_view",
        json!({"dashboardId":"board","dataVersion":"stale","expectedRevision":changed["document"]["revision"]}),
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
        ("dashboard_list", json!([]), "INVALID_ARGUMENT"),
        (
            "dashboard_submit",
            json!({"dashboardId":"board","createTitle":"Duplicate","expectedRevision":revision}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_patch",
            json!({"dashboardId":"board","expectedRevision":revision,"operations":{}}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_patch",
            json!({"dashboardId":"board","expectedRevision":revision,"expectedAnnotations":{},"operations":[{"op":"set_title","value":"Other"}]}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_patch",
            json!({"dashboardId":"board","expectedRevision":revision,"operations":[{"op":"set_chart","id":"detail","chartType":"bar"}]}),
            "UNSUPPORTED_CHART_FAMILY",
        ),
        (
            "dashboard_submit",
            json!({"dashboardId":"board","expectedRevision":revision,"operations":[{"op":"set_annotations","value":[]}]}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_view",
            json!({"dashboardId":"board","includeEvidence":"yes"}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_view",
            json!({"dashboardId":"board","includeEvidence":true,"responseMode":"full"}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_view",
            json!({"dashboardId":"board","responseMode":"patch","componentIds":[1]}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_view",
            json!({"dashboardId":"board","responseMode":"patch","includeFilterOptions":1}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_view",
            json!({"dashboardId":"board","responseMode":"patch","tableStates":[]}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"dashboardId":"board","componentId":"detail","limit":0}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"dashboardId":"board","componentId":"detail","offset":-1}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"dashboardId":"board","componentId":"detail","search":"x".repeat(1001)}),
            "INVALID_ARGUMENT",
        ),
        (
            "component_data",
            json!({"dashboardId":"board","componentId":"missing"}),
            "INVALID_ARGUMENT",
        ),
        (
            "dataset_export",
            json!({"dashboardId":"board","datasetId":"missing"}),
            "INVALID_ARGUMENT",
        ),
        (
            "dashboard_history",
            json!({"dashboardId":"board","limit":0}),
            "INVALID_DOCUMENT",
        ),
        (
            "dashboard_doctor",
            json!({"dashboardId":"board","mode":"invalid"}),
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
            .call("dashboard_validate", &json!({"dashboardId":"board"}))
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
        .call("runtime_info", &json!({"dashboardId":"board"}))
        .unwrap();
    assert_eq!(info["dashboardRevision"], revision);
    assert_eq!(info["runtimeLanguage"], "rust");
}

// @wu-test type=integration | scope=project persistence configuration | protects=invalid project metadata cannot redirect assets or discard existing checkpoints
#[test]
fn project_configuration_and_checkpoint_boundaries_preserve_existing_state() {
    let root = TempDir::new().unwrap();
    let mut defaults = store::defaults();
    let project = root.path().join("project");
    fs::create_dir_all(&project).unwrap();
    defaults["loading"]["pageSize"] = json!(20);
    store::write_json(&project.join("charts-project.json"), &defaults).unwrap();
    let service = service(root.path(), true);
    assert_eq!(service.store.config["loading"]["pageSize"], 20);
    let revision = saved(&service);
    assert!(service.store.cloud_assets().is_err());
    assert_eq!(
        service
            .store
            .label_checkpoint("board", revision, revision, "", false)
            .unwrap_err()
            .code,
        "INVALID_DOCUMENT"
    );
    assert_eq!(
        service
            .store
            .label_checkpoint("board", revision + 1, revision, "Name", false)
            .unwrap_err()
            .code,
        "REVISION_CONFLICT"
    );
    assert_eq!(
        service
            .store
            .label_checkpoint("board", revision, 999, "Name", false)
            .unwrap_err()
            .code,
        "INVALID_DOCUMENT"
    );
    assert_eq!(
        service.store.diff("board", revision, 999).unwrap_err().code,
        "INVALID_DOCUMENT"
    );
    assert_eq!(
        service
            .store
            .checkpoint("missing", 1, "Name", false, None)
            .unwrap_err()
            .code,
        "REVISION_CONFLICT"
    );
    assert_eq!(
        service.store.begin("board", revision + 1).unwrap_err().code,
        "REVISION_CONFLICT"
    );
    let old = service.store.get("board", false).unwrap();
    let reference = old["snapshot"]["datasetRefs"]["sales"].clone();
    let new_data = service
        .store
        .data
        .import_rows(
            &[json!({"region":"Latest","month":"2026-03-01","amount":99,"baseline":80})],
            &old["manifest"]["datasets"]["sales"]["fields"],
        )
        .unwrap();
    let changed = service.store.mutate("board", revision, Some(&[json!({"op":"put_dataset_ref","id":"sales","meta":old["manifest"]["datasets"]["sales"],"ref":new_data})]), None, false, None).unwrap();
    let next = changed["revision"].as_i64().unwrap();
    let restored = service
        .store
        .mutate("board", next, None, Some(revision), true, None)
        .unwrap();
    assert_eq!(
        restored["snapshot"]["datasetRefs"]["sales"]["version"],
        new_data["version"]
    );
    let original = service
        .store
        .mutate("board", next, None, Some(revision), false, None)
        .unwrap();
    assert_eq!(
        original["snapshot"]["datasetRefs"]["sales"]["version"],
        reference["version"]
    );
    drop(service);
    let reopened = Store::new(&root.path().join("new-cache"), Some(&project)).unwrap();
    assert_eq!(
        reopened.get("board", false).unwrap()["snapshot"]["datasetRefs"]["sales"]["version"],
        reference["version"]
    );
    assert_eq!(
        reopened
            .history("board", 0, 100)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

fn setup() -> (tempfile::TempDir, Store) {
    let root = tempfile::tempdir().unwrap();
    let store = Store::new(
        &root.path().join("cache"),
        Some(&root.path().join("project")),
    )
    .unwrap();
    (root, store)
}
fn annotation(id: &str, text: &str) -> Value {
    json!({"id":id,"text":text,"createdAt":"2026-11-28T00:00:00+00:00"})
}
// @wu-test type=integration | scope=Store revisions | protects=草稿写入、批注和镜像更新误改已保存版本
#[test]
fn project_edits_annotations_and_mirrors_keep_independent_versions() {
    let (_root, store) = setup();
    store.create("board", "Before", None).unwrap();
    let changed = store
        .mutate(
            "board",
            1,
            Some(&[json!({"op":"set_title","value":"After"})]),
            None,
            false,
            None,
        )
        .unwrap();
    assert_eq!(changed["revision"], 2);
    assert_eq!(store.display_revision("board").unwrap(), Some(1));
    assert_eq!(
        store.readable("board").unwrap()["manifest"]["title"],
        "Before"
    );
    let repeated = store
        .mutate(
            "board",
            2,
            Some(&[json!({"op":"set_title","value":"After"})]),
            None,
            false,
            None,
        )
        .unwrap();
    assert_eq!(repeated["revision"], 2);
    let failed = store.mutate(
        "board",
        2,
        Some(&[
            json!({"op":"set_title","value":"Not committed"}),
            json!({"op":"set_theme","value":"invalid"}),
        ]),
        None,
        false,
        None,
    );
    assert!(failed.is_err());
    assert_eq!(
        store.get("board", false).unwrap()["manifest"]["title"],
        "After"
    );
    let saved = store
        .update_annotations(
            "board",
            2,
            &json!([]),
            &json!([annotation("note", "Keep this feedback")]),
        )
        .unwrap();
    assert_eq!(store.revision("board").unwrap(), 2);
    assert_eq!(saved["annotations"][0]["context"]["designRevision"], 2);
    assert_eq!(
        store
            .update_annotations("board", 2, &json!([]), &json!([]))
            .unwrap_err()
            .code,
        "ANNOTATION_CONFLICT"
    );
    let db = store.connect().unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM annotation_events", [], |r| r.get(0))
        .unwrap();
    fs::remove_file(store.root.join("board/annotations.json")).unwrap();
    store
        .update_annotations("board", 2, &saved["annotations"], &saved["annotations"])
        .unwrap();
    assert!(store.root.join("board/annotations.json").is_file());
    assert_eq!(
        db.query_row::<i64, _, _>("SELECT count(*) FROM annotation_events", [], |r| r.get(0))
            .unwrap(),
        count
    );
    drop(db);
    let restored = store
        .mutate("board", 2, None, Some(1), false, None)
        .unwrap();
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["manifest"]["title"], "Before");
    assert_eq!(restored["manifest"]["annotations"], saved["annotations"]);
    store
        .checkpoint("board", 3, "Reviewed", false, None)
        .unwrap();
    assert_eq!(store.display_revision("board").unwrap(), Some(3));
    assert!(store.root.join("board/checkpoints/3.json").is_file());
}
// @wu-test type=integration | scope=Versions retention | protects=检查点清理误删正式版本或接受过期删除计划
#[test]
fn releases_survive_checkpoint_retention_and_stale_deletion_is_rejected() {
    let (_root, store) = setup();
    store.create("board", "Saved", None).unwrap();
    let versions = Versions::new(&store).unwrap();
    versions.publish("board", 1, 1).unwrap();
    versions.publish("board", 1, 1).unwrap();
    assert_eq!(
        versions.status("board").unwrap()["releases"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    store
        .connect()
        .unwrap()
        .execute("DELETE FROM revisions WHERE board_id=?", ["board"])
        .unwrap();
    assert_eq!(
        versions.read("board", 1).unwrap()["manifest"]["title"],
        "Saved"
    );
    let old_plan = versions.delete_preview("board", 1, 1).unwrap();
    store
        .update_annotations(
            "board",
            1,
            &json!([]),
            &json!([annotation("note", "Changes review impact")]),
        )
        .unwrap();
    assert_eq!(
        versions
            .delete_checkpoint("board", 1, 1, old_plan["token"].as_str())
            .unwrap_err()
            .code,
        "PLAN_CHANGED"
    );
    let plan = versions.delete_preview("board", 1, 1).unwrap();
    assert_eq!(plan["clearsPublication"], true);
    versions
        .delete_checkpoint("board", 1, 1, plan["token"].as_str())
        .unwrap();
    assert_eq!(store.revision("board").unwrap(), 2);
    assert_eq!(
        store.get("board", false).unwrap()["manifest"]["annotations"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(versions.status("board").unwrap()["publishedRevision"].is_null());
    drop(versions);
    assert!(Versions::new(&store).unwrap().status("board").unwrap()["publishedRevision"].is_null());
    assert!(Versions::new(&store).unwrap().read("board", 1).is_err());
}
// @wu-test type=integration | scope=Store concurrent annotations | protects=替换冲突或并发追加丢失批注
#[test]
fn annotation_compare_and_swap_and_parallel_appends_preserve_every_commit() {
    let (_root, store) = setup();
    store.create("board", "Review", None).unwrap();
    let store = Arc::new(store);
    let ready = Arc::new(Barrier::new(3));
    let writers = ["first", "second"].map(|id| {
        let store = Arc::clone(&store);
        let ready = Arc::clone(&ready);
        std::thread::spawn(move || {
            ready.wait();
            store.update_annotations("board", 1, &json!([]), &json!([annotation(id, id)]))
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
        "ANNOTATION_CONFLICT"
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
        assert_eq!(
            store
                .append_annotation("board", &annotation(id, id), None)
                .unwrap(),
            *receipt
        );
    }
    let state = store.annotation_state("board", false).unwrap();
    assert_eq!(state["revision"], 1);
    assert_eq!(state["annotations"].as_array().unwrap().len(), 3);
    assert_eq!(
        serde_json::from_slice::<Value>(
            &fs::read(store.root.join("board/annotations.json")).unwrap()
        )
        .unwrap(),
        state["annotations"]
    );
    let events: Value = serde_json::from_slice(
        &fs::read(store.root.join("board/annotation-history.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(events.as_array().unwrap().len(), 3);
    assert_eq!(
        serde_json::from_str::<Value>(events[2]["payload"].as_str().unwrap()).unwrap(),
        state["annotations"]
    );
}
// @wu-test type=integration | scope=Store annotation mirrors | protects=数据库已提交但重试无法恢复镜像
#[test]
fn annotation_retry_repairs_a_failed_mirror_after_database_commit() {
    let (_root, store) = setup();
    store.create("board", "Review", None).unwrap();
    let mirror = store.root.join("board/annotations.json");
    fs::remove_file(&mirror).unwrap();
    fs::create_dir(&mirror).unwrap();
    let note = annotation("note", "Committed once");
    assert!(store.append_annotation("board", &note, None).is_err());
    let state = store.annotation_state("board", false).unwrap();
    assert_eq!(state["annotations"].as_array().unwrap().len(), 1);
    fs::remove_dir(&mirror).unwrap();
    let receipt = store.append_annotation("board", &note, None).unwrap();
    assert_eq!(receipt["annotation"], state["annotations"][0]);
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&mirror).unwrap()).unwrap(),
        state["annotations"]
    );
    assert_eq!(store.revision("board").unwrap(), 1);
    let db = store.connect().unwrap();
    assert_eq!(
        db.query_row::<i64, _, _>(
            "SELECT count(*) FROM annotation_events WHERE board_id=?",
            ["board"],
            |row| row.get(0)
        )
        .unwrap(),
        1
    );
}
// @wu-test type=integration | scope=Store annotation comparison | protects=浏览器往返数值等价的批注错误地产生修订
#[test]
fn annotation_cas_accepts_browser_number_round_trips_without_new_revisions() {
    let (_root, store) = setup();
    store.create("board", "Review", None).unwrap();
    let mut note = annotation("note", "Same position");
    note["anchor"] = json!({"scope":"page","kind":"area","quote":"","rect":{"x":0.0,"y":0.0,"width":1.0,"height":1.0}});
    store.append_annotation("board", &note, None).unwrap();
    let original = store.annotation_state("board", false).unwrap()["annotations"].clone();
    let mut browser = original.clone();
    browser[0]["anchor"]["rect"] = json!({"x":0,"y":0,"width":1,"height":1});
    assert_ne!(original, browser);
    store
        .update_annotations("board", 1, &browser, &browser)
        .unwrap();
    let unchanged = store
        .mutate(
            "board",
            1,
            Some(&[json!({"op":"set_annotations","value":browser})]),
            None,
            false,
            None,
        )
        .unwrap();
    assert_eq!(unchanged["revision"], 1);
    let db = store.connect().unwrap();
    assert_eq!(
        db.query_row::<i64, _, _>("SELECT count(*) FROM annotation_events", [], |row| row
            .get(0))
            .unwrap(),
        1
    );
    assert_eq!(
        store.annotation_state("board", false).unwrap()["annotations"],
        original
    );
    let mut edited = browser.clone();
    edited[0]["text"] = json!("Updated feedback");
    store
        .update_annotations("board", 1, &browser, &edited)
        .unwrap();
    assert_eq!(store.revision("board").unwrap(), 1);
    assert_eq!(
        store.annotation_state("board", false).unwrap()["annotations"][0]["text"],
        "Updated feedback"
    );
    assert_eq!(
        db.query_row::<i64, _, _>("SELECT count(*) FROM annotation_events", [], |row| row
            .get(0))
            .unwrap(),
        2
    );
}
// @wu-test type=integration | scope=Versions published head | protects=重开项目时已清除的正式指针指向旧发布
#[test]
fn cleared_publication_head_stays_cleared_after_reopening_with_an_older_release() {
    let (root, store) = setup();
    store.create("board", "First release", None).unwrap();
    // This is the original release table format, before version_heads existed.
    let db = store.connect().unwrap();
    db.execute_batch("CREATE TABLE releases(id INTEGER PRIMARY KEY AUTOINCREMENT,board_id TEXT NOT NULL,revision INTEGER NOT NULL,created_at TEXT NOT NULL,document TEXT NOT NULL); INSERT INTO releases(board_id,revision,created_at,document) SELECT id,revision,'2026-11-26',document FROM boards;").unwrap();
    drop(db);
    let versions = Versions::new(&store).unwrap();
    assert_eq!(versions.status("board").unwrap()["publishedRevision"], 1);
    store
        .mutate(
            "board",
            1,
            Some(&[json!({"op":"set_title","value":"Second release"})]),
            None,
            false,
            None,
        )
        .unwrap();
    store.checkpoint("board", 2, "Second", false, None).unwrap();
    versions.publish("board", 2, 2).unwrap();
    let plan = versions.delete_preview("board", 2, 2).unwrap();
    versions
        .delete_checkpoint("board", 2, 2, plan["token"].as_str())
        .unwrap();
    drop(versions);
    drop(store);
    let reopened = Store::new(
        &root.path().join("new-cache"),
        Some(&root.path().join("project")),
    )
    .unwrap();
    let versions = Versions::new(&reopened).unwrap();
    let status = versions.status("board").unwrap();
    assert!(status["publishedRevision"].is_null());
    assert_eq!(status["draftRevision"], 3);
    assert_eq!(status["savedRevision"], 1);
    assert_eq!(
        versions.read("board", 1).unwrap()["manifest"]["title"],
        "First release"
    );
    assert_eq!(
        reopened.get("board", false).unwrap()["manifest"]["title"],
        "Second release"
    );
    assert_eq!(versions.read("board", 2).unwrap_err().code, "NOT_FOUND");
}
// @wu-test type=integration | scope=Versions reader concurrency | protects=无关写入阻塞可立即读取的已保存版本
#[test]
fn repeated_version_reads_do_not_wait_for_an_unrelated_writer() {
    let (_root, store) = setup();
    store.create("board", "Published", None).unwrap();
    Versions::new(&store)
        .unwrap()
        .publish("board", 1, 1)
        .unwrap();
    let store = Arc::new(store);
    let writer = store.connect().unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    let (sender, receiver) = mpsc::channel();
    let reader_store = Arc::clone(&store);
    let reader = std::thread::spawn(move || {
        let versions = Versions::new(&reader_store).unwrap();
        sender
            .send((versions.status("board"), versions.read("board", 1)))
            .unwrap();
    });
    let result = receiver.recv_timeout(Duration::from_secs(2));
    writer.execute_batch("ROLLBACK").unwrap();
    reader.join().unwrap();
    let (status, document) = result.expect("saved-version reads must not take a SQLite write lock");
    assert_eq!(status.unwrap()["publishedRevision"], 1);
    assert_eq!(document.unwrap()["manifest"]["title"], "Published");
}
// @wu-test type=integration | scope=Store project migration | protects=迁移 SQLite 或 DuckDB 项目时丢失数据版本、历史和批注
#[test]
fn project_migration_preserves_immutable_data() {
    check_project_migration(true);
    check_project_migration(false);
}

fn check_project_migration(legacy_sqlite: bool) {
    let root = tempfile::tempdir().unwrap();
    let mut source = Store::new(&root.path().join("legacy"), None).unwrap();
    if legacy_sqlite {
        source.data = LocalData::new(Some(&source.root)).unwrap();
    }
    let mut doc = model::new_document("board", "历史文档").unwrap();
    doc["manifest"]["sources"] = json!({"source":{"kind":"declared"}});
    doc["manifest"]["datasets"] = json!({"data":{"sourceId":"source","fields":{"z":{"type":"number"},"a":{"type":"string"}}}});
    doc["manifest"]["annotations"] = json!([annotation("note", "Original")]);
    let context = json!({"designRevision":7,"dataVersions":{"historical":{"version":"a".repeat(64)}},"filters":[{"field":"a","op":"in","values":["北京"]}]});
    doc["manifest"]["annotations"][0]["context"] = context.clone();
    doc["snapshot"]["datasets"] = json!({"data":[{"z":1.0,"a":"北京"},{"a":null},{"z":-0.0}]});
    source.create("board", "历史文档", Some(&doc)).unwrap();
    let original = source.get("board", false).unwrap();
    let reference = original["snapshot"]["datasetRefs"]["data"].clone();
    let original_rows = source.data.all_rows(&reference).unwrap();
    let target = root.path().join("project");
    let cache = root.path().join("cache");
    let boards = vec!["board".to_owned()];
    let preview = store::migrate_project(&source.root, &target, &cache, &boards, false).unwrap();
    assert_eq!(preview["applied"], false);
    assert!(!target.exists());
    store::migrate_project(&source.root, &target, &cache, &boards, true).unwrap();
    let migrated = Store::new(&cache, Some(&target)).unwrap();
    let current = migrated.get("board", false).unwrap();
    let current_ref = &current["snapshot"]["datasetRefs"]["data"];
    let mut expected_ref = reference;
    expected_ref["table"] = current_ref["table"].clone();
    let mut expected_snapshot = original["snapshot"].clone();
    expected_snapshot["datasetRefs"]["data"] = expected_ref;
    assert_eq!(current["snapshot"], expected_snapshot);
    assert_eq!(current["manifest"]["annotations"][0]["id"], "note");
    assert_eq!(current["manifest"]["annotations"][0]["context"], context);
    assert_eq!(migrated.data.all_rows(current_ref).unwrap(), original_rows);
    let checkpoint = Versions::new(&migrated).unwrap().read("board", 1).unwrap();
    assert_eq!(checkpoint["snapshot"]["datasetRefs"]["data"], *current_ref);
    assert_eq!(
        migrated
            .history("board", 0, 50)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(target.join("dashboards/board/checkpoints/1.json").is_file());
}
