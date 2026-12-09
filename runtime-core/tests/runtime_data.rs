use charts_design_core::runtime::{
    data::{semantic_filters, time_grain, LocalData, QueryCache},
    duck_data::{table_name, DuckData},
    error::Error,
    serialization::{canonical_json, equivalent_json, json_bytes, python_json},
    service::Service,
    statistics,
    view::{formatted, LocalView},
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Barrier,
    },
    thread,
    time::Duration,
};
use tempfile::TempDir;

// @wu-test type=unit | scope=native immutable data | protects=Python data versions, field order and missing/null remain readable
#[test]
fn immutable_version_matches_existing_python_bytes() {
    let data = LocalData::new(None).unwrap();
    let fields = json!({"z":{"type":"boolean"},"a":{"type":"number"},"d":{"type":"date"}});
    let rows = vec![
        json!({"z":true,"a":1.0,"d":"2026-11"}),
        json!({"a":2,"d":null}),
        json!({"z":null,"a":-0.0}),
    ];
    let reference = data.import_rows(&rows, &fields).unwrap();
    assert_eq!(
        reference["version"],
        "41a1f9bfed808745b837d8fac7ebd366024e869aa7a5ac7a12dcf4daec2c9b77"
    );
    assert_eq!(reference["fieldOrder"], json!(["z", "a", "d"]));
    assert_eq!(reference["hasMissingFields"], true);
    assert_eq!(data.all_rows(&reference).unwrap(), rows);
    assert_eq!(data.import_rows(&rows, &fields).unwrap(), reference);
    assert!(data.import_rows(&[json!({"z":1})], &fields).is_err());
    assert_eq!(data.import_rows(&rows, &fields).unwrap(), reference);
}

// @wu-test type=behavior | scope=native filters and paging | protects=missing keys stay distinct from null and mixed-case sort directions cannot skip or repeat rows
#[test]
fn filters_null_missing_and_seek_pages() {
    let data = LocalData::new(None).unwrap();
    let fields = json!({"label":{"type":"string"},"n":{"type":"number"},"flag":{"type":"boolean"}});
    let reference = data
        .import_rows(
            &[
                json!({"label":"Alpha","n":1,"flag":true}),
                json!({"label":"Bravo","n":null,"flag":false}),
                json!({"label":"Charlie","flag":null}),
                json!({"label":"Delta","n":2,"flag":true}),
                json!({"label":"Echo","n":1,"flag":false}),
            ],
            &fields,
        )
        .unwrap();
    let result = data
        .rows(
            &reference,
            &[json!({"field":"n","op":"in","values":[null]})],
            None,
            &[],
            0,
            100,
            "",
        )
        .unwrap();
    assert_eq!(result["totalRows"], 1);
    assert_eq!(result["rows"][0]["label"], "Bravo");
    let result = data
        .rows(&reference, &[], None, &[], 0, 100, "null")
        .unwrap();
    assert_eq!(result["totalRows"], 2);
    for (direction, expected) in [
        ("desc", ["Delta", "Alpha", "Echo", "Bravo", "Charlie"]),
        ("DESC", ["Delta", "Alpha", "Echo", "Bravo", "Charlie"]),
        ("ASC", ["Bravo", "Charlie", "Alpha", "Echo", "Delta"]),
    ] {
        let sort = [json!({"field":"n","direction":direction})];
        let mut pages = Vec::new();
        for offset in [0, 2, 4] {
            let page = data
                .rows(&reference, &[], None, &sort, offset, 2, "")
                .unwrap();
            assert_eq!(page["totalRows"], 5);
            pages.extend(page["rows"].as_array().unwrap().clone());
        }
        let labels = pages
            .iter()
            .map(|row| row["label"].as_str().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            labels, expected,
            "{direction} must keep the same order on every page"
        );
    }
    assert_eq!(
        data.rows(&reference, &[], None, &[], 0, 100, "true")
            .unwrap()["totalRows"],
        2
    );
}

// @wu-test type=unit | scope=native aggregates | protects=entity net amounts and ratio-of-sums are not replaced by row averages
#[test]
fn ratio_and_entity_ratio_preserve_business_semantics() {
    let d = LocalData::new(None).unwrap();
    let fields = json!({"entity":{"type":"string"},"group":{"type":"string"},"a":{"type":"number"},"b":{"type":"number"},"date":{"type":"date"}});
    let r = d
        .import_rows(
            &[
                json!({"entity":"e1","group":"g","a":10,"b":20,"date":"2026-10-01"}),
                json!({"entity":"e1","group":"g","a":-10,"b":0,"date":"2026-10-03"}),
                json!({"entity":"e2","group":"g","a":3,"b":6,"date":"2026-11-01"}),
                json!({"entity":null,"group":"g","a":9,"b":18,"date":"2026-11-02"}),
            ],
            &fields,
        )
        .unwrap();
    let ratio = d
        .aggregate(
            &r,
            &json!({"r":{"aggregation":"ratio","numerator":"a","denominator":"b"}}),
            &[],
            &[],
            None,
        )
        .unwrap();
    assert!((ratio[0]["r"].as_f64().unwrap() - 12.0 / 44.0).abs() < 1e-12);
    let entity=d.aggregate(&r,&json!({"r":{"aggregation":"entity_ratio","numerator":"a","denominator":"b","entityField":"entity"}}),&[],&[],None).unwrap();
    assert_eq!(entity[0]["r"], 0.5);
    let grouped = d
        .aggregate(
            &r,
            &json!({"total":{"aggregation":"sum","field":"a"}}),
            &[],
            &["date".into()],
            Some("quarter"),
        )
        .unwrap();
    assert_eq!(grouped[0]["date"], "2026 Q4");
    assert_eq!(grouped[0]["total"], 12);
}

// @wu-test type=unit | scope=native grouping | protects=one grouped page contains exact group count and calculated ratio
#[test]
fn grouped_page_and_calculated_columns() {
    let d = LocalData::new(None).unwrap();
    let fields = json!({"group":{"type":"string"},"a":{"type":"number"},"b":{"type":"number"},"ratio":{"type":"number"}});
    let r = d
        .import_rows(
            &[
                json!({"group":"A","a":2,"b":4}),
                json!({"group":"A","a":3,"b":6}),
                json!({"group":"B","a":7,"b":0}),
            ],
            &fields,
        )
        .unwrap();
    let columns = vec!["group".into(), "a".into(), "ratio".into()];
    let groups = vec!["group".into()];
    let sums = vec!["a".into(), "b".into(), "ratio".into()];
    let calculated = json!({"ratio":{"numerator":"a","denominator":"b"}});
    let result = d
        .grouped_rows(
            &r,
            &[],
            Some(&columns),
            &[],
            0,
            1,
            "",
            &groups,
            &sums,
            Some(&calculated),
        )
        .unwrap();
    assert_eq!(result["totalRows"], 2);
    assert_eq!(result["rows"][0], json!({"group":"A","a":5,"ratio":0.5}));
    let empty = d
        .grouped_rows(
            &r,
            &[],
            Some(&columns),
            &[],
            8,
            1,
            "",
            &groups,
            &sums,
            Some(&calculated),
        )
        .unwrap();
    assert_eq!(empty["totalRows"], 2);
    assert!(empty["rows"].as_array().unwrap().is_empty());
}

// @wu-test type=integration | scope=native multi-file options | protects=more than ten immutable cloud query files can be searched without truncation
#[test]
fn options_span_twelve_readonly_query_files() {
    let temp = tempfile::tempdir().unwrap();
    let d = LocalData::new(Some(&temp.path().join("merged"))).unwrap();
    let mut refs = Vec::new();
    for i in 0..12 {
        let source = LocalData::new(Some(&temp.path().join(format!("source-{i}")))).unwrap();
        let r = source
            .import_rows(
                &[
                    json!({"value":format!("label-{i:02}")}),
                    json!({"value":null}),
                ],
                &json!({"value":{"type":"string"}}),
            )
            .unwrap();
        d.mount_version(
            r["version"].as_str().unwrap(),
            source.path.as_ref().unwrap(),
        )
        .unwrap();
        refs.push(r);
    }
    let result = d.option_page(&refs, "value", "label-", 10, 3).unwrap();
    assert_eq!(result["totalValues"], 12);
    assert_eq!(result["values"], json!(["label-10", "label-11"]));
    assert_eq!(result["hasMore"], false);
    let all = d.option_page(&refs, "value", "", 0, 100).unwrap();
    assert_eq!(all["totalValues"], 13);
    assert_eq!(all["values"][0], Value::Null);
}

// @wu-test type=unit | scope=native bounded cache | protects=parallel requests share one calculation and returned values cannot poison cache
#[test]
fn cache_singleflight_and_copy_isolation() {
    let cache = QueryCache::default();
    let barrier = Arc::new(Barrier::new(6));
    let calls = Arc::new(AtomicUsize::new(0));
    let mut threads = Vec::new();
    for _ in 0..6 {
        let (c, b, n) = (cache.clone(), barrier.clone(), calls.clone());
        threads.push(thread::spawn(move || {
            b.wait();
            c.get("same".into(), || {
                n.fetch_add(1, Ordering::SeqCst);
                thread::sleep(Duration::from_millis(20));
                Ok(json!({"rows":[1,2]}))
            })
            .unwrap()
        }));
    }
    for t in threads {
        assert_eq!(t.join().unwrap().0["rows"], json!([1, 2]));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let (mut changed, _) = cache.get("same".into(), || unreachable!()).unwrap();
    changed["rows"] = json!([99]);
    assert_eq!(
        cache.get("same".into(), || unreachable!()).unwrap().0["rows"],
        json!([1, 2])
    );
}

// @wu-test type=unit | scope=native cache recovery | protects=a failed calculation cannot leave later requests waiting forever
#[test]
fn cache_retries_after_calculation_panics() {
    let cache = QueryCache::default();
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        cache.get("retry".into(), || panic!("interrupted calculation"))
    }));
    assert!(failed.is_err());
    let (sender, receiver) = std::sync::mpsc::channel();
    let worker = thread::spawn(move || {
        sender
            .send(cache.get("retry".into(), || Ok(json!({"ready":true}))))
            .unwrap();
    });
    let result = receiver
        .recv_timeout(Duration::from_secs(2))
        .expect("A cancelled singleflight owner must release its key")
        .unwrap();
    assert_eq!(result.0, json!({"ready":true}));
    assert!(!result.1);
    worker.join().unwrap();
}

// @wu-test type=unit | scope=native CSV export | protects=complete streamed rows, spreadsheet formula escaping, and immutable database
#[test]
fn csv_is_complete_safe_and_cannot_overwrite_database() {
    use base64::Engine;
    let temp = tempfile::tempdir().unwrap();
    let d = LocalData::new(Some(temp.path())).unwrap();
    let r = d
        .import_rows(
            &[
                json!({"value":"=1+1","flag":true}),
                json!({"value":"plain","flag":false}),
            ],
            &json!({"value":{"type":"string"},"flag":{"type":"boolean"}}),
        )
        .unwrap();
    let receipt = d
        .export_csv(&r, None, &[], None, &[], "", None, None, None)
        .unwrap();
    let raw = base64::engine::general_purpose::STANDARD
        .decode(receipt["content"].as_str().unwrap())
        .unwrap();
    assert!(raw.starts_with(&[0xef, 0xbb, 0xbf]));
    assert_eq!(
        String::from_utf8(raw[3..].to_vec()).unwrap(),
        "value,flag\r\n'=1+1,true\r\nplain,false\r\n"
    );
    assert!(d
        .export_csv(&r, d.path.as_deref(), &[], None, &[], "", None, None, None)
        .is_err());
    assert_eq!(d.all_rows(&r).unwrap().len(), 2);
}

// @wu-test type=unit | scope=native statistical mathematics | protects=equal-width counts, linear quartiles and stable large-offset OLS remain unchanged
#[test]
fn statistical_math_matches_declared_methods() {
    let (edges, counts) = statistics::histogram(&[1.0, 1.0, 1.0], 2).unwrap();
    assert_eq!(edges, vec![0.5, 1.0, 1.5]);
    assert_eq!(counts, vec![0, 3]);
    let s = statistics::box_summary(&[1., 2., 3., 4., 5., 6., 7., 8., 9., 10., 100.]).unwrap();
    assert_eq!(s["median"], 6.0);
    assert_eq!(s["q1"], 3.5);
    assert_eq!(s["q3"], 8.5);
    assert_eq!(s["outliers"], json!([100.]));
    let (x, y) = statistics::regression_line(&[1e12, 1e12 + 1., 1e12 + 2.], &[3., 5., 7.]).unwrap();
    assert_eq!(x, [1e12, 1e12 + 2.]);
    assert!((y[0] - 3.0).abs() < 1e-12 && (y[1] - 7.0).abs() < 1e-12);
}

// @wu-test type=unit | scope=native display formatting | protects=half-up rounding, signed percentages and negative zero match business cards
#[test]
fn formatting_preserves_decimal_half_up() {
    let m = json!({"decimals":2,"unit":"元"});
    assert_eq!(
        formatted(&json!(1234.565), &m, false).unwrap(),
        "1,234.57 元"
    );
    assert_eq!(formatted(&json!(-0.0001), &m, false).unwrap(), "0 元");
    assert_eq!(
        formatted(
            &json!(0.1255),
            &json!({"format":"percent","decimals":1}),
            true
        )
        .unwrap(),
        "+12.6%"
    );
    assert_eq!(formatted(&Value::Null, &m, true).unwrap(), "—");
}

fn simple_document(data: &LocalData) -> Value {
    let fields =
        json!({"region":{"type":"string"},"value":{"type":"number"},"date":{"type":"date"}});
    let reference = data
        .import_rows(
            &[
                json!({"region":"North","value":10,"date":"2026-10-01"}),
                json!({"region":"South","value":20,"date":"2026-11-01"}),
            ],
            &fields,
        )
        .unwrap();
    json!({"schemaVersion":1,"id":"test","revision":1,"manifest":{"title":"Test","sources":{"src":{"kind":"supplied","name":"Synthetic","verification":"supplied"}},"datasets":{"sales":{"fields":fields,"sourceId":"src"}},"metrics":{"sales":{"datasetId":"sales","field":"value","aggregation":"sum","unit":"元","decimals":0,"status":"unverified"}},"components":{"kpi":{"kind":"legacy","family":"kpi","title":"Revenue","datasetId":"sales","config":{"type":"mc01"},"binding":{"datasetId":"sales","measures":{"value":"sales"}}}},"filters":[]},"snapshot":{"datasets":{},"datasetRefs":{"sales":reference},"updatedAt":"2026-11-28T00:00:00Z"}})
}
// @wu-test type=integration | scope=native local view | protects=resolved KPI values are calculated from immutable data with reusable semantic cache
#[test]
fn local_view_resolves_kpi_without_shipping_source_rows() {
    let data = LocalData::new(None).unwrap();
    let doc = simple_document(&data);
    let view = LocalView::new(data);
    let first = view.prepare(&doc, None, None, None).unwrap();
    assert_eq!(first["computed"]["components"]["kpi"]["value"], "30 元");
    assert!(first["snapshot"]["datasets"]
        .as_object()
        .unwrap()
        .is_empty());
    let second = view.prepare(&doc, None, None, None).unwrap();
    assert_eq!(second["computed"]["cacheHits"], 1);
    assert!(doc.get("computed").is_none());
}

// @wu-test type=integration | scope=native statistical artifacts | protects=SVG and PNG have the same native backend and omit missing observations explicitly
#[test]
fn statistical_svg_and_png_report_native_backend() {
    use base64::Engine;
    let data = LocalData::new(None).unwrap();
    let mut doc = simple_document(&data);
    doc["snapshot"]["datasets"] = json!({"sales":[{"region":"N","value":1},{"region":"N","value":2},{"region":"N","value":null}]});
    doc["manifest"]["components"] = json!({"stat":{"kind":"statistical","title":"Distribution","datasetId":"sales","plot":{"type":"histogram","x":"value","bins":2},"analysis":{"definition":"One raw measurement per row","unit":"元"}}});
    for format in ["svg", "png"] {
        let output = statistics::render_statistical(&doc, "stat", format).unwrap();
        assert_eq!(output["provenance"]["rowsUsed"], 2);
        assert_eq!(output["provenance"]["rowsDropped"], 1);
        assert_eq!(
            output["provenance"]["versions"]["charts-native-statistics"],
            "1"
        );
        assert!(output["provenance"]["versions"].get("seaborn").is_none());
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(
                output["dataUri"]
                    .as_str()
                    .unwrap()
                    .split_once(',')
                    .unwrap()
                    .1,
            )
            .unwrap();
        if format == "png" {
            assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        } else {
            let text = String::from_utf8(bytes).unwrap();
            assert!(text.contains("<svg") && text.contains("<path"));
            assert!(!text.contains("<text"));
        }
    }
}

// @wu-test type=boundary | scope=LocalData::describe | protects=the current query runtime silently accepting legacy SQLite rows
#[test]
fn query_store_rejects_legacy_sqlite_data() {
    let directory = tempfile::tempdir().unwrap();
    let legacy = LocalData::new(Some(directory.path())).unwrap();
    let reference = legacy
        .import_rows(&[json!({"amount":3})], &json!({"amount":{"type":"number"}}))
        .unwrap();
    let current = LocalData::new_query_store(directory.path()).unwrap();
    let error = current
        .describe(reference["version"].as_str().unwrap())
        .unwrap_err();
    assert_eq!(error.code, "QUERY_DATA_REQUIRED");
}

// @wu-test type=integration | scope=DuckData::stage | protects=published query tables preserve row order, exact integers and missing fields
#[test]
fn stages_query_data_without_changing_row_values() {
    let directory = tempfile::tempdir().unwrap();
    let data = DuckData::open(&directory.path().join("data.duckdb")).unwrap();
    let fields = json!({"amount":{"type":"number"},"region":{"type":"string"}});
    let (reference, count) = data
        .stage(
            fields.as_object().unwrap(),
            [
                Ok(json!({"amount":i64::MAX,"region":null})),
                Ok(json!({"amount":1.25})),
            ],
        )
        .unwrap();
    assert_eq!(count, 2);
    let table = table_name(&reference).unwrap();
    let rows = data
        .read(|db| {
            let mut query = db.prepare(&format!(
                "SELECT i0, c0, c1, _missing FROM {table} ORDER BY _ordinal"
            ))?;
            let rows = query.query_map([], |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, f64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?;
            Ok(rows.collect::<duckdb::Result<Vec<_>>>()?)
        })
        .unwrap();
    assert_eq!(
        rows,
        [
            (Some(i64::MAX), i64::MAX as f64, None, None),
            (None, 1.25, None, Some("[1]".into()))
        ]
    );
}

// @wu-test type=boundary | scope=DuckData::stage | protects=an invalid row leaves no partially imported table visible
#[test]
fn rolls_back_a_partially_imported_table() {
    let directory = tempfile::tempdir().unwrap();
    let data = DuckData::open(&directory.path().join("data.duckdb")).unwrap();
    let fields = json!({"active":{"type":"boolean"}});
    let error = data
        .stage(
            fields.as_object().unwrap(),
            [Ok(json!({"active":true})), Ok(json!({"active":"invalid"}))],
        )
        .unwrap_err();
    assert_eq!(error.code, "INVALID_ARGUMENT");
    let tables = data
        .read(|db| {
            Ok(
                db.query_row("SELECT count(*) FROM duckdb_tables()", [], |row| {
                    row.get::<_, i64>(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(tables, 0);
}

// @wu-test type=behavior | scope=DuckData::rows,DuckData::aggregate | protects=monthly permissions, filtered totals and exact detail values diverge
#[test]
fn filters_detail_pages_and_monthly_totals() {
    let directory = tempfile::tempdir().unwrap();
    let data = DuckData::open(&directory.path().join("data.duckdb")).unwrap();
    let fields =
        json!({"month":{"type":"date"},"region":{"type":"string"},"amount":{"type":"number"}});
    let (table, row_count) = data
        .stage(
            fields.as_object().unwrap(),
            [
                Ok(json!({"month":"2026-01-01","region":"east","amount":20})),
                Ok(json!({"month":"2026-02-01","region":"east","amount":40})),
                Ok(json!({"month":"2026-01-01","region":"west","amount":900})),
                Ok(json!({"month":"2026-01-01","region":"east","amount":3})),
            ],
        )
        .unwrap();
    let reference = json!({"table":table,"rowCount":row_count,"fields":fields});
    let region = json!({"field":"region","op":"in","values":["east"]});
    let month = json!({"field":"month","op":"range","values":["2026-01-01","2026-01-31"]});
    let order = json!({"field":"amount","direction":"asc"});
    let page = data
        .rows(
            &reference,
            &[region.clone(), month],
            None,
            &[order],
            0,
            1,
            "",
        )
        .unwrap();
    assert_eq!(page["totalRows"], 2);
    assert_eq!(
        page["rows"],
        json!([{"month":"2026-01-01","region":"east","amount":3}])
    );
    let monthly = data
        .aggregate(
            &reference,
            &json!({"sales":{"aggregation":"sum","field":"amount"}}),
            &[region],
            &["month".into()],
            Some("month"),
        )
        .unwrap();
    assert_eq!(
        monthly,
        json!([{"month":"2026-01","sales":23.0},{"month":"2026-02","sales":40.0}])
            .as_array()
            .unwrap()
            .clone()
    );
}

// @wu-test type=behavior | scope=bounded result cache | protects=least-recently-used entries are evicted, oversized results and failures never poison later requests
#[test]
fn cache_eviction_large_results_and_errors_preserve_computation_results() {
    let cache = QueryCache::new(1024, 2);
    for (key, value) in [("a", 1), ("b", 2)] {
        assert_eq!(
            cache.get(key.into(), || Ok(json!(value))).unwrap(),
            (json!(value), false)
        );
    }
    assert_eq!(
        cache.get("a".into(), || unreachable!()).unwrap(),
        (json!(1), true)
    );
    cache.get("c".into(), || Ok(json!(3))).unwrap();
    assert_eq!(
        cache.get("a".into(), || unreachable!()).unwrap(),
        (json!(1), true)
    );
    assert_eq!(
        cache.get("b".into(), || Ok(json!(22))).unwrap(),
        (json!(22), false)
    );
    let calls = AtomicUsize::new(0);
    for _ in 0..2 {
        let (value, hit) = cache
            .get("large".into(), || {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(json!("x".repeat(300)))
            })
            .unwrap();
        assert_eq!(value.as_str().unwrap().len(), 300);
        assert!(!hit);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 2);
    assert_eq!(
        cache
            .get("error".into(), || Err(Error::new("RETRY", "Temporary")))
            .unwrap_err()
            .code,
        "RETRY"
    );
    assert_eq!(
        cache.get("error".into(), || Ok(json!(true))).unwrap(),
        (json!(true), false)
    );
}

// @wu-test type=behavior | scope=data search filters and formatted sorting | protects=private raw fields are not searchable, visible numeric strings sort numerically and scalar types survive filtering
#[test]
fn search_and_sort_use_visible_fields_and_keep_null_boolean_semantics() {
    let data = LocalData::new(None).unwrap();
    let fields = json!({"label":{"type":"string"},"display":{"type":"string"},"rawDisplay":{"type":"number"},"flag":{"type":"boolean"},"rawSecret":{"type":"string"},"_internal":{"type":"string"}});
    let reference = data.import_rows(&[
        json!({"label":"East","display":"$20.50","rawDisplay":20.5,"flag":true,"rawSecret":"private-token","_internal":"hidden"}),
        json!({"label":"West","display":"$3","rawDisplay":3,"flag":false}),
        json!({"label":"North","display":"Unavailable","rawDisplay":null,"flag":null}),
    ], &fields).unwrap();
    assert_eq!(
        data.rows(&reference, &[], None, &[], 0, 10, "private-token")
            .unwrap()["totalRows"],
        0
    );
    assert_eq!(
        data.rows(&reference, &[], None, &[], 0, 10, "hidden")
            .unwrap()["totalRows"],
        0
    );
    let filtered = data
        .rows(
            &reference,
            &[json!({"field":"label","op":"contains","values":["eAs"]})],
            None,
            &[],
            0,
            10,
            "",
        )
        .unwrap();
    assert_eq!(filtered["rows"][0]["label"], "East");
    assert_eq!(filtered["totalRows"], 1);
    let ranged = data
        .rows(
            &reference,
            &[json!({"field":"rawDisplay","op":"range","values":[2,21]})],
            None,
            &[json!({"field":"display","direction":"asc"})],
            0,
            10,
            "",
        )
        .unwrap();
    assert_eq!(ranged["rows"][0]["display"], "$3");
    assert_eq!(ranged["rows"][1]["display"], "$20.50");
    assert_eq!(
        data.distinct(&reference, "flag", &[]).unwrap(),
        vec![json!(true), json!(false), Value::Null]
    );
    let extra = [json!(false), json!(true), Value::Null];
    let page = data
        .option_page_extra(
            std::slice::from_ref(&reference),
            "flag",
            "",
            0,
            10,
            Some(("boolean", &extra)),
        )
        .unwrap();
    assert_eq!(page["values"], json!([null, false, true]));
    assert_eq!(page["totalValues"], 3);
    let beyond = data
        .option_page(std::slice::from_ref(&reference), "flag", "", 9, 10)
        .unwrap();
    assert!(beyond["values"].as_array().unwrap().is_empty());
    assert_eq!(beyond["totalValues"], 3);
    assert_eq!(beyond["hasMore"], false);
    let blank = data.option_page(&[], "unused", "", 0, 10).unwrap();
    assert_eq!(blank["totalValues"], 0);
    for filters in [
        vec![json!({"field":"flag","op":"unknown","values":[true]})],
        vec![json!({"field":"rawDisplay","op":"range","values":[1]})],
    ] {
        assert!(data
            .rows(&reference, &filters, None, &[], 0, 10, "")
            .is_err());
    }
    assert!(data
        .rows(
            &reference,
            &[],
            None,
            &[json!({"field":"label","direction":"backwards"})],
            0,
            10,
            ""
        )
        .is_err());
    assert!(data
        .rows(&reference, &[], Some(&[]), &[], 0, 10, "")
        .is_err());
    assert!(data
        .option_page(std::slice::from_ref(&reference), "flag", "", 0, 0)
        .is_err());
    assert!(data
        .option_page(std::slice::from_ref(&reference), "flag", "", u64::MAX, 10)
        .is_err());
    assert!(data
        .option_page(
            std::slice::from_ref(&reference),
            "flag",
            &"a".repeat(1001),
            0,
            10
        )
        .is_err());
    let formatted = data
        .import_rows(
            &[
                json!({"amount":"$20.5"}),
                json!({"amount":"3 USD"}),
                json!({"amount":"—"}),
                json!({"amount":"-2.1"}),
            ],
            &json!({"amount":{"type":"string"}}),
        )
        .unwrap();
    let sorted = data
        .rows(
            &formatted,
            &[],
            None,
            &[json!({"field":"amount","direction":"asc"})],
            0,
            10,
            "",
        )
        .unwrap();
    assert_eq!(
        sorted["rows"],
        json!([{"amount":"-2.1"},{"amount":"3 USD"},{"amount":"$20.5"},{"amount":"—"}])
    );
}

// @wu-test type=integration | scope=registered SQLite import | protects=quoted table names, booleans and failed scalar conversions cannot change the upstream database or leave staging tables
#[test]
fn sqlite_import_quotes_tables_and_recovers_after_failed_row_conversion() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("source.sqlite3");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE \"sales\"\"data\" (flag BOOLEAN,amount NUMERIC);INSERT INTO \"sales\"\"data\" VALUES(1,12),(0,20);CREATE TABLE binary_data(value BLOB);INSERT INTO binary_data VALUES(x'01ff');").unwrap();
    let data = LocalData::new(Some(&root.path().join("data"))).unwrap();
    let fields = json!({"flag":{"type":"boolean"},"amount":{"type":"number"}});
    let reference = data
        .import_sqlite(&path, "sales\"data", Some(&fields))
        .unwrap();
    assert_eq!(
        data.all_rows(&reference).unwrap(),
        vec![
            json!({"flag":true,"amount":12}),
            json!({"flag":false,"amount":20})
        ]
    );
    assert!(data.import_sqlite(&path, "", None).is_err());
    assert!(data.import_sqlite(&path, "missing", None).is_err());
    assert!(data.import_sqlite(&path, "binary_data", None).is_err());
    assert_eq!(
        data.import_sqlite(&path, "sales\"data", Some(&fields))
            .unwrap(),
        reference
    );
    assert_eq!(
        db.query_row::<i64, _, _>("SELECT COUNT(*) FROM \"sales\"\"data\"", [], |r| r.get(0))
            .unwrap(),
        2
    );
    let count = data
        .with_connection(|db| {
            Ok(db.query_row::<i64, _, _>(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='staging'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(count, 0);
    assert!(data.describe("not-a-hash").is_err());
    assert!(data.describe(&"0".repeat(64)).is_err());
    let mut false_reference = reference.clone();
    false_reference["rowCount"] = json!(3);
    assert_eq!(
        data.rows(&false_reference, &[], None, &[], 0, 10, "")
            .unwrap()["totalRows"],
        2,
        "Stored metadata remains authoritative over a caller-supplied row count"
    );
    assert_eq!(data.sqlite_source(&reference).unwrap().1, reference);
}

// @wu-test type=behavior | scope=aggregate semantic cache | protects=renamed display metrics reuse arithmetic without confusing grouped field names and filter order
#[test]
fn aggregate_cache_reuses_semantics_across_names_and_filter_order() {
    let data = LocalData::new(None).unwrap();
    let fields = json!({"__metric_0":{"type":"string"},"n":{"type":"number"},"flag":{"type":"boolean"},"day":{"type":"date"}});
    let reference = data
        .import_rows(
            &[
                json!({"__metric_0":"A","n":2,"flag":true,"day":"2026-01-01"}),
                json!({"__metric_0":"A","n":3,"flag":true,"day":"2026-02-01"}),
                json!({"__metric_0":"B","n":4,"flag":false,"day":"2026-04-01"}),
            ],
            &fields,
        )
        .unwrap();
    let view = LocalView::new(data.clone());
    let filters = [
        json!({"id":"a","field":"flag","op":"in","values":[true,true]}),
        json!({"id":"b","field":"n","op":"range","values":[1,5]}),
    ];
    let (a, hit) = view
        .aggregate(
            &reference,
            &json!({"original":{"aggregation":"sum","field":"n"}}),
            &filters,
            &["__metric_0".into()],
            None,
        )
        .unwrap();
    assert!(!hit);
    assert_eq!(a, vec![json!({"__metric_0":"A","original":5})]);
    let equivalent = [
        filters[1].clone(),
        json!({"id":"renamed","field":"flag","op":"in","values":[true]}),
    ];
    let (b, hit) = view
        .aggregate(
            &reference,
            &json!({"renamed":{"aggregation":"sum","field":"n","label":"Changed text"}}),
            &equivalent,
            &["__metric_0".into()],
            None,
        )
        .unwrap();
    assert!(hit);
    assert_eq!(b, vec![json!({"__metric_0":"A","renamed":5})]);
    assert_eq!(
        semantic_filters(&filters).unwrap(),
        semantic_filters(&equivalent).unwrap()
    );
    assert_eq!(
        semantic_filters(&[json!({"field":"flag","op":"in","values":[]})]).unwrap(),
        json!([])
    );
    let grouped=data.aggregate(&reference,&json!({"count":{"aggregation":"count"},"min":{"aggregation":"min","field":"n"},"max":{"aggregation":"max","field":"n"},"avg":{"aggregation":"avg","field":"n"}}),&[],&["flag".into()],None).unwrap();
    assert_eq!(
        grouped[0],
        json!({"flag":true,"count":2,"min":2,"max":3,"avg":2.5})
    );
    assert!(data
        .aggregate(
            &reference,
            &json!({"median":{"aggregation":"median","field":"n"}}),
            &[],
            &[],
            None
        )
        .is_err());
    assert!(view
        .aggregate(&reference, &json!([]), &[], &[], None)
        .is_err());
    assert_eq!(time_grain(&Value::Null, "month").unwrap(), Value::Null);
    assert_eq!(
        time_grain(&json!("2026-11-04"), "month").unwrap(),
        "2026-11"
    );
    assert_eq!(time_grain(&json!("2026-11"), "quarter").unwrap(), "2026 Q4");
    for invalid in ["2026-13-01", "2026/11/01", "November", "2026-11bad"] {
        assert!(time_grain(&json!(invalid), "month").is_err());
    }
}

// @wu-test type=behavior | scope=serialization | protects=existing Python data hashes and null/number distinctions
#[test]
fn python_json_vectors() {
    for (input, expected) in [
        ("1.0", "1.0"),
        ("-0.0", "-0.0"),
        ("1e-7", "1e-07"),
        ("1e16", "1e+16"),
        ("1.2e20", "1.2e+20"),
        ("0.0001", "0.0001"),
        ("1000000000000000.0", "1000000000000000.0"),
        ("1.2345e-8", "1.2345e-08"),
        ("1234567890123456789", "1234567890123456789"),
    ] {
        assert_eq!(
            canonical_json(&serde_json::from_str(input).unwrap()).unwrap(),
            expected
        );
    }
    let value: Value = serde_json::from_str(r#"{"乙":null,"a":[true,1,1.0],"甲":"值"}"#).unwrap();
    assert_eq!(
        canonical_json(&value).unwrap(),
        r#"{"a":[true,1,1.0],"乙":null,"甲":"值"}"#
    );
    assert_eq!(
        python_json(&value, true, true).unwrap(),
        r#"{"a": [true, 1, 1.0], "乙": null, "甲": "值"}"#
    );
}
// @wu-test type=boundary | scope=equivalent_json | protects=浏览器往返时合并了不同的大整数或 JSON 标量类型
#[test]
fn browser_number_equality_preserves_large_integer_and_hash_boundaries() {
    for (left, right, expected) in [
        ("0", "-0.0", true),
        ("1", "1.0", true),
        ("1", "1.1", false),
        ("9007199254740992", "9007199254740992.0", true),
        ("9007199254740993", "9007199254740992.0", false),
        ("18446744073709551615", "18446744073709551616.0", false),
        ("-9223372036854775808", "-9223372036854775808.0", true),
        ("true", "1", false),
        ("null", "0", false),
        (r#"{"a":[0,1]}"#, r#"{"a":[-0.0,1.0]}"#, true),
    ] {
        let left: Value = serde_json::from_str(left).unwrap();
        let right: Value = serde_json::from_str(right).unwrap();
        assert_eq!(equivalent_json(&left, &right), expected);
        assert_eq!(equivalent_json(&right, &left), expected);
        assert_ne!(json_bytes(&left).unwrap(), json_bytes(&right).unwrap());
    }
}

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
        json!([20.0, 3600.0, 180.0, 80.0, 2.6, 1.0, 1.0, 10.0, 1000.0, 100.0, 1.0, 1.0])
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
        json!([10.0, 1000.0, 100.0, null, null, 1.0, 1.0, null, null, null, null, null])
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
