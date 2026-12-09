use charts_design_core::runtime::data::LocalData;
use charts_design_core::runtime::duck_data::{table_name, DuckData};
use serde_json::json;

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
