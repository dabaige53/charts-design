use super::*;

// @wu-test type=integration | scope=live_data::duckdb | protects=live queries return stale rows or leave transient data registered
#[test]
fn fixed_duckdb_source_sql_reads_fresh_values() {
    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("source.duckdb");
    let data = LocalData::new_query_store(&directory.path().join("reader")).unwrap();
    let connection = duckdb::Connection::open(&source).unwrap();
    connection
        .execute_batch("CREATE TABLE inventory (amount BIGINT); INSERT INTO inventory VALUES (8)")
        .unwrap();
    drop(connection);
    let fields = json!({"amount":{"type":"number"}});
    let sql = "SELECT amount FROM inventory";
    for amount in [8, 13] {
        let reference = duckdb(&data, &source, sql, &fields).unwrap();
        assert_eq!(
            data.all_rows(&reference).unwrap(),
            vec![json!({"amount":amount})]
        );
        data.discard_live_rows(&reference).unwrap();
        assert!(data
            .describe(reference["version"].as_str().unwrap())
            .is_err());
        let connection = duckdb::Connection::open(&source).unwrap();
        connection
            .execute("UPDATE inventory SET amount=13", [])
            .unwrap();
    }
}
