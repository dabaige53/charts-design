use charts_design_core::runtime::service::Service;
use serde_json::json;
use std::{env, path::PathBuf, time::Instant};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let root = PathBuf::from(args.next().ok_or("missing fixture root")?);
    let rows: u64 = args
        .next()
        .map_or(Ok(10_000_000), |value| value.to_string_lossy().parse())?;
    let project = root.join("author");
    let service = Service::new(&root.join("author-runtime"), Some(&project))?;
    service.call(
        "dashboard_init",
        &json!({
            "dashboardId": "sales-bench",
            "title": "Sales Benchmark",
            "pageId": "sales",
            "pageTitle": "Monthly sales"
        }),
    )?;
    let fields = json!({
        "month":{"type":"date"},
        "office":{"type":"string"},
        "amount":{"type":"number"}
    });
    let started = Instant::now();
    let months = [
        "2026-01-01",
        "2026-02-01",
        "2026-03-01",
        "2026-04-01",
        "2026-05-01",
        "2026-06-01",
        "2026-07-01",
    ];
    let offices = ["East", "West"];
    let mut counts = [0_u64; 7];
    let mut totals = [0_u64; 7];
    let input = (0..rows).map(|index| {
        let month = (index % 14).saturating_sub(7) as usize;
        let amount = index % 1000 + 1;
        counts[month] += 1;
        totals[month] += amount;
        Ok(json!({"month":months[month],"office":offices[((index/14)%2) as usize],"amount":amount}))
    });
    let reference = service.store.data.import_iter(input, &fields)?;
    let western = service.store.data.import_rows(
        &[json!({"month":"2026-01-01","office":"West","amount":17})],
        &fields,
    )?;
    let mut summary = Vec::new();
    for (index, (page_id, title, reference)) in [
        ("sales", "Monthly sales", reference),
        ("west-sales", "West sales", western),
    ]
    .into_iter()
    .enumerate()
    {
        if index > 0 {
            service.call("page_create", &json!({"pageId": page_id, "title": title}))?;
        }
        let manifest = json!({"pageId":page_id,"expectedRevision":1,"operations":[
            {"op":"put_source","id":"fixture","value":{"kind":"fixture","name":"Synthetic sales"}},
            {"op":"put_dataset_ref","id":"sales","meta":{"sourceId":"fixture","fields":fields},"ref":reference},
            {"op":"put_metric","id":"revenue","value":{"datasetId":"sales","field":"amount","aggregation":"sum","label":"Revenue","unit":"USD","definition":"Total revenue"}},
            {"op":"put_metric","id":"transactions","value":{"datasetId":"sales","field":"amount","aggregation":"count","label":"Transactions","unit":"","definition":"Number of transactions"}},
            {"op":"put_component","id":"revenue","value":{"kind":"kpi","title":"Revenue","datasetId":"sales","measures":["revenue"]}},
            {"op":"put_component","id":"transactions","value":{"kind":"kpi","title":"Transactions","datasetId":"sales","measures":["transactions"]}},
            {"op":"put_component","id":"detail","value":{"kind":"table","title":"Detail","datasetId":"sales"}},
            {"op":"set_filters","value":[{"id":"month-filter","label":"Month","field":"month","op":"in","selectionMode":"single","values":["2026-01-01"],"componentIds":["revenue","transactions","detail"]}]}
        ]});
        let saved = service.call("page_submit", &manifest)?;
        if saved["ok"] != true {
            return Err(format!("could not save fixture: {saved}").into());
        }
        summary.push(json!({"pageId":page_id,"expectedRevision":saved["revision"]}));
    }
    println!(
        "{}",
        json!({"rows":rows,"counts":counts,"totals":totals,"dashboardId":"sales-bench","pages":summary,
        "fixtureDurationMs":started.elapsed().as_secs_f64()*1000.0})
    );
    Ok(())
}
