//! Computes each visible level from the filtered dataset and shapes it for the grid.
use super::{
    data::{self, LocalData, MAX_RESULT_ROWS},
    error::{require, Error, Result},
    model, view,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::Write,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pivot {
    rows: Vec<String>,
    column: String,
    #[serde(default)]
    subtotals: Vec<String>,
    #[serde(default = "show_total")]
    grand_total: bool,
    comparison: Option<Comparison>,
    #[serde(default)]
    calculations: Vec<Calculation>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Comparison {
    current: Value,
    baseline: Value,
    metric: String,
    label: String,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Difference,
    Growth,
    ShareOfParent,
    ShareOfTotal,
}

impl Operation {
    fn compares_columns(self) -> bool {
        matches!(self, Self::Difference | Self::Growth)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Calculation {
    id: Option<String>,
    operation: Operation,
    metric: String,
    label: String,
    current: Option<Value>,
    baseline: Option<Value>,
}

impl Pivot {
    fn calculations(&self) -> impl Iterator<Item = CalculationRef<'_>> {
        self.comparison
            .iter()
            .map(|c| CalculationRef {
                id: None,
                operation: Operation::Difference,
                metric: &c.metric,
                label: &c.label,
                current: Some(&c.current),
                baseline: Some(&c.baseline),
            })
            .chain(self.calculations.iter().map(|c| CalculationRef {
                id: c.id.as_deref(),
                operation: c.operation,
                metric: &c.metric,
                label: &c.label,
                current: c.current.as_ref(),
                baseline: c.baseline.as_ref(),
            }))
    }
}

struct CalculationRef<'a> {
    id: Option<&'a str>,
    operation: Operation,
    metric: &'a str,
    label: &'a str,
    current: Option<&'a Value>,
    baseline: Option<&'a Value>,
}

struct CalculatedColumn<'a> {
    id: Value,
    operation: Operation,
    metric: &'a str,
    label: &'a str,
    baseline: Option<String>,
}

fn show_total() -> bool {
    true
}

pub(super) fn declaration() -> Value {
    json!({
        "kind":"pivot", "label":"透视表",
        "description":"Generate columns from one dataset field and aggregate measures at each selected row level after filtering. Subtotals and grand totals use the metric definitions.",
        "example":{
            "kind":"pivot","title":"分区销售对比","datasetId":"sales",
            "measures":["tickets","revenue","ticket-price"],
            "pivot":{
                "rows":["route","region"],"column":"period","subtotals":["route"],"grandTotal":true,
                "calculations":[
                    {"id":"price-gap","operation":"difference","current":"本期","baseline":"对比期","metric":"ticket-price","label":"票价对比"},
                    {"id":"revenue-growth","operation":"growth","current":"本期","baseline":"对比期","metric":"revenue","label":"收入增长率"}
                ]
            }
        }
    })
}

fn parse(component: &Value) -> Result<Pivot> {
    serde_json::from_value(component["pivot"].clone()).map_err(|e| {
        Error::new(
            "INVALID_DOCUMENT",
            format!("Invalid pivot configuration: {e}"),
        )
    })
}

pub(super) fn validate(
    component: &Value,
    dataset: &Value,
    metrics: &Map<String, Value>,
) -> Result<()> {
    let pivot = parse(component)?;
    let measures = component["measures"]
        .as_array()
        .filter(|ids| !ids.is_empty())
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Pivot measures are required"))?;
    let dimensions = pivot.rows.iter().chain(std::iter::once(&pivot.column));
    let dimension_set: HashSet<_> = dimensions.clone().collect();
    require(
        !pivot.rows.is_empty() && dimension_set.len() == pivot.rows.len() + 1,
        "Pivot row dimensions and column dimension must be distinct",
        "INVALID_DOCUMENT",
    )?;
    for dimension in dimensions {
        model::field(dataset, &json!(dimension), false)?;
    }
    let mut ids = HashSet::new();
    for id in measures {
        let id = id.as_str().unwrap_or("");
        require(
            ids.insert(id)
                && !dimension_set.iter().any(|field| field.as_str() == id)
                && metrics.get(id).is_some_and(|m| {
                    m["datasetId"] == component["datasetId"]
                        && ["sum", "avg", "min", "max", "count", "ratio", "unique"]
                            .contains(&m["aggregation"].as_str().unwrap_or(""))
                }),
            "Pivot measures must be distinct supported metrics from the bound dataset",
            "INVALID_DOCUMENT",
        )?;
    }
    let mut subtotals = HashSet::new();
    require(
        pivot.subtotals.iter().all(|field| {
            subtotals.insert(field) && pivot.rows[..pivot.rows.len() - 1].contains(field)
        }),
        "Pivot subtotals must reference distinct non-leaf row dimensions",
        "INVALID_DOCUMENT",
    )?;
    let mut calculation_ids = HashSet::new();
    for calculation in &pivot.calculations {
        let id = calculation.id.as_deref().unwrap_or("");
        model::check_identifier(id)?;
        require(
            calculation_ids.insert(id),
            "Duplicate pivot calculation id",
            "INVALID_DOCUMENT",
        )?;
    }
    let field_type = dataset["fields"][&pivot.column]["type"]
        .as_str()
        .unwrap_or("");
    let valid_value = |value: &Value| match field_type {
        "boolean" => value.is_boolean(),
        "number" => value.is_number(),
        _ => value.is_string(),
    };
    for calculation in pivot.calculations() {
        require(
            ids.contains(calculation.metric)
                && !calculation.label.trim().is_empty()
                && calculation.label.chars().count() <= 240,
            "Pivot calculation needs a selected metric and a label",
            "INVALID_DOCUMENT",
        )?;
        if calculation.operation.compares_columns() {
            require(
                calculation
                    .current
                    .zip(calculation.baseline)
                    .is_some_and(|(current, baseline)| {
                        valid_value(current)
                            && valid_value(baseline)
                            && coordinate_key(current) != coordinate_key(baseline)
                    }),
                "Pivot comparison needs distinct column values of the field type",
                "INVALID_DOCUMENT",
            )?;
        } else {
            require(
                calculation.current.is_none()
                    && calculation.baseline.is_none()
                    && matches!(
                        metrics[calculation.metric]["aggregation"].as_str(),
                        Some("sum" | "count")
                    ),
                "Pivot shares require a sum or count metric and use the current column group",
                "INVALID_DOCUMENT",
            )?;
        }
    }
    Ok(())
}

struct Row {
    labels: Vec<Value>,
    periods: HashMap<String, Value>,
}

pub(super) fn compute(
    data: &LocalData,
    reference: &Value,
    manifest: &Value,
    component: &Value,
    filters: &[Value],
) -> Result<Value> {
    let pivot = parse(component)?;
    let ids = component["measures"].as_array().unwrap();
    let metrics: Map<_, _> = ids
        .iter()
        .map(|id| {
            let id = id.as_str().unwrap();
            (id.to_owned(), manifest["metrics"][id].clone())
        })
        .collect();
    let fields = &manifest["datasets"][component["datasetId"].as_str().unwrap()]["fields"];
    let dimensions: Vec<_> = pivot
        .rows
        .iter()
        .map(|id| json!({"id":id, "label":fields[id]["label"].as_str().unwrap_or(id)}))
        .collect();

    let mut visible_levels = HashSet::from([pivot.rows.len()]);
    for (index, field) in pivot.rows.iter().enumerate() {
        if pivot.subtotals.contains(field) {
            visible_levels.insert(index + 1);
        }
    }
    if pivot.grand_total {
        visible_levels.insert(0);
    }
    let mut levels = visible_levels.clone();
    for calculation in pivot.calculations() {
        match calculation.operation {
            Operation::ShareOfParent => {
                levels.extend(visible_levels.iter().map(|depth| depth.saturating_sub(1)))
            }
            Operation::ShareOfTotal => {
                levels.insert(0);
            }
            _ => {}
        }
    }
    let mut levels: Vec<_> = levels.into_iter().collect();
    levels.sort_unstable_by(|a, b| b.cmp(a));
    let mut rows = BTreeMap::<Vec<String>, Row>::new();
    let mut columns = BTreeMap::<String, Value>::new();
    for depth in levels {
        let mut groups = pivot.rows[..depth].to_vec();
        groups.push(pivot.column.clone());
        for record in data.aggregate(reference, &json!(metrics), filters, &groups, None)? {
            let path: Vec<_> = groups[..depth]
                .iter()
                .map(|field| record[field].clone())
                .collect();
            let period = &record[&pivot.column];
            let column = coordinate_key(period);
            columns
                .entry(column.clone())
                .or_insert_with(|| period.clone());
            rows.entry(path.iter().map(coordinate_key).collect())
                .or_insert_with(|| Row {
                    labels: path,
                    periods: HashMap::new(),
                })
                .periods
                .insert(column, record);
        }
    }
    let mut prioritized = Vec::new();
    for calculation in pivot.calculations() {
        for value in [calculation.current, calculation.baseline]
            .into_iter()
            .flatten()
        {
            let key = coordinate_key(value);
            columns.entry(key.clone()).or_insert_with(|| value.clone());
            if !prioritized.contains(&key) {
                prioritized.push(key);
            }
        }
    }
    let mut columns: Vec<_> = columns.into_iter().collect();
    columns.sort_by_key(|(key, _)| {
        prioritized
            .iter()
            .position(|id| id == key)
            .unwrap_or(prioritized.len())
    });
    let columns: Vec<_> = columns
        .into_iter()
        .map(|(key, label)| {
            let calculations = pivot
                .calculations()
                .filter(|c| c.current.is_none_or(|value| coordinate_key(value) == key))
                .map(|c| CalculatedColumn {
                    id: c.id.map_or_else(
                        || json!([key, c.metric, "difference"]),
                        |id| json!([key, id, "calculation"]),
                    ),
                    operation: c.operation,
                    metric: c.metric,
                    label: c.label,
                    baseline: c.baseline.map(coordinate_key),
                })
                .collect::<Vec<_>>();
            (key, label, calculations)
        })
        .collect();
    let cells = columns
        .iter()
        .map(|(_, _, calculations)| ids.len() + calculations.len())
        .sum::<usize>();
    let mut result_rows: Vec<_> = rows
        .iter()
        .filter(|(path, _)| visible_levels.contains(&path.len()))
        .collect();
    require(
        result_rows.len().max(1).saturating_mul(cells) <= MAX_RESULT_ROWS,
        "Pivot exceeds the result size limit; narrow the filters",
        "RESULT_TOO_LARGE",
    )?;
    let column_groups: Vec<_> = columns
        .iter()
        .map(|(key, label, calculations)| {
            let mut headers: Vec<_> = ids
                .iter()
                .map(|id| {
                    let id = id.as_str().unwrap();
                    json!({"id":json!([key,id]).to_string(), "label":metrics[id]["label"]})
                })
                .collect();
            headers.extend(
                calculations
                    .iter()
                    .map(|c| json!({"id":c.id.to_string(),"label":c.label})),
            );
            json!({"id":key,"label":label,"columns":headers})
        })
        .collect();

    result_rows.sort_by(|(a, _), (b, _)| {
        a.iter()
            .zip(b.iter())
            .find_map(|(x, y)| (x != y).then(|| x.cmp(y)))
            .unwrap_or_else(|| b.len().cmp(&a.len()))
    });
    let result_rows = result_rows.into_iter().map(|(path, row)| -> Result<Value> {
        let mut values = Vec::with_capacity(cells);
        let mut display = Vec::with_capacity(cells);
        for (key, _, calculations) in &columns {
            for id in ids {
                let id = id.as_str().unwrap();
                let value = row.periods.get(key).map_or(&Value::Null, |record| &record[id]);
                values.push(value.clone());
                display.push(view::formatted(value, &metrics[id], false)?);
            }
            for c in calculations {
                let read = |row: &Row, key: &str| row.periods.get(key).and_then(|r| r[c.metric].as_f64());
                let current = read(row, key);
                let denominator = match c.operation {
                    Operation::Difference | Operation::Growth => read(row, c.baseline.as_deref().unwrap()),
                    Operation::ShareOfParent | Operation::ShareOfTotal => {
                        let depth = if c.operation == Operation::ShareOfParent {
                            path.len().saturating_sub(1)
                        } else { 0 };
                        rows.get(&path[..depth]).and_then(|parent| read(parent, key))
                    }
                };
                let value = current.zip(denominator).and_then(|(a, b)| match c.operation {
                    Operation::Difference => Some(a - b),
                    _ if b == 0.0 => None,
                    Operation::Growth => Some((a - b) / b),
                    _ => Some(a / b),
                }).map_or(Value::Null, |n| json!(n));
                let metric = &metrics[c.metric];
                let percentage;
                let format = if c.operation == Operation::Difference {
                    metric
                } else {
                    percentage = json!({"format":"percent","decimals":2});
                    &percentage
                };
                display.push(view::formatted(&value, format, c.operation.compares_columns())?);
                values.push(value);
            }

        }
        let kind = if path.is_empty() { "total" } else if path.len() == pivot.rows.len() { "detail" } else { "subtotal" };
        Ok(json!({"id":json!(path).to_string(),"kind":kind,"path":row.labels,"values":values,"display":display}))
    }).collect::<Result<Vec<_>>>()?;
    Ok(json!({"dimensions":dimensions,"columnGroups":column_groups,"rows":result_rows}))
}

pub(super) fn export_csv(result: &Value, path: &std::path::Path) -> Result<Value> {
    let mut file = std::fs::File::create(path)?;
    file.write_all(&[0xef, 0xbb, 0xbf])?;
    let mut writer = csv::WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(file);
    let dimensions = result["dimensions"].as_array().unwrap();
    let headers = dimensions
        .iter()
        .map(|d| data::safe_csv(&d["label"]))
        .chain(
            result["columnGroups"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|group| {
                    group["columns"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(move |cell| {
                            data::safe_csv(&json!(format!(
                                "{} / {}",
                                label(&group["label"]),
                                label(&cell["label"])
                            )))
                        })
                }),
        );
    writer.write_record(headers).map_err(data::csv_error)?;
    let rows = result["rows"].as_array().unwrap();
    for row in rows {
        let mut labels = row["path"].as_array().unwrap().clone();
        if row["kind"] != "detail" {
            labels.push(json!(if row["kind"] == "total" {
                "总计"
            } else {
                "合计"
            }));
        }
        labels.resize(dimensions.len(), Value::Null);
        writer
            .write_record(
                labels
                    .iter()
                    .chain(row["values"].as_array().unwrap())
                    .map(data::safe_csv),
            )
            .map_err(data::csv_error)?;
    }
    writer.flush()?;
    Ok(
        json!({"rowCount":rows.len(),"path":path.canonicalize()?.to_string_lossy(),
        "bytes":std::fs::metadata(path)?.len()}),
    )
}

fn label(value: &Value) -> String {
    if value.is_null() {
        "—".into()
    } else {
        value
            .as_str()
            .map_or_else(|| value.to_string(), str::to_owned)
    }
}

fn coordinate_key(value: &Value) -> String {
    if let Some(integer) = value.as_i64() {
        integer.to_string()
    } else if let Some(number) = value.as_f64() {
        if number == 0.0 {
            "0".to_owned()
        } else {
            number.to_string()
        }
    } else {
        value.to_string()
    }
}
