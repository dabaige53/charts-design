use charts_design_core::runtime::service::Service;
use serde_json::{json, Value};
use tempfile::TempDir;

// @wu-test type=integration | scope=pivot authoring, preview and export | protects=filtered growth or shares use stale denominators, lose unmatched periods, or diverge from exported totals
#[test]
fn pivot_aggregates_at_each_level() {
    let temp = TempDir::new().unwrap();
    let service = Service::new(
        &temp.path().join("runtime"),
        Some(&temp.path().join("project")),
    )
    .unwrap();
    let discovered = service
        .call("chart_declarations", &json!({"code":"pivot"}))
        .unwrap();
    assert_eq!(discovered["selection"]["family"], "pivot");
    let filter = json!({"id":"regions","label":"分区","field":"region","op":"in","values":[],"componentIds":["sales-pivot","monthly"]});
    let pivot = json!({"kind":"pivot","title":"分区销售对比","datasetId":"sales","measures":["tickets","revenue","price"],
    "pivot":{"rows":["route","region"],"column":"period","subtotals":["route"],
        "calculations":[
            {"id":"price-gap","operation":"difference","current":"本期","baseline":"对比期","metric":"price","label":"票价对比"},
            {"id":"income-growth","operation":"growth","current":"本期","baseline":"对比期","metric":"revenue","label":"收入增长率"},
            {"id":"group-share","operation":"shareOfParent","metric":"revenue","label":"上级占比"},
            {"id":"total-share","operation":"shareOfTotal","metric":"revenue","label":"全表占比"}
        ]}});
    let saved = service.call("dashboard_submit", &json!({
        "dashboardId":"sales-board","createTitle":"航空销售",
        "operations":[
            {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"销售测试"}},
            {"op":"put_dataset","id":"sales","meta":{"sourceId":"fixture","fields":{
                "route":{"type":"string","label":"航线类型"},"region":{"type":"string","label":"分区"},
                "period":{"type":"string","label":"期间"},"month":{"type":"date","label":"月份"},"qty":{"type":"number"},"amount":{"type":"number"}
            }},"rows":[
                {"route":"国际","region":"欧洲","period":"本期","month":"2026-12","qty":2,"amount":200},
                {"route":"国际","region":"欧洲","period":"对比期","month":"2026-11","qty":4,"amount":160},
                {"route":"国际","region":"澳洲","period":"本期","month":"2026-12","qty":8,"amount":2400},
                {"route":"国际","region":"澳洲","period":"对比期","month":"2026-11","qty":6,"amount":840},
                {"route":"国内","region":"上海","period":"本期","month":"2026-12","qty":10,"amount":1000}
            ]},
            {"op":"put_metric","id":"tickets","value":{"datasetId":"sales","aggregation":"sum","field":"qty","label":"出票","unit":"","definition":"实际出票量"}},
            {"op":"put_metric","id":"revenue","value":{"datasetId":"sales","aggregation":"sum","field":"amount","label":"客票收入","unit":"元","definition":"客票销售收入"}},
            {"op":"put_metric","id":"price","value":{"datasetId":"sales","aggregation":"ratio","numerator":"amount","denominator":"qty","label":"票价","unit":"元","definition":"客票销售收入除以出票量"}},
            {"op":"put_component","id":"sales-pivot","value":pivot},
            {"op":"put_component","id":"monthly","value":{"kind":"pivot","title":"月度销售","datasetId":"sales","measures":["tickets"],"pivot":{"rows":["region"],"column":"month"}}},
            {"op":"set_filters","value":[filter]}
        ]
    })).unwrap();
    assert_eq!(saved["ok"], true, "{saved}");
    let revision = &saved["revision"];
    let mut invalid = pivot.clone();
    invalid["pivot"]["subtotals"] = json!(["region"]);
    assert!(service
        .call(
            "dashboard_patch",
            &json!({"dashboardId":"sales-board","expectedRevision":revision,
        "operations":[{"op":"put_component","id":"sales-pivot","value":invalid}]})
        )
        .is_err());

    let read = |filters: Value| {
        service.call("dashboard_view", &json!({
        "dashboardId":"sales-board","expectedRevision":revision,"componentIds":["sales-pivot","monthly"],"responseMode":"patch","filters":filters
    })).unwrap()
    };
    let full = read(json!([filter]));
    let result = &full["computed"]["components"]["sales-pivot"];
    assert_eq!(result["columnGroups"][0]["label"], "本期");
    assert_eq!(result["columnGroups"][1]["label"], "对比期");
    assert_eq!(result["columnGroups"][0]["columns"][3]["label"], "票价对比");
    assert_eq!(
        result["columnGroups"][0]["columns"][4]["label"],
        "收入增长率"
    );
    assert_eq!(result["columnGroups"][1]["columns"][3]["label"], "上级占比");
    let rows = result["rows"].as_array().unwrap();
    let subtotal = rows
        .iter()
        .find(|row| row["kind"] == "subtotal" && row["path"] == json!(["国际"]))
        .unwrap();
    assert_eq!(
        subtotal["display"],
        json!([
            "10",
            "2,600 元",
            "260 元",
            "+160 元",
            "+160%",
            "72.22%",
            "72.22%",
            "10",
            "1,000 元",
            "100 元",
            "100%",
            "100%"
        ])
    );
    assert_eq!(
        rows.last().unwrap()["values"],
        json!([20, 3600, 180.0, 80.0, 2.6, 1.0, 1.0, 10, 1000, 100.0, 1.0, 1.0])
    );
    let shanghai = rows
        .iter()
        .find(|row| row["path"] == json!(["国内", "上海"]))
        .unwrap();
    assert_eq!(
        shanghai["display"],
        json!([
            "10",
            "1,000 元",
            "100 元",
            "—",
            "—",
            "100%",
            "27.78%",
            "—",
            "—",
            "—",
            "—",
            "—"
        ])
    );
    assert_eq!(
        full["computed"]["components"]["monthly"]["columnGroups"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let mut selected = filter;
    selected["values"] = json!(["上海"]);
    let filtered = read(json!([selected]));
    let result = &filtered["computed"]["components"]["sales-pivot"];
    let rows = result["rows"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| row["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["detail", "subtotal", "total"]
    );
    assert_eq!(
        rows[2]["values"],
        json!([10, 1000, 100.0, null, null, 1.0, 1.0, null, null, null, null, null])
    );
    assert_eq!(
        filtered["computed"]["components"]["monthly"]["columnGroups"][0]["label"],
        "2026-12"
    );
    assert_eq!(
        filtered["computed"]["components"]["monthly"]["columnGroups"]
            .as_array()
            .unwrap()
            .len(),
        1
    );

    let args = json!({"dashboardId":"sales-board","componentId":"sales-pivot","expectedRevision":revision,"filters":[selected]});
    assert_eq!(&service.call("component_data", &args).unwrap(), result);
    let exported = service.call("dataset_export", &args).unwrap();
    assert_eq!(exported["export"]["rowCount"], 3);
    let path = exported["export"]["path"].as_str().unwrap();
    let mut csv = csv::Reader::from_path(path).unwrap();
    assert_eq!(&csv.headers().unwrap()[5], "本期 / 票价对比");
    assert_eq!(&csv.headers().unwrap()[6], "本期 / 收入增长率");
    let total = csv.records().last().unwrap().unwrap();
    assert_eq!(&total[0], "总计");
    assert_eq!(total[2].parse::<f64>().unwrap(), 10.0);
    assert_eq!(total[4].parse::<f64>().unwrap(), 100.0);
    assert_eq!(&total[5], "");
    assert_eq!(&total[6], "");
    assert_eq!(total[8].parse::<f64>().unwrap(), 1.0);
    let preview = service
        .call(
            "workspace_preview",
            &json!({
                "dashboardId":"sales-board","expectedRevision":revision
            }),
        )
        .unwrap();
    assert_eq!(
        preview["document"]["manifest"]["components"]["sales-pivot"]["kind"],
        "pivot"
    );
}
