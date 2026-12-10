//! SQL planning for DuckDB-backed dashboard datasets.
use super::{
    data::{semantic_filters, OptionSource},
    duck_data::{table_name, DuckData},
    error::{require, Error, Result},
};
use duckdb::{params_from_iter, types::Value as SqlValue, Connection, Row};
use serde_json::{json, Map, Value};

struct Dataset<'a> {
    table: String,
    fields: &'a Map<String, Value>,
}

impl<'a> Dataset<'a> {
    fn new(reference: &'a Value) -> Result<Self> {
        Ok(Self {
            table: table_name(reference["table"].as_str().unwrap_or_default())?,
            fields: reference["fields"]
                .as_object()
                .ok_or_else(|| invalid("Missing dataset fields"))?,
        })
    }

    fn field(&self, name: &str) -> Result<(usize, &'a str, &'a Value)> {
        self.fields
            .iter()
            .enumerate()
            .find(|(_, (field, _))| *field == name)
            .map(|(index, (name, definition))| (index, name.as_str(), definition))
            .ok_or_else(|| invalid(format!("Unknown dataset field: {name}")))
    }

    fn columns(&self, names: Option<&[String]>) -> Result<Vec<SelectedField<'a>>> {
        let names: Vec<&str> = names.map_or_else(
            || self.fields.keys().map(String::as_str).collect(),
            |names| names.iter().map(String::as_str).collect(),
        );
        require(
            !names.is_empty(),
            "Select at least one column",
            "INVALID_ARGUMENT",
        )?;
        names
            .into_iter()
            .map(|name| {
                let (index, name, definition) = self.field(name)?;
                Ok(SelectedField {
                    name,
                    index,
                    kind: definition["type"].as_str().unwrap_or_default(),
                })
            })
            .collect()
    }

    fn filters(&self, filters: &[Value], search: &str) -> Result<(String, Vec<SqlValue>)> {
        let mut clauses = Vec::new();
        let mut params = Vec::new();
        for filter in filters {
            let field = filter["field"].as_str().unwrap_or_default();
            let (index, _, definition) = self.field(field)?;
            let kind = definition["type"].as_str().unwrap_or_default();
            let value = format!("c{index}");
            let present = format!(
                "NOT list_contains(coalesce(CAST(_missing AS BIGINT[]), []::BIGINT[]), {index})"
            );
            let values = filter["values"]
                .as_array()
                .ok_or_else(|| invalid("Invalid filter values"))?;
            if values.is_empty() {
                continue;
            }
            let clause = match filter["op"].as_str() {
                Some("in") => {
                    let mut options = Vec::new();
                    for item in values {
                        if item.is_null() {
                            options.push(format!("({value} IS NULL AND {present})"));
                        } else {
                            options.push(comparison(index, kind, "=", item, &mut params)?);
                        }
                    }
                    options.join(" OR ")
                }
                Some("range") if values.len() == 2 => {
                    let start = comparison(index, kind, ">=", &values[0], &mut params)?;
                    let end = comparison(index, kind, "<=", &values[1], &mut params)?;
                    format!("{start} AND {end}")
                }
                Some("contains") => {
                    params.push(SqlValue::Text(scalar_text(&values[0])));
                    format!(
                        "contains(lower(coalesce({}, '')), lower(?))",
                        text_column(index, kind)
                    )
                }
                _ => return Err(invalid("Invalid filter operation")),
            };
            clauses.push(format!("({clause})"));
        }
        if !search.is_empty() {
            let fields = self
                .fields
                .iter()
                .enumerate()
                .filter(|(_, (key, _))| !key.starts_with("raw") && !key.starts_with('_'));
            let clauses_for_search: Vec<_> = fields.map(|(index, (_, definition))| {
                params.push(SqlValue::Text(search.to_owned()));
                format!(
                    "(contains(lower(coalesce({}, 'null')), lower(?)) AND NOT list_contains(coalesce(CAST(_missing AS BIGINT[]), []::BIGINT[]), {index}))",
                    text_column(index, definition["type"].as_str().unwrap_or_default())
                )
            }).collect();
            clauses.push(if clauses_for_search.is_empty() {
                "FALSE".into()
            } else {
                format!("({})", clauses_for_search.join(" OR "))
            });
        }
        let sql = if clauses.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", clauses.join(" AND "))
        };
        Ok((sql, params))
    }

    fn sort(&self, sort: &[Value]) -> Result<String> {
        let mut columns = Vec::new();
        for item in sort {
            let name = item["field"].as_str().unwrap_or_default();
            let (index, _, definition) = self.field(name)?;
            let (direction, nulls) = match item["direction"].as_str().unwrap_or("asc") {
                "asc" => ("ASC", "FIRST"),
                "desc" => ("DESC", "LAST"),
                _ => return Err(invalid("Invalid sort direction")),
            };
            match definition["type"].as_str() {
                Some("string") => {
                    let mut letters = name.chars();
                    let raw = letters
                        .next()
                        .map(|first| format!("raw{}{}", first.to_uppercase(), letters.as_str()));
                    if let Some((raw, _, _)) = raw
                        .as_ref()
                        .and_then(|raw| self.field(raw).ok())
                        .filter(|(_, _, field)| field["type"] == "number")
                    {
                        columns.push(format!(
                            "c{raw} {direction} NULLS {nulls}, i{raw} {direction} NULLS {nulls}"
                        ));
                    } else {
                        let numeric = format!("try_cast(nullif(regexp_extract(regexp_replace(c{index}, '[^0-9.-]', '', 'g'), '^-?(?:[0-9]+[.]?[0-9]*|[.][0-9]+)'), '') AS DOUBLE)");
                        columns.push(format!("{numeric} {direction} NULLS LAST, CASE WHEN {numeric} IS NULL THEN c{index} END {direction} NULLS {nulls}"));
                    }
                }
                Some("number") => columns.push(format!(
                    "c{index} {direction} NULLS {nulls}, i{index} {direction} NULLS {nulls}"
                )),
                _ => columns.push(format!("c{index} {direction} NULLS {nulls}")),
            }
        }
        columns.push("_ordinal".into());
        Ok(format!(" ORDER BY {}", columns.join(", ")))
    }

    fn numeric_field(&self, metric: &Value, key: &str) -> Result<String> {
        let (index, _, definition) = self.field(metric[key].as_str().unwrap_or_default())?;
        require(
            definition["type"] == "number",
            "Aggregation requires a numeric field",
            "INVALID_ARGUMENT",
        )?;
        Ok(format!("c{index}"))
    }
}

struct SelectedField<'a> {
    name: &'a str,
    index: usize,
    kind: &'a str,
}

impl SelectedField<'_> {
    fn sql(&self) -> String {
        if self.kind == "number" {
            format!("c{0}, i{0}", self.index)
        } else {
            format!("c{}", self.index)
        }
    }
}

fn select_rows(
    db: &Connection,
    source: &str,
    columns: &[SelectedField<'_>],
    params: &[SqlValue],
    mut visit: impl FnMut(Value) -> Result<()>,
) -> Result<()> {
    let selected = columns
        .iter()
        .map(SelectedField::sql)
        .collect::<Vec<_>>()
        .join(", ");
    let mut statement = db.prepare(&format!("SELECT _missing, {selected} FROM {source}"))?;
    let mut rows = statement.query(params_from_iter(params.iter()))?;
    while let Some(row) = rows.next()? {
        visit(selected_row(row, columns)?)?;
    }
    Ok(())
}

fn comparison(
    index: usize,
    kind: &str,
    op: &str,
    item: &Value,
    params: &mut Vec<SqlValue>,
) -> Result<String> {
    if kind == "number" {
        let number = item
            .as_f64()
            .ok_or_else(|| invalid("Expected a numeric filter value"))?;
        if let Some(integer) = item.as_i64() {
            params.extend([SqlValue::BigInt(integer), SqlValue::Double(number)]);
            return Ok(format!(
                "CASE WHEN i{index} IS NOT NULL THEN i{index} {op} ? ELSE c{index} {op} ? END"
            ));
        }
        params.push(SqlValue::Double(number));
    } else if kind == "boolean" {
        params.push(SqlValue::Boolean(
            item.as_bool()
                .ok_or_else(|| invalid("Expected a boolean filter value"))?,
        ));
    } else {
        params.push(SqlValue::Text(
            item.as_str()
                .ok_or_else(|| invalid("Expected a text filter value"))?
                .to_owned(),
        ));
    }
    Ok(format!("c{index} {op} ?"))
}

fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(value) => value.to_owned(),
        Value::Null => String::new(),
        _ => value.to_string(),
    }
}

fn text_column(index: usize, kind: &str) -> String {
    if kind == "number" {
        format!("coalesce(CAST(i{index} AS VARCHAR), CAST(c{index} AS VARCHAR))")
    } else {
        format!("CAST(c{index} AS VARCHAR)")
    }
}

fn selected_row(row: &Row<'_>, columns: &[SelectedField<'_>]) -> Result<Value> {
    let missing = row.get::<_, Option<String>>(0)?;
    let missing: Vec<usize> = missing
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    let mut position = 1;
    let mut result = Map::new();
    for field in columns {
        let value = match field.kind {
            "number" => {
                let exact: Option<i64> = row.get(position + 1)?;
                let value = match exact {
                    Some(number) => json!(number),
                    None => json!(row.get::<_, Option<f64>>(position)?),
                };
                position += 2;
                value
            }
            "boolean" => {
                let value = json!(row.get::<_, Option<bool>>(position)?);
                position += 1;
                value
            }
            _ => {
                let value = json!(row.get::<_, Option<String>>(position)?);
                position += 1;
                value
            }
        };
        if !missing.contains(&field.index) {
            result.insert(field.name.to_owned(), value);
        }
    }
    Ok(Value::Object(result))
}

impl DuckData {
    pub(super) fn option_page(
        &self,
        sources: &[OptionSource],
        field: &str,
        search: &str,
        offset: u64,
        limit: usize,
        filter: &Value,
    ) -> Result<Value> {
        let mut selects = Vec::new();
        let mut seen = std::collections::HashSet::new();
        let mut kind = "";
        let mut params = Vec::new();
        for (reference, filters) in sources {
            let dataset = Dataset::new(reference)?;
            if !seen.insert((dataset.table.clone(), semantic_filters(filters)?)) {
                continue;
            }
            let (index, _, definition) = dataset.field(field)?;
            kind = definition["type"].as_str().unwrap_or_default();
            let integer = if kind == "number" {
                format!("i{index}")
            } else {
                "NULL::BIGINT".into()
            };
            let (scope, bound) = dataset.filters(filters, "")?;
            params.extend(bound);
            selects.push(format!(
                "SELECT c{index} AS value, {integer} AS exact FROM {}{scope}",
                dataset.table
            ));
        }
        if selects.is_empty() {
            return Ok(json!({"values":[],"totalValues":0,"offset":offset,"hasMore":false}));
        }
        let mut conditions = Vec::new();
        if !search.is_empty() {
            conditions.push("contains(lower(coalesce(CAST(exact AS VARCHAR), CAST(value AS VARCHAR), 'null')), lower(?))".into());
            params.push(SqlValue::Text(search.to_owned()));
        }
        for value in filter["hiddenOptions"].as_array().into_iter().flatten() {
            let condition = option_match(kind, value, &mut params)?;
            conditions.push(format!("NOT ({condition})"));
        }
        let selection = if conditions.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", conditions.join(" AND "))
        };
        let source_parameters = params.len();
        let sort = if let Some(values) = filter["optionOrder"]
            .as_array()
            .filter(|values| !values.is_empty())
        {
            let order = values
                .iter()
                .enumerate()
                .map(|(index, value)| {
                    Ok(format!(
                        "WHEN {} THEN {index}",
                        option_match(kind, value, &mut params)?
                    ))
                })
                .collect::<Result<Vec<_>>>()?;
            format!("CASE {} ELSE {} END, ", order.join(" "), values.len())
        } else {
            String::new()
        };
        self.read(|db| {
            let source = format!("SELECT DISTINCT value, exact FROM ({}) AS candidates{selection}", selects.join(" UNION ALL "));
            params.extend([SqlValue::BigInt(limit as i64), SqlValue::BigInt(offset as i64)]);
            let mut statement = db.prepare(&format!(
                "SELECT value, exact, COUNT(*) OVER() FROM ({source}) AS options ORDER BY {sort}value NULLS FIRST, exact NULLS FIRST LIMIT ? OFFSET ?"
            ))?;
            let mut rows = statement.query(params_from_iter(params.iter()))?;
            let mut values = Vec::new();
            let mut total = 0_u64;
            while let Some(row) = rows.next()? {
                total = row.get(2)?;
                values.push(match kind {
                    "number" => match row.get::<_, Option<i64>>(1)? {
                        Some(exact) => json!(exact),
                        None => json!(row.get::<_, Option<f64>>(0)?),
                    },
                    "boolean" => json!(row.get::<_, Option<bool>>(0)?),
                    _ => json!(row.get::<_, Option<String>>(0)?),
                });
            }
            drop(rows);
            if values.is_empty() && offset > 0 {
                total = db.query_row(&format!("SELECT COUNT(*) FROM ({source}) AS options"), params_from_iter(params[..source_parameters].iter()), |row| row.get(0))?;
            }
            Ok(json!({"hasMore":offset + (values.len() as u64) < total,"values":values,"totalValues":total,"offset":offset}))
        })
    }

    pub fn has_matching_rows(&self, reference: &Value, filters: &[Value]) -> Result<bool> {
        let dataset = Dataset::new(reference)?;
        let (filter, params) = dataset.filters(filters, "")?;
        self.read(|db| {
            Ok(db.query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {}{filter})", dataset.table),
                params_from_iter(params.iter()),
                |row| row.get(0),
            )?)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn rows(
        &self,
        reference: &Value,
        filters: &[Value],
        columns: Option<&[String]>,
        sort: &[Value],
        offset: u64,
        limit: usize,
        search: &str,
    ) -> Result<Value> {
        require(
            (1..=super::data::MAX_RESULT_ROWS).contains(&limit) && offset <= i64::MAX as u64,
            "Invalid row pagination",
            "INVALID_ARGUMENT",
        )?;
        let started = std::time::Instant::now();
        let dataset = Dataset::new(reference)?;
        let (filter, params) = dataset.filters(filters, search)?;
        self.read_page(
            &dataset,
            &dataset.table,
            filter,
            params,
            reference["rowCount"].as_u64(),
            columns,
            sort,
            offset,
            limit,
            started,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn read_page(
        &self,
        dataset: &Dataset<'_>,
        table: &str,
        filter: String,
        mut params: Vec<SqlValue>,
        known_total: Option<u64>,
        columns: Option<&[String]>,
        sort: &[Value],
        offset: u64,
        limit: usize,
        started: std::time::Instant,
    ) -> Result<Value> {
        let columns = dataset.columns(columns)?;
        let order = dataset.sort(sort)?;
        self.read(|db| {
            let total = if let Some(total) = known_total.filter(|_| filter.is_empty()) {
                total
            } else {
                db.query_row(
                    &format!("SELECT COUNT(*) FROM {table}{filter}"),
                    params_from_iter(params.iter()),
                    |row| row.get::<_, u64>(0),
                )?
            };
            params.extend([SqlValue::BigInt(limit as i64), SqlValue::BigInt(offset as i64)]);
            let mut output = Vec::new();
            select_rows(db, &format!("{table}{filter}{order} LIMIT ? OFFSET ?"), &columns, &params, |row| {
                output.push(row);
                Ok(())
            })?;
            Ok(json!({"rows":output,"totalRows":total,"durationMs":started.elapsed().as_secs_f64()*1000.0}))
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn grouped_rows(
        &self,
        reference: &Value,
        filters: &[Value],
        columns: Option<&[String]>,
        sort: &[Value],
        offset: u64,
        limit: usize,
        search: &str,
        groups: &[String],
        sums: &[String],
        calculated: Option<&Value>,
    ) -> Result<Value> {
        require(
            (1..=super::data::MAX_RESULT_ROWS).contains(&limit) && offset <= i64::MAX as u64,
            "Invalid row pagination",
            "INVALID_ARGUMENT",
        )?;
        let started = std::time::Instant::now();
        let dataset = Dataset::new(reference)?;
        let (table, mut params) = grouped_table(&dataset, filters, groups, sums, calculated)?;
        let (filter, search_params) = dataset.filters(&[], search)?;
        params.extend(search_params);
        self.read_page(
            &dataset, &table, filter, params, None, columns, sort, offset, limit, started,
        )
    }

    pub fn for_each_row(
        &self,
        reference: &Value,
        filters: &[Value],
        columns: Option<&[String]>,
        sort: &[Value],
        search: &str,
        visit: impl FnMut(Value) -> Result<()>,
    ) -> Result<()> {
        let dataset = Dataset::new(reference)?;
        let (filter, params) = dataset.filters(filters, search)?;
        self.read_rows(
            &dataset,
            &dataset.table,
            filter,
            params,
            columns,
            sort,
            visit,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn for_each_grouped_row(
        &self,
        reference: &Value,
        filters: &[Value],
        columns: Option<&[String]>,
        sort: &[Value],
        search: &str,
        groups: &[String],
        sums: &[String],
        calculated: Option<&Value>,
        visit: impl FnMut(Value) -> Result<()>,
    ) -> Result<()> {
        let dataset = Dataset::new(reference)?;
        let (table, mut params) = grouped_table(&dataset, filters, groups, sums, calculated)?;
        let (filter, search_params) = dataset.filters(&[], search)?;
        params.extend(search_params);
        self.read_rows(&dataset, &table, filter, params, columns, sort, visit)
    }

    #[allow(clippy::too_many_arguments)]
    fn read_rows(
        &self,
        dataset: &Dataset<'_>,
        table: &str,
        filter: String,
        params: Vec<SqlValue>,
        columns: Option<&[String]>,
        sort: &[Value],
        visit: impl FnMut(Value) -> Result<()>,
    ) -> Result<()> {
        let columns = dataset.columns(columns)?;
        let order = dataset.sort(sort)?;
        self.read(|db| {
            select_rows(
                db,
                &format!("{table}{filter}{order}"),
                &columns,
                &params,
                visit,
            )
        })
    }

    pub fn aggregate(
        &self,
        reference: &Value,
        metrics: &Value,
        filters: &[Value],
        groups: &[String],
        grain: Option<&str>,
    ) -> Result<Vec<Value>> {
        let dataset = Dataset::new(reference)?;
        let metrics = metrics
            .as_object()
            .ok_or_else(|| invalid("Missing metric definitions"))?;
        require(
            !groups.iter().any(|group| metrics.contains_key(group))
                && (!groups.is_empty() || !metrics.is_empty()),
            "Invalid aggregation fields",
            "INVALID_ARGUMENT",
        )?;
        let mut group_columns = groups
            .iter()
            .map(|name| {
                let (index, _, definition) = dataset.field(name)?;
                Ok((
                    format!("c{index}"),
                    definition["type"].as_str().unwrap_or_default(),
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        if let Some(grain) = grain {
            require(
                group_columns.len() == 1
                    && group_columns[0].1 == "date"
                    && matches!(grain, "month" | "quarter"),
                "Time grouping requires one ISO date field and month or quarter",
                "INVALID_ARGUMENT",
            )?;
            let column = &group_columns[0].0;
            group_columns[0].0 = if grain == "month" {
                format!("substring({column},1,7)")
            } else {
                format!("substring({column},1,4) || ' Q' || CAST(quarter(CAST(substring({column},1,7) || '-01' AS DATE)) AS VARCHAR)")
            };
        }
        let (mut filter, params) = dataset.filters(filters, "")?;
        let group_count = groups.len();
        let grouped = |keys: &[String]| {
            if keys.is_empty() {
                String::new()
            } else {
                format!(" GROUP BY {}", keys.join(", "))
            }
        };
        let keys: Vec<_> = group_columns.iter().map(|(expr, _)| expr.clone()).collect();
        let entity_ratios = metrics
            .values()
            .any(|metric| metric["aggregation"] == "entity_ratio");
        let sql = if entity_ratios {
            let entity = metrics.values().next().unwrap()["entityField"]
                .as_str()
                .unwrap_or_default();
            require(
                metrics.values().all(|metric| {
                    metric["aggregation"] == "entity_ratio" && metric["entityField"] == entity
                }),
                "Entity ratios must share one entity field",
                "INVALID_ARGUMENT",
            )?;
            let entity = format!("c{}", dataset.field(entity)?.0);
            filter.push_str(if filter.is_empty() {
                " WHERE "
            } else {
                " AND "
            });
            filter.push_str(&format!("{entity} IS NOT NULL"));
            let aliases: Vec<_> = (0..group_count).map(|index| format!("g{index}")).collect();
            let mut inner: Vec<_> = keys
                .iter()
                .zip(&aliases)
                .map(|(key, alias)| format!("{key} AS {alias}"))
                .collect();
            let mut outer = aliases.clone();
            for (index, metric) in metrics.values().enumerate() {
                let numerator = dataset.numeric_field(metric, "numerator")?;
                let denominator = dataset.numeric_field(metric, "denominator")?;
                inner.extend([
                    format!("SUM({numerator}) AS n{index}"),
                    format!("SUM({denominator}) AS d{index}"),
                ]);
                outer.push(format!("COUNT(*) FILTER (WHERE n{index} > 0) * 1.0 / NULLIF(COUNT(*) FILTER (WHERE d{index} > 0),0)"));
            }
            inner.push("MIN(_ordinal) AS first_row".into());
            let mut inner_keys = keys.clone();
            inner_keys.push(entity);
            format!(
                "SELECT {} FROM (SELECT {} FROM {}{filter}{}){} ORDER BY MIN(first_row)",
                outer.join(", "),
                inner.join(", "),
                dataset.table,
                grouped(&inner_keys),
                grouped(&aliases)
            )
        } else {
            let mut selected = keys.clone();
            for metric in metrics.values() {
                let operation = metric["aggregation"].as_str().unwrap_or_default();
                selected.push(match operation {
                    "count" => "COUNT(*)".into(),
                    "unique" => {
                        let (index, _, _) = dataset.field(metric["field"].as_str().unwrap_or_default())?;
                        let column = format!("c{index}");
                        format!("CASE WHEN COUNT(DISTINCT {column})=1 AND COUNT({column})=COUNT(*) THEN MIN({column}) END")
                    }
                    "ratio" => {
                        let numerator = dataset.numeric_field(metric, "numerator")?;
                        let denominator = dataset.numeric_field(metric, "denominator")?;
                        format!("SUM({numerator}) / NULLIF(SUM({denominator}),0)")
                    }
                    "sum" | "avg" | "min" | "max" => format!("{operation}({})", dataset.numeric_field(metric, "field")?),
                    _ => return Err(invalid("Unsupported metric aggregation")),
                });
            }
            let order = if keys.is_empty() {
                ""
            } else {
                " ORDER BY MIN(_ordinal)"
            };
            format!(
                "SELECT {} FROM {}{filter}{}{order}",
                selected.join(", "),
                dataset.table,
                grouped(&keys)
            )
        };
        self.read(|db| {
            let mut statement = db.prepare(&sql)?;
            let mut rows = statement.query(params_from_iter(params.iter()))?;
            let mut output = Vec::new();
            while let Some(row) = rows.next()? {
                require(
                    output.len() < super::data::MAX_RESULT_ROWS,
                    "Aggregate result exceeds row limit",
                    "RESULT_TOO_LARGE",
                )?;
                let mut record = Map::new();
                for (index, key) in groups.iter().chain(metrics.keys()).enumerate() {
                    let value = match row.get_ref(index)? {
                        duckdb::types::ValueRef::Null => Value::Null,
                        duckdb::types::ValueRef::Boolean(value) => json!(value),
                        duckdb::types::ValueRef::BigInt(value) => json!(value),
                        duckdb::types::ValueRef::Double(value) => json!(value),
                        duckdb::types::ValueRef::Text(value) => {
                            json!(std::str::from_utf8(value)
                                .map_err(|error| invalid(error.to_string()))?)
                        }
                        _ => return Err(invalid("Unsupported aggregation result type")),
                    };
                    record.insert(key.clone(), value);
                }
                output.push(Value::Object(record));
            }
            Ok(output)
        })
    }
}

fn option_match(kind: &str, value: &Value, params: &mut Vec<SqlValue>) -> Result<String> {
    if value.is_null() {
        return Ok("value IS NULL".into());
    }
    let expression = match kind {
        "number" if value.is_i64() => {
            params.extend([
                SqlValue::BigInt(value.as_i64().unwrap()),
                SqlValue::Double(value.as_f64().unwrap()),
            ]);
            return Ok("CASE WHEN exact IS NOT NULL THEN exact IS NOT DISTINCT FROM ? ELSE value IS NOT DISTINCT FROM ? END".into());
        }
        "number" => SqlValue::Double(
            value
                .as_f64()
                .ok_or_else(|| invalid("Expected a numeric option"))?,
        ),
        "boolean" => SqlValue::Boolean(
            value
                .as_bool()
                .ok_or_else(|| invalid("Expected a boolean option"))?,
        ),
        _ => SqlValue::Text(
            value
                .as_str()
                .ok_or_else(|| invalid("Expected a text option"))?
                .to_owned(),
        ),
    };
    params.push(expression);
    Ok("value IS NOT DISTINCT FROM ?".into())
}

fn grouped_table(
    dataset: &Dataset<'_>,
    filters: &[Value],
    groups: &[String],
    sums: &[String],
    calculated: Option<&Value>,
) -> Result<(String, Vec<SqlValue>)> {
    require(
        !groups.is_empty() && !groups.iter().any(|key| sums.contains(key)),
        "Invalid table grouping",
        "INVALID_ARGUMENT",
    )?;
    for key in groups.iter().chain(sums) {
        let (_, _, definition) = dataset.field(key)?;
        require(
            !sums.contains(key) || definition["type"] == "number",
            "Table sums require numeric fields",
            "INVALID_ARGUMENT",
        )?;
    }
    let (filter, params) = dataset.filters(filters, "")?;
    let mut keys = Vec::new();
    let mut selected = vec![
        "MIN(_ordinal) AS _ordinal".into(),
        "NULL::VARCHAR AS _missing".into(),
    ];
    for (index, (key, definition)) in dataset.fields.iter().enumerate() {
        let column = format!("c{index}");
        let stored_integer = format!("i{index}");
        let (expression, exact) = if let Some(spec) = calculated.and_then(|value| value.get(key)) {
            let (n, _, _) = dataset.field(spec["numerator"].as_str().unwrap_or_default())?;
            let (d, _, _) = dataset.field(spec["denominator"].as_str().unwrap_or_default())?;
            (
                format!("CASE WHEN SUM(c{d}) > 0 THEN SUM(c{n}) / SUM(c{d}) END"),
                "NULL::BIGINT".into(),
            )
        } else if groups.contains(key) {
            keys.push(column.clone());
            (
                column.clone(),
                format!("FIRST({stored_integer} ORDER BY _ordinal)"),
            )
        } else if sums.contains(key) {
            (format!("SUM({column})"), format!("CASE WHEN COUNT({column}) = COUNT({stored_integer}) THEN TRY_CAST(SUM({stored_integer}) AS BIGINT) END"))
        } else {
            let ty = match definition["type"].as_str() {
                Some("number") => "DOUBLE",
                Some("boolean") => "BOOLEAN",
                _ => "VARCHAR",
            };
            (format!("NULL::{ty}"), "NULL::BIGINT".into())
        };
        selected.push(format!("{expression} AS {column}"));
        if definition["type"] == "number" {
            selected.push(format!("{exact} AS {stored_integer}"));
        }
    }
    let table = format!(
        "(SELECT {} FROM {}{filter} GROUP BY {}) AS grouped",
        selected.join(", "),
        dataset.table,
        keys.join(", ")
    );
    Ok((table, params))
}

fn invalid(message: impl Into<String>) -> Error {
    Error::new("INVALID_ARGUMENT", message)
}
