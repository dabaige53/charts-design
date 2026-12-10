use charts_design_core::runtime::{
    contract, dataset_authoring, discovery, model, service::Service, transport::Transport,
    validation,
};
use serde_json::{json, Value};
use tempfile::TempDir;

fn service(temp: &TempDir) -> Service {
    Service::new(
        &temp.path().join("runtime"),
        Some(&temp.path().join("project")),
    )
    .unwrap()
}

// @wu-test type=integration | scope=dashboard_filter_options and inspect-filters | protects=候选分页出现不匹配值，或联动排查只读声明而漏报图表与明细的实际变化
#[test]
fn scopes_filter_candidates_and_inspects_their_consumers() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let filters = json!([
        {"id":"period","field":"period","op":"in","values":["Dec"],"componentIds":["detail","trend"]},
        {"id":"region","field":"region","op":"in","values":["West"],"componentIds":["detail","trend"],"optionOrder":["South"]},
        {"id":"allRegions","field":"region","op":"in","values":[],"componentIds":["detail"],"optionScope":"all"},
        {"id":"elsewhere","field":"region","op":"in","values":["West"],"componentIds":["other"]}
    ]);
    service.call("dashboard_submit", &json!({
        "dashboardId":"sales","createTitle":"Sales","operations":[
            {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Sales"}},
            {"op":"put_dataset","id":"orders","meta":{"sourceId":"fixture","fields":{"period":{"type":"string"},"region":{"type":"string"}}},
             "rows":[{"period":"Nov","region":"West"},{"period":"Dec","region":"East"},{"period":"Dec","region":"South"}]},
            {"op":"put_component","id":"detail","value":{"kind":"table","title":"Details","datasetId":"orders"}},
            {"op":"put_component","id":"other","value":{"kind":"table","title":"Other","datasetId":"orders"}},
            {"op":"put_metric","id":"orders","value":{"datasetId":"orders","aggregation":"count","label":"Orders","unit":"","definition":"Order count"}},
            {"op":"put_component","id":"trend","value":{"kind":"legacy","family":"chart","title":"Orders by region","datasetId":"orders",
                "config":{"code":"c01","data":{"categories":["East","South"],"values":[1,1]},
                    "presentation":{"axisLabels":{"x":"Region","y":"Orders"},"seriesLabels":["Orders"],
                        "tooltipValueLabels":["Orders"],"units":["orders"],"tableHeaders":["Region","Orders"]}},
                "binding":{"datasetId":"orders","categoryField":"region","categoryTarget":"categories","measures":{"values":"orders"}}}},
            {"op":"set_filters","value":filters}
        ]
    })).unwrap();
    let page = |args: Value| service.call("dashboard_filter_options", &args).unwrap();
    assert_eq!(
        page(json!({"dashboardId":"sales","filterId":"region","limit":1}))["values"],
        json!(["South"])
    );
    let second = page(json!({"dashboardId":"sales","filterId":"region","offset":1,"limit":1}));
    assert_eq!(second["values"], json!(["East"]));
    assert_eq!(second["totalValues"], 2);
    assert_eq!(
        page(json!({"dashboardId":"sales","filterId":"region","search":"west"}))["values"],
        json!([])
    );
    assert_eq!(
        page(json!({"dashboardId":"sales","filterId":"region","allowedValues":["East","West"]}))
            ["values"],
        json!(["East"])
    );
    assert_eq!(
        page(json!({"dashboardId":"sales","filterId":"allRegions"}))["values"],
        json!(["East", "South", "West"])
    );
    let mut current = filters.clone();
    current[0]["values"] = json!(["Nov"]);
    assert_eq!(
        page(json!({"dashboardId":"sales","filterId":"region","filters":current}))["values"],
        json!(["West"])
    );

    let inspect = |flags: &[&str]| -> Value {
        let result = std::process::Command::new(env!("CARGO_BIN_EXE_charts-design-core"))
            .arg("--project-root")
            .arg(temp.path().join("project"))
            .arg("--runtime-root")
            .arg(temp.path().join("runtime"))
            .args(["inspect-filters", "sales"])
            .args(flags)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice(&result.stdout).unwrap()
    };
    let receipt = inspect(&["--component", "detail"]);
    assert_eq!(receipt["filters"].as_array().unwrap().len(), 3);
    let components = &receipt["filters"][1]["components"];
    assert_eq!(components[0]["id"], "detail");
    assert_eq!(components[1]["id"], "trend");
    assert_eq!(components[1]["filterField"]["type"], "string");
    assert_eq!(components[1]["categoryField"], "region");
    assert_eq!(receipt["filters"][1]["optionScope"], "matching");
    drop(service);

    let result = inspect(&["--filter", "region", "--check", "--values", r#"["East"]"#]);
    let checked = &result["check"]["components"];
    assert_eq!(checked[0]["status"], "changed");
    assert_eq!(checked[0]["before"]["rowCount"], 2);
    assert_eq!(checked[0]["after"]["rowCount"], 1);
    assert_eq!(checked[1]["status"], "changed");
    assert_eq!(checked[1]["before"]["pointCount"], 2);
    assert_eq!(checked[1]["after"]["pointCount"], 1);

    let no_rows = inspect(&["--filter", "region", "--component", "trend", "--check"]);
    assert_eq!(no_rows["check"]["values"], json!(["West"]));
    assert_eq!(
        no_rows["check"]["components"][0]["status"],
        "noMatchingRows"
    );
    let unchanged = inspect(&[
        "--filter",
        "region",
        "--component",
        "trend",
        "--check",
        "--values",
        r#"["East","South"]"#,
    ]);
    assert_eq!(unchanged["check"]["components"][0]["status"], "unchanged");
    let unbound = inspect(&["--filter", "region", "--component", "other", "--check"]);
    assert_eq!(unbound["check"]["status"], "notBound");
}

// @wu-test type=integration | scope=dashboard_submit 和 dashboard_filter_options | protects=候选配置绕过保存校验、跨分页顺序错误或隐藏选项改变数据范围
#[test]
fn saves_filter_presentation_and_validates_date_expressions() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let filter = json!({
        "id":"day","label":"日期","field":"day","op":"in","values":[],
        "componentIds":["detail"],"hiddenOptions":["2026-12-02"],
        "optionOrder":["2026-12-04","2026-12-01"],"defaultExpression":"addDays(today(), -1)"
    });
    let saved = service.call("dashboard_submit", &json!({
        "dashboardId":"board", "createTitle":"销售", "operations":[
            {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"销售"}},
            {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{"day":{"type":"date"}}},
             "rows":[{"day":"2026-12-01"},{"day":"2026-12-02"},{"day":"2026-12-03"},{"day":"2026-12-04"}]},
            {"op":"put_component","id":"detail","value":{"kind":"table","title":"销售","datasetId":"sales"}},
            {"op":"set_meta","value":{"timeZone":"Asia/Shanghai"}},
            {"op":"set_filters","value":[filter,
                {"id":"rawDay","label":"全部日期","field":"day","op":"in","values":[],"componentIds":["detail"]},
                {"id":"week","label":"业务周","field":"day","op":"range","values":[],"componentIds":["detail"],
                 "defaultExpression":"dateRange(startOf(add(today(), -1, \"week\"), \"week\"), endOf(add(today(), -1, \"week\"), \"week\"))"}
            ]}
        ]
    })).unwrap();
    assert_eq!(saved["ok"], true);
    let doc = service.store.get("board", false).unwrap();
    assert_eq!(doc["manifest"]["filters"][0], filter);
    assert_eq!(doc["manifest"]["meta"]["timeZone"], "Asia/Shanghai");
    let page = |id: &str, search: &str, offset: u64, limit: u64| {
        service.call("dashboard_filter_options", &json!({
            "dashboardId":"board","filterId":id,"search":search,"offset":offset,"limit":limit
        })).unwrap()
    };
    let first = page("day", "2026-12", 0, 2);
    assert_eq!(first["values"], json!(["2026-12-04", "2026-12-01"]));
    assert_eq!(first["hasMore"], true);
    assert_eq!(first["totalValues"], 3);
    let second = page("day", "2026-12", 2, 2);
    assert_eq!(second["values"], json!(["2026-12-03"]));
    assert_eq!(second["hasMore"], false);
    assert_eq!(page("day", "2026-12", 9, 2)["totalValues"], 3);
    assert_eq!(
        page("rawDay", "2026-12", 0, 2)["values"],
        json!(["2026-12-01", "2026-12-02"])
    );
    let view = service
        .call(
            "dashboard_view",
            &json!({
                "dashboardId":"board","responseMode":"patch","componentIds":["detail"]
            }),
        )
        .unwrap();
    assert_eq!(view["computed"]["tables"]["detail"]["totalRows"], 4);
    let preview = service
        .call(
            "workspace_preview",
            &json!({
                "dashboardId":"board", "expectedRevision":doc["revision"]
            }),
        )
        .unwrap();
    assert_eq!(preview["document"]["manifest"]["filters"][0], filter);
    assert_eq!(
        preview["document"]["manifest"]["meta"]["timeZone"],
        "Asia/Shanghai"
    );

    for expression in [
        "tomorrow()",
        "addDays(today(), 1.5)",
        "dateRange(today(), today())",
        "today() + 1",
        "add(today(), -1, \"businessDay\")",
        "endOf(today(), \"day\")",
    ] {
        let mut invalid = filter.clone();
        invalid["defaultExpression"] = json!(expression);
        let args = json!({
            "dashboardId":"board","expectedRevision":doc["revision"],
            "operations":[{"op":"set_filters","value":[invalid]}]
        });
        let error = service.call("dashboard_patch", &args).unwrap_err();
        assert!(error.message.contains("defaultExpression"));
    }
    assert_eq!(
        service.store.get("board", false).unwrap()["revision"],
        doc["revision"]
    );
}

// @wu-test type=boundary | scope=doctor 筛选器标题 | protects=含数字的标题通过检查或数字选项被误报
#[test]
fn doctor_rejects_digits_only_in_filter_titles() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let saved = service
        .call("dashboard_submit", &json!({
            "dashboardId":"board", "createTitle":"销售", "operations":[
                {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"销售"}},
                {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{
                    "year2":{"type":"string"}
                }},"rows":[{"year2":"2026"}]},
                {"op":"put_component","id":"detail","value":{"kind":"table","title":"销售","datasetId":"sales"}},
                {"op":"set_filters","value":[{"id":"year1","label":"付款年份","field":"year2","op":"in","values":["2026"],"componentIds":["detail"]}]}
            ]
        }))
        .unwrap();
    assert_eq!(saved["ok"], true);
    let mut doc = service.store.get("board", false).unwrap();
    for (mode, label, status) in [
        ("quick", "付款年份", "passed"),
        ("quick", "付款2026年", "failed"),
        ("full", "渠道２", "failed"),
    ] {
        doc["manifest"]["filters"][0]["label"] = json!(label);
        let report = service.doctor(&doc, mode, false).unwrap();
        let check = report["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|check| check["check"] == "filter_titles")
            .unwrap();
        assert_eq!(check["status"], status);
        assert_eq!(report["passed"], status == "passed");
        if status == "failed" {
            assert_eq!(check["code"], "FILTER_TITLE_CONTAINS_NUMBER");
            assert!(check["message"].as_str().unwrap().contains(label));
        }
    }
}

// @wu-test type=integration | scope=dashboard_doctor layout warnings | protects=KPI mixing and undersized cards are missed, lack repair evidence, or prevent saving and publication preview
#[test]
fn doctor_warns_about_layout_without_blocking_delivery() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let declarations = discovery::declarations(&json!({"code":"c01"})).unwrap();
    let chart_config = &declarations["legacy"]["chartCodes"]["c01"]["example"]["operations"]
        .as_array()
        .unwrap()
        .iter()
        .find(|op| op["op"] == "put_component")
        .unwrap()["value"]["config"];
    let saved = service
        .call(
            "dashboard_submit",
            &json!({"dashboardId":"board", "createTitle":"Revenue", "operations":[
                {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Revenue"}},
                {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{"amount":{"type":"number"}}},"rows":[{"amount":10}]},
                {"op":"put_metric","id":"revenue","value":{"datasetId":"sales","field":"amount","aggregation":"sum","label":"Revenue","unit":"USD","definition":"Total revenue"}},
                {"op":"put_component","id":"total","value":{"kind":"kpi","title":"Revenue","datasetId":"sales","measures":["revenue"]}},
                {"op":"put_component","id":"comparison","value":{"kind":"legacy","family":"kpi","title":"Comparison","config":{"type":"mc06","label":"Comparison","leftVal":12,"rightVal":10}}},
                {"op":"put_component","id":"detail","value":{"kind":"table","title":"Detail","datasetId":"sales"}},
                {"op":"put_component","id":"trend","value":{"kind":"legacy","family":"chart","title":"Trend","config":chart_config}},
                {"op":"set_layout","breakpoint":"desktop","value":[
                    {"id":"total","x":0,"y":0,"w":4,"h":4},
                    {"id":"comparison","x":4,"y":0,"w":4,"h":2},
                    {"id":"detail","x":8,"y":2,"w":4,"h":6},
                    {"id":"trend","x":0,"y":8,"w":12,"h":6}
                ]},
                {"op":"set_layout","breakpoint":"tablet","value":[
                    {"id":"total","x":0,"y":0,"w":4,"h":4},
                    {"id":"detail","x":0,"y":4,"w":8,"h":4},
                    {"id":"comparison","x":0,"y":8,"w":4,"h":4},
                    {"id":"trend","x":4,"y":10,"w":4,"h":8}
                ]},
                {"op":"set_layout","breakpoint":"mobile","value":[
                    {"id":"total","x":0,"y":0,"w":2,"h":4},
                    {"id":"trend","x":2,"y":2,"w":2,"h":8},
                    {"id":"comparison","x":0,"y":10,"w":2,"h":4},
                    {"id":"detail","x":0,"y":14,"w":4,"h":8}
                ]}
            ]}),
        )
        .unwrap();
    assert_eq!(saved["ok"], true);
    let quick = service
        .call(
            "dashboard_doctor",
            &json!({"dashboardId":"board","mode":"quick"}),
        )
        .unwrap();
    let full = service
        .call(
            "dashboard_doctor",
            &json!({"dashboardId":"board","mode":"full"}),
        )
        .unwrap();
    for report in [&saved["doctor"], &quick, &full] {
        assert_eq!(report["passed"], true);
        let warnings = report["warnings"].as_array().unwrap();
        assert_eq!(warnings.len(), 6, "{warnings:?}");
        for (breakpoint, kpi_id, other_id, kpi_range, other_range) in [
            ("desktop", "total", "detail", [0, 4], [2, 8]),
            ("tablet", "comparison", "trend", [8, 12], [10, 18]),
            ("mobile", "total", "trend", [0, 4], [2, 10]),
        ] {
            let warning = warnings
                .iter()
                .find(|w| w["code"] == "KPI_MIXED_ROW" && w["breakpoint"] == breakpoint)
                .unwrap();
            assert_eq!(warning["componentId"], kpi_id);
            assert_eq!(warning["relatedComponentId"], other_id);
            assert_eq!(
                warning["actual"],
                json!({"kpiYRange":kpi_range,"otherYRange":other_range,"overlapRows":2})
            );
            assert_eq!(warning["expected"]["overlapRows"], 0);
            assert!(warning["rule"].as_str().unwrap().contains("[y, y + h)"));
        }
        for (code, id, breakpoint, actual, expected) in [
            (
                "KPI_CARD_SIZE",
                "comparison",
                "desktop",
                json!({"widthColumns":4,"heightRows":2}),
                json!({"minHeightRows":4}),
            ),
            (
                "KPI_CARD_SIZE",
                "comparison",
                "mobile",
                json!({"widthColumns":2,"heightRows":4}),
                json!({"minHeightRows":4,"minWidthColumns":4}),
            ),
            (
                "CHART_CARD_HEIGHT",
                "trend",
                "desktop",
                json!({"widthColumns":12,"heightRows":6}),
                json!({"minHeightRows":8}),
            ),
        ] {
            let warning = warnings
                .iter()
                .find(|w| {
                    w["code"] == code && w["componentId"] == id && w["breakpoint"] == breakpoint
                })
                .unwrap();
            assert_eq!(warning["actual"], actual);
            assert_eq!(warning["expected"], expected);
            assert!(!warning["rule"].as_str().unwrap().is_empty());
        }
    }
    let preview = service
        .call(
            "workspace_preview",
            &json!({"dashboardId":"board","expectedRevision":saved["revision"]}),
        )
        .unwrap();
    assert!(preview["previewToken"].is_string());

    let arranged = service
        .call(
            "dashboard_submit",
            &json!({
                "dashboardId":"board","expectedRevision":saved["revision"],
                "operations":[{"op":"apply_layout_template","template":"sidebar"}]
            }),
        )
        .unwrap();
    assert_eq!(arranged["ok"], true);
    assert_eq!(arranged["doctor"]["warnings"], json!([]));
}

// @wu-test type=integration | scope=dashboard_doctor table capacity and grid gaps | protects=confirmed table and empty-row layout risks are missed, hidden columns or clear rows are misreported, or warnings block publication preview
#[test]
fn doctor_warns_about_table_capacity_and_full_width_gaps() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let mut fields = json!({"region":{"type":"string"}});
    for i in 1..16 {
        fields[format!("field{i}")] = json!({"type":"number"});
    }
    let rows: Vec<_> = (0..12)
        .map(|i| {
            json!({
                "region": if i < 2 { "east" } else { "west" }, "field1": i
            })
        })
        .collect();
    let saved = service.call("dashboard_submit", &json!({
        "dashboardId":"board", "createTitle":"Tables", "operations":[
            {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Sales"}},
            {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":fields},"rows":rows},
            {"op":"put_component","id":"detail","value":{"kind":"table","title":"Sales","datasetId":"sales"}},
            {"op":"put_component","id":"filtered","value":{"kind":"table","title":"East only","datasetId":"sales","presentation":{"tableState":{"visible":["region"]}}}},
            {"op":"set_filters","value":[{"id":"region","label":"Region","field":"region","op":"in","values":["east"],"componentIds":["filtered"]}]},
            {"op":"set_layout","breakpoint":"desktop","value":[
                {"id":"detail","x":0,"y":9,"w":6,"h":8},
                {"id":"filtered","x":0,"y":17,"w":6,"h":5}
            ]},
            {"op":"set_layout","breakpoint":"tablet","value":[
                {"id":"detail","x":0,"y":0,"w":4,"h":5},
                {"id":"filtered","x":4,"y":1,"w":4,"h":5}
            ]},
            {"op":"set_layout","breakpoint":"mobile","value":[
                {"id":"detail","x":0,"y":0,"w":4,"h":3},
                {"id":"filtered","x":0,"y":7,"w":4,"h":5}
            ]}
        ]
    })).unwrap();
    assert_eq!(saved["ok"], true);
    let expected = [
        (
            "TABLE_ROW_CAPACITY",
            "detail",
            "desktop",
            "maxCompleteRows",
            json!(6),
            "minCompleteRows",
            json!(10),
        ),
        (
            "TABLE_ROW_CAPACITY",
            "detail",
            "mobile",
            "maxCompleteRows",
            json!(0),
            "minCompleteRows",
            json!(1),
        ),
        (
            "TABLE_COLUMN_CAPACITY",
            "detail",
            "tablet",
            "visibleColumns",
            json!(16),
            "maxPossibleColumnsWithoutHorizontalScroll",
            json!(10),
        ),
        (
            "LAYOUT_EMPTY_GRID_ROWS",
            "detail",
            "desktop",
            "emptyYRange",
            json!([0, 9]),
            "emptyRows",
            json!(0),
        ),
        (
            "LAYOUT_EMPTY_GRID_ROWS",
            "filtered",
            "mobile",
            "emptyYRange",
            json!([3, 7]),
            "emptyRows",
            json!(0),
        ),
    ];
    assert_eq!(saved["doctor"]["passed"], true);
    let warnings = saved["doctor"]["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), expected.len(), "{warnings:?}");
    for (code, id, breakpoint, actual_key, actual, expected_key, expected) in expected {
        let warning = warnings
            .iter()
            .find(|warning| {
                warning["code"] == code
                    && warning["componentId"] == id
                    && warning["breakpoint"] == breakpoint
            })
            .unwrap();
        assert_eq!(warning["actual"][actual_key], actual);
        assert_eq!(warning["expected"][expected_key], expected);
        assert!(!warning["rule"].as_str().unwrap().is_empty());
    }

    let doc = service.store.get("board", false).unwrap();
    let cached = service.doctor(&doc, "full", true).unwrap();
    assert_eq!(cached["warnings"], saved["doctor"]["warnings"]);
    let quick = service
        .call(
            "dashboard_doctor",
            &json!({"dashboardId":"board","mode":"quick"}),
        )
        .unwrap();
    assert_eq!(quick["passed"], true);
    assert_eq!(quick["warnings"], saved["doctor"]["warnings"]);
    let preview = service
        .call(
            "workspace_preview",
            &json!({"dashboardId":"board","expectedRevision":saved["revision"]}),
        )
        .unwrap();
    assert!(preview["previewToken"].is_string());
}

// @wu-test type=boundary | scope=CSV initialization | protects=missing values, identifiers and invalid structure are silently reinterpreted
#[test]
fn csv_initialization_preserves_types_and_rejects_lossy_input() {
    let (rows, fields) = dataset_authoring::parse_input(
        &json!({"csvText":"\u{feff}region,amount,postcode\r\nEast,12,00123\r\nSouth,,00234\r\n"}),
    )
    .unwrap();
    assert_eq!(
        rows,
        vec![
            json!({"region":"East","amount":12,"postcode":"00123"}),
            json!({"region":"South","amount":null,"postcode":"00234"})
        ]
    );
    assert_eq!(fields["postcode"]["type"], "string");
    assert_eq!(fields["amount"]["type"], "number");
    for invalid in [
        "amount,amount\n1,2\n",
        "region,amount\nEast\n",
        "region,amount\nEast,1,extra\n",
        "region,amount\n\"East,1\n",
        "region, \nEast,1\n",
    ] {
        assert_eq!(
            dataset_authoring::parse_input(&json!({"csvText":invalid}))
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT",
            "{invalid}"
        );
    }
    let fields =
        json!({"id":{"type":"string"},"amount":{"type":"number"},"active":{"type":"boolean"}});
    let (rows, _) = dataset_authoring::parse_input(
        &json!({"csvText":"id,amount,active\n001,1.5e2,TRUE\n002,,0\n", "fields":fields}),
    )
    .unwrap();
    assert_eq!(
        rows,
        vec![
            json!({"id":"001","amount":150.0,"active":true}),
            json!({"id":"002","amount":null,"active":false})
        ]
    );
    assert!(dataset_authoring::parse_input(
        &json!({"rows":[{"amount":"12"}],"fields":{"amount":{"type":"number"}}})
    )
    .is_err());
    assert!(dataset_authoring::parse_input(&json!({"rows":[]})).is_err());
    assert!(
        dataset_authoring::parse_input(&json!({"rows":[],"fields":fields}))
            .unwrap()
            .0
            .is_empty()
    );
}

// @wu-test type=integration | scope=data to chart authoring | protects=agents must reconstruct metric IDs or create components before inspecting data
#[test]
fn data_receipt_continues_to_preview_and_saved_computed_view() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    service
        .call(
            "dashboard_create",
            &json!({"dashboardId":"fresh","title":"Revenue"}),
        )
        .unwrap();
    let request = json!({"dashboardId":"fresh","datasetId":"sales","expectedRevision":1,"csvText":"region,amount\nEast,10\nWest,20\n"});
    let imported = service.call("dataset_import", &request).unwrap();
    let receipt = contract::write_receipt("dataset_import", &request, &imported).unwrap();
    assert!(receipt.get("document").is_none());
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["dataset"]["rowCount"], 2);
    let preview_call = &receipt["nextCalls"][0];
    assert_eq!(preview_call["tool"], "dataset_preview");
    let preview = service
        .call("dataset_preview", &preview_call["arguments"])
        .unwrap();
    assert_eq!(preview["totalRows"], 2);
    assert_eq!(preview["scope"], "unfiltered-dataset");
    assert_eq!(preview["filtersApplied"], false);
    assert_eq!(preview["rows"][1]["amount"], 20);
    assert_eq!(
        service.store.get("fresh", false).unwrap()["manifest"]["components"],
        json!({})
    );
    let metrics = receipt["dataset"]["metrics"].as_object().unwrap();
    let metric = metrics
        .iter()
        .find(|(_, value)| value["field"] == "amount")
        .unwrap();
    assert_eq!(metric.1["status"], "unverified");
    let submitted = service.call("dashboard_submit", &json!({"dashboardId":"fresh","expectedRevision":2,"operations":[{"op":"put_component","id":"total","value":{"kind":"kpi","title":"Revenue","datasetId":"sales","measures":[metric.0]}}]})).unwrap();
    assert_eq!(submitted["ok"], true);
    assert_eq!(submitted["doctor"]["passed"], true);
    let view = service.call("dashboard_view", &json!({"dashboardId":"fresh","expectedRevision":submitted["revision"],"componentIds":["total"],"responseMode":"patch","includeEvidence":true})).unwrap();
    assert_eq!(view["computed"]["components"]["total"]["value"], "30");
    assert_eq!(
        view["evidence"]["total"]["metrics"][metric.0]["field"],
        "amount"
    );
    let raw = service.call("component_data", &json!({"dashboardId":"fresh","componentId":"total","expectedRevision":submitted["revision"]})).unwrap();
    assert_eq!(
        raw["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["amount"].as_f64().unwrap())
            .sum::<f64>(),
        30.0
    );
    assert!(service
        .call(
            "dataset_preview",
            &json!({"dashboardId":"fresh","datasetId":"sales","expectedRevision":999})
        )
        .is_err());
}

// @wu-test type=integration | scope=SQLite 明细 CSV 导出 | protects=筛选结果导出错误、文件权限过宽或失败后留下半成品
#[test]
fn csv_export_is_private_and_failed_exports_leave_no_file() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let saved = service
        .call("dashboard_submit", &json!({
            "dashboardId":"sales", "createTitle":"Sales", "operations":[
                {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Sales"}},
                {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{
                    "region":{"type":"string"},"amount":{"type":"number"}
                }},"rows":[{"region":"East","amount":10},{"region":"West","amount":20},{"region":"East","amount":30}]},
                {"op":"put_component","id":"detail","value":{"kind":"table","title":"Sales","datasetId":"sales"}},
                {"op":"set_filters","value":[{"id":"region","field":"region","op":"in","values":["East"],"componentIds":["detail"]}]}
            ]
        }))
        .unwrap();
    assert_eq!(saved["ok"], true);
    let args = json!({"dashboardId":"sales","componentId":"detail","expectedRevision":saved["revision"],
        "sort":[{"field":"amount","direction":"desc"}],"columns":["region","amount"]});
    let result = service.call("dataset_export", &args).unwrap();
    let export = &result["export"];
    assert_eq!(export["rowCount"], 2);
    let path = std::path::Path::new(export["path"].as_str().unwrap());
    assert_eq!(
        std::fs::read(path).unwrap(),
        "\u{feff}region,amount\r\nEast,30\r\nEast,10\r\n".as_bytes()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
    let mut offset = 0;
    let mut reconstructed = Vec::new();
    loop {
        let chunk = service
            .call(
                "dashboard_export_read",
                &json!({"dashboardId":"sales",
            "exportId":export["id"],"format":"csv","offset":offset,"limit":9}),
            )
            .unwrap();
        reconstructed.extend(STANDARD.decode(chunk["content"].as_str().unwrap()).unwrap());
        if chunk["hasMore"] == false {
            break;
        }
        offset = chunk["nextOffset"].as_u64().unwrap();
    }
    assert_eq!(reconstructed, std::fs::read(path).unwrap());

    let mut invalid = args;
    invalid["columns"] = json!(["does-not-exist"]);
    assert!(service.call("dataset_export", &invalid).is_err());
    let exports = std::fs::read_dir(path.parent().unwrap().parent().unwrap()).unwrap();
    assert_eq!(exports.count(), 1);
}

// @wu-test type=integration | scope=initial submission | protects=failed initialization leaves an empty dashboard that blocks a corrected request
#[test]
fn invalid_initial_submission_is_correctable_without_cleanup() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let bad = json!({"dashboardId":"new-board","createTitle":"Revenue","operations":[{"op":"put_component","id":"missing-source","value":{"kind":"kpi","title":"Invalid","datasetId":"absent","measures":["missing"]}}]});
    assert!(service.call("dashboard_submit", &bad).is_err());
    assert_eq!(
        service.store.get("new-board", false).unwrap_err().code,
        "NOT_FOUND"
    );
    let good = json!({"dashboardId":"new-board","createTitle":"Revenue","operations":[{"op":"set_title","value":"Ready"}]});
    let saved = service.call("dashboard_submit", &good).unwrap();
    assert_eq!(saved["ok"], true);
    assert_eq!(saved["doctor"]["passed"], true);
    assert_eq!(
        service.store.readable("new-board").unwrap()["manifest"]["title"],
        "Ready"
    );
    assert!(service.call("dashboard_submit", &good).is_err());
}

// @wu-test type=integration | scope=dashboard_submit project files | protects=file imports change dataset identity or read files outside the selected project
#[test]
fn dashboard_submit_reuses_the_inline_data_contract_for_project_files() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let project = service.project_root.as_ref().unwrap();
    let data = "{\"amount\":2}\n{\"amount\":null}\n{}\n";
    std::fs::write(project.join("sales.jsonl"), data).unwrap();
    std::fs::write(temp.path().join("outside.jsonl"), data).unwrap();
    std::fs::write(project.join("invalid.jsonl"), "[1, 2]\n").unwrap();
    let inline = json!({"dashboardId":"inline","createTitle":"Sales","operations":[
        {"op":"put_source","id":"input","value":{"kind":"file","name":"Sales"}},
        {"op":"put_dataset","id":"sales","meta":{"sourceId":"input","fields":{"amount":{"type":"number"}}},"rows":[{"amount":2},{"amount":null},{}]}
    ]});
    let mut file = inline.clone();
    file["dashboardId"] = json!("file");
    let dataset = &mut file["operations"][1];
    dataset["op"] = json!("put_dataset_file");
    dataset.as_object_mut().unwrap().remove("rows");
    dataset["file"] = json!("../outside.jsonl");
    assert_eq!(
        service.call("dashboard_submit", &file).unwrap_err().code,
        "INVALID_ARGUMENT"
    );
    file["operations"][1]["file"] = json!("invalid.jsonl");
    assert!(service.call("dashboard_submit", &file).is_err());
    assert_eq!(
        service.store.get("file", false).unwrap_err().code,
        "NOT_FOUND"
    );
    file["operations"][1]["file"] = json!("sales.jsonl");
    contract::validate_args("dashboard_submit", &file).unwrap();
    assert_eq!(service.call("dashboard_submit", &file).unwrap()["ok"], true);
    assert_eq!(
        service.call("dashboard_submit", &inline).unwrap()["ok"],
        true
    );
    let inline = service.store.readable("inline").unwrap();
    let file = service.store.readable("file").unwrap();
    assert_eq!(
        file["snapshot"]["datasetRefs"],
        inline["snapshot"]["datasetRefs"]
    );
    assert_eq!(file["snapshot"]["datasetRefs"]["sales"]["rowCount"], 3);
    assert_eq!(
        file["snapshot"]["datasetRefs"]["sales"]["hasMissingFields"],
        true
    );
}

// @wu-test type=behavior | scope=declaration discovery | protects=published preset examples fail native validation or lose report source
#[test]
fn declarations_and_examples_remain_executable() {
    let definitions = contract::tool_definitions(false, false);
    for name in [
        "dashboard_submit",
        "dataset_import",
        "dataset_preview",
        "workspace_catalog",
        "workspace_publish",
    ] {
        assert!(definitions.iter().any(|tool| tool["name"] == name));
    }
    let selected = discovery::declarations(&json!({"codes":["c01","t01","mc03"]})).unwrap();
    assert_eq!(selected["selections"].as_array().unwrap().len(), 3);
    assert!(discovery::declarations(&json!({"codes":["c01","c01"]})).is_err());
    let full = discovery::full_declarations();
    let mut count = 0;
    for kind in ["chartCodes", "kpiTypes"] {
        for (code, item) in full["legacy"][kind].as_object().unwrap() {
            let doc = model::new_document("declaration-example", code).unwrap();
            let operations = item["example"]["operations"].as_array().unwrap();
            model::apply_operations(&doc, operations).unwrap_or_else(|e| panic!("{code}: {e}"));
            count += 1;
        }
    }
    assert_eq!(count, 56);
    let table = &full["legacy"]["families"]["table"]["example"]["operations"];
    let doc = model::new_document("declaration-example", "Table").unwrap();
    model::apply_operations(&doc, table.as_array().unwrap()).unwrap();
    for (id, _) in discovery::data()["examples"].as_object().unwrap() {
        let example = discovery::examples(Some(id)).unwrap();
        let doc = model::new_document("page-example", id).unwrap();
        let built =
            model::apply_operations(&doc, example["operations"].as_array().unwrap()).unwrap();
        if id == "academic-report" {
            use sha2::{Digest, Sha256};
            let markdown = built["manifest"]["report"]["markdown"].as_str().unwrap();
            assert_eq!(example["markdown"], markdown);
            assert_eq!(
                format!("{:x}", Sha256::digest(markdown)),
                "91f48844d40da608fc4f73e24523af862c3b1debac0e06ac2c3082737175ee8c"
            );
        }
    }
    contract::validate_args(
        "dataset_preview",
        &json!({"dashboardId":"fresh","datasetId":"sales","limit":20}),
    )
    .unwrap();
    assert!(contract::validate_args(
        "dataset_preview",
        &json!({"dashboardId":"fresh","datasetId":"sales","limit":101})
    )
    .is_err());
}

// @wu-test type=boundary | scope=chart recommendations | protects=unknown data shape is represented as verified and non-recomputable correlation is recommended for filtering
#[test]
fn recommendations_expose_unknowns_and_real_binding_requirements() {
    let unknown = discovery::recommend(&json!({"intent":"comparison"}), None).unwrap();
    assert_eq!(unknown["inputs"]["measures"], Value::Null);
    assert!(!unknown["questions"].as_array().unwrap().is_empty());
    let relation = discovery::recommend(
        &json!({"intent":"relationship","measures":2,"requiresFilterBinding":true}),
        None,
    )
    .unwrap();
    let charts = relation["charts"].as_array().unwrap();
    assert!(charts.iter().all(|c| c["filterBinding"] == "supported"));
    assert!(!charts.iter().any(|c| c["code"] == "r03"));
    assert_eq!(
        charts.iter().find(|c| c["code"] == "r02").unwrap()["bindingMode"],
        "encoding"
    );
    let mismatch = discovery::recommend(
        &json!({"intent":"target","measures":9,"categories":4}),
        None,
    )
    .unwrap();
    assert_eq!(mismatch["status"], "needs_input");
}

// @wu-test type=behavior | scope=complete recommendation guidance | protects=an intent loses its guidance or a snapshot-only shape is offered as interactive
#[test]
fn every_recommendation_intent_preserves_requirements_and_filter_capabilities() {
    let known = &discovery::data()["declarations"]["legacy"]["chartCodes"];
    let snapshot_kpis = discovery::data()["recommend"]["snapshotKpis"]
        .as_array()
        .unwrap();
    for intent in [
        "comparison",
        "ranking",
        "trend",
        "composition",
        "distribution",
        "relationship",
        "flow",
        "change",
        "attribution",
        "target",
        "forecast",
    ] {
        let result = discovery::recommend(&json!({"intent":intent}), None).unwrap();
        assert!(!result["charts"].as_array().unwrap().is_empty(), "{intent}");
        for chart in result["charts"].as_array().unwrap() {
            assert!(known.get(chart["code"].as_str().unwrap()).is_some());
            assert!(!chart["requirements"].as_array().unwrap().is_empty());
            assert!(!chart["cautions"].as_array().unwrap().is_empty());
        }
        let interactive =
            discovery::recommend(&json!({"intent":intent,"requiresFilterBinding":true}), None)
                .unwrap();
        assert!(interactive["charts"]
            .as_array()
            .unwrap()
            .iter()
            .all(|chart| chart["filterBinding"] == "supported"));
        assert!(interactive["kpiShapes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|kpi| !snapshot_kpis.contains(kpi)));
    }
    for invalid in [
        json!({}),
        json!({"intent":"pie"}),
        json!({"intent":"trend","categories":0}),
        json!({"intent":"trend","hasTime":"yes"}),
        json!({"intent":"trend","requiresFilterBinding":"yes"}),
    ] {
        assert!(discovery::recommend(&invalid, None).is_err(), "{invalid}");
    }
}

// @wu-test type=behavior | scope=chart choice and comparability | protects=crowded or incompatible charts outrank usable shapes and string periods are falsely ruled out
#[test]
fn recommendation_ranking_preserves_comparability_and_unknown_time_roles() {
    let many = discovery::recommend(
        &json!({"intent":"comparison","categories":25,"measures":1}),
        None,
    )
    .unwrap();
    assert!(["c02", "c05"].contains(&many["charts"][0]["code"].as_str().unwrap()));
    let example = discovery::examples(Some("executive-dashboard")).unwrap();
    let mut doc = model::apply_operations(
        &model::new_document("guide", "Guide").unwrap(),
        example["operations"].as_array().unwrap(),
    )
    .unwrap();
    let request = json!({"intent":"comparison","categories":4,"measures":1});
    let page = discovery::recommend(&request, Some(&doc)).unwrap();
    let blank = discovery::recommend(&request, None).unwrap();
    assert_eq!(page["charts"][0]["code"], blank["charts"][0]["code"]);
    assert_eq!(page["usedOnPage"]["c01"], 1);
    let repeated = page["charts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|chart| chart["code"] == "c01")
        .unwrap();
    assert!(repeated["notes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|note| note.as_str().unwrap().contains("已使用")));
    let crowded = discovery::recommend(
        &json!({"intent":"comparison","categories":30,"measures":3,"hasTime":false}),
        None,
    )
    .unwrap();
    assert_eq!(crowded["status"], "candidates");
    assert_eq!(crowded["charts"][0]["code"], "r05");
    assert!(!crowded["charts"][0]["shapeMismatches"]
        .as_array()
        .unwrap()
        .iter()
        .any(|issue| issue["kind"] == "structure"));
    let dataset = doc["manifest"]["datasets"]
        .as_object()
        .unwrap()
        .keys()
        .next()
        .unwrap()
        .clone();
    for field in doc["manifest"]["datasets"][&dataset]["fields"]
        .as_object_mut()
        .unwrap()
        .values_mut()
    {
        if field["type"] == "date" {
            field["type"] = json!("string");
        }
    }
    let mut request =
        json!({"intent":"trend","datasetId":dataset,"requiresFilterBinding":true,"measures":1});
    let unknown = discovery::recommend(&request, Some(&doc)).unwrap();
    assert_eq!(unknown["inputs"]["hasTime"], Value::Null);
    assert!(unknown["charts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|chart| chart["code"] == "t01"));
    request["hasTime"] = json!(false);
    let denied = discovery::recommend(&request, Some(&doc)).unwrap();
    assert!(!denied["charts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|chart| chart["code"] == "t01"));
    assert!(denied["excluded"]
        .as_array()
        .unwrap()
        .iter()
        .any(|chart| chart["code"] == "t01"));
    request["datasetId"] = json!("missing");
    assert_eq!(
        discovery::recommend(&request, Some(&doc)).unwrap_err().code,
        "DATASET_NOT_FOUND"
    );
}

// @wu-test type=integration | scope=MCP result transport | protects=large responses are truncated or live SQL rows persist to disk
#[test]
fn chunked_results_are_complete_and_live_results_are_ephemeral() {
    let temp = TempDir::new().unwrap();
    let transport = Transport::new(temp.path()).unwrap();
    let value = json!({"requestId":"saved-response","rows":["x".repeat(90_000)]});
    let (encoded, text) = transport.encode(&value, "dashboard_get").unwrap();
    assert!(text.is_none());
    assert!(encoded["transport"]["chunks"].as_u64().unwrap() > 1);
    assert_eq!(
        serde_json::from_str::<Value>(&transport.result_text("saved-response").unwrap()).unwrap(),
        value
    );
    let mut base64 = String::new();
    for index in 0..encoded["transport"]["chunks"].as_u64().unwrap() {
        base64.push_str(
            transport
                .chunk(&json!({"requestId":"saved-response","index":index}))
                .unwrap()["data"]
                .as_str()
                .unwrap(),
        );
    }
    use base64::{engine::general_purpose::STANDARD, Engine};
    assert_eq!(
        serde_json::from_slice::<Value>(&STANDARD.decode(base64).unwrap()).unwrap(),
        value
    );
    let live = json!({"requestId":"live-response","transient":true,"rows":["y".repeat(90_000)]});
    transport.encode(&live, "dataset_preview").unwrap();
    assert!(transport.result_text("live-response").is_ok());
    drop(transport);
    let reopened = Transport::new(temp.path()).unwrap();
    assert!(reopened.result_text("saved-response").is_ok());
    assert_eq!(
        reopened.result_text("live-response").unwrap_err().code,
        "RESULT_EXPIRED"
    );
}

// @wu-test type=integration | scope=MCP 大响应过期诊断 | protects=无法用原响应编号查出过期原因或诊断暴露业务内容
#[test]
fn expired_result_is_diagnosable_by_its_response_id() {
    let temp = TempDir::new().unwrap();
    let service = service(&temp);
    let data = json!({"rows":["只用于合成测试的业务内容".repeat(5000)]});
    let (encoded, _) = service.transport.encode(&data, "dashboard_get").unwrap();
    let request_id = encoded["transport"]["requestId"].as_str().unwrap();
    let db = rusqlite::Connection::open(&service.transport.cache_path).unwrap();
    db.execute(
        "UPDATE results SET expires = 0 WHERE request_id = ?",
        [request_id],
    )
    .unwrap();

    let error = service
        .call(
            "runtime_result_chunk",
            &json!({"requestId":request_id,"index":0}),
        )
        .unwrap_err();
    assert_eq!(error.code, "RESULT_EXPIRED");
    assert_eq!(error.request_id.as_deref(), Some(request_id));

    let error = service.transport.result_text(request_id).unwrap_err();
    assert_eq!(error.code, "RESULT_EXPIRED");
    assert_eq!(error.request_id.as_deref(), Some(request_id));

    let diagnostics = service
        .call("runtime_diagnostics", &json!({"requestId":request_id}))
        .unwrap();
    for tool in ["runtime_result_chunk", "resources/read"] {
        assert!(diagnostics["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["tool"] == tool && event["code"] == "RESULT_EXPIRED"));
    }
    assert!(!diagnostics.to_string().contains("合成测试的业务内容"));
}

// @wu-test type=behavior | scope=chart_recommend & chart_declarations | protects=新增可联动预设未在 MCP 推荐和声明中暴露为支持筛选绑定
#[test]
fn newly_bindable_presets_are_exposed_by_recommend_and_declarations() {
    let relation = discovery::recommend(
        &json!({"intent":"relationship","measures":2,"requiresFilterBinding":true}),
        None,
    )
    .unwrap();
    let r01 = relation["charts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["code"] == "r01")
        .expect("r01 should be recommended with requiresFilterBinding=true");
    assert_eq!(r01["filterBinding"], "supported");
    assert_eq!(r01["bindingMode"], "preset");

    let flow = discovery::recommend(
        &json!({"intent":"flow","measures":1,"requiresFilterBinding":true}),
        None,
    )
    .unwrap();
    assert!(flow["charts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["code"] == "f01" && c["bindingMode"] == "preset"));

    let decls = discovery::declarations(&json!({"codes":["k01","k04","r01","c05"]})).unwrap();
    let codes = &decls["legacy"]["chartCodes"];
    assert_eq!(
        codes["k01"]["filterBinding"]["modes"],
        json!(["preset", "encoding"])
    );
    assert_eq!(codes["k04"]["filterBinding"]["modes"], json!(["preset"]));
    assert_eq!(codes["r01"]["filterBinding"]["modes"], json!(["preset"]));
    assert_eq!(codes["c05"]["filterBinding"]["modes"], json!(["preset"]));
}

// @wu-test type=boundary | scope=native validation | protects=错误的数据形状、渲染器类型、指标卡对比值或正文进入已保存声明
#[test]
fn native_validation_rejects_malformed_business_data_and_renderer_types() {
    let example = &discovery::data()["declarations"]["legacy"]["chartCodes"]["c01"]["example"];
    let doc = model::apply_operations(
        &model::new_document("fixture", "Validation boundaries").unwrap(),
        example["operations"].as_array().unwrap(),
    )
    .unwrap();
    let id = example["componentId"].as_str().unwrap();
    let mut broken = doc.clone();
    broken["manifest"]["components"][id]["config"]["data"]["values"] = json!([1]);
    assert!(validation::validate(&broken).is_err());
    for renderer in [Value::Null, json!(false), json!(42), json!([])] {
        let mut broken = doc.clone();
        broken["manifest"]["components"][id]["config"]["renderer"] = renderer;
        assert_eq!(
            validation::validate(&broken).unwrap_err().code,
            "CHART_RENDERER_INVALID"
        );
    }
    let kpi = json!({"kind":"legacy","family":"kpi","title":"Revenue","config":{"type":"mc01","label":"Revenue","value":"100","yoy":"2.5%"}});
    assert_eq!(
        validation::validate_original(&kpi).unwrap_err().code,
        "KPI_COMPARISON_INVALID"
    );
    let described = json!({"kind":"kpi","description":"Misplaced narrative"});
    assert_eq!(
        validation::validate_component_content(&described, "kpi")
            .unwrap_err()
            .code,
        "KPI_DESCRIPTION_NOT_ALLOWED"
    );
}
