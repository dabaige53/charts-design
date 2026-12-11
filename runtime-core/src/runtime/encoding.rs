//! Dynamic original-chart bindings retain their declared metric and grouping semantics.
use super::{
    error::{Error, Result},
    serialization::string_or_json,
    view::LocalView,
};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub(super) fn resolve_tooltip_data(
    view: &LocalView,
    reference: &Value,
    metrics: &Value,
    config: &Value,
    category: &str,
    active: &[Value],
    grain: Option<&str>,
) -> Result<Option<Value>> {
    let mut batches: BTreeMap<Option<String>, Map<String, Value>> = BTreeMap::new();
    for spec in config["tooltipFields"].as_array().into_iter().flatten() {
        let definition = if let Some(id) = spec["metricId"].as_str() {
            metrics[id].clone()
        } else if let Some(field) = spec.get("field") {
            json!({"aggregation":"unique","field":field})
        } else {
            continue;
        };
        // Entity ratios aggregate in two stages and must share an entity field.
        let entity = (definition["aggregation"] == "entity_ratio")
            .then(|| definition["entityField"].as_str().unwrap().to_owned());
        batches
            .entry(entity)
            .or_default()
            .insert(spec["key"].as_str().unwrap().into(), definition);
    }
    if batches.is_empty() {
        return Ok(None);
    }
    let mut data = BTreeMap::<String, (Value, Map<String, Value>)>::new();
    let groups = [category.to_owned()];
    for definitions in batches.into_values() {
        // LocalView adds result names to the grouping row. Avoid using a
        // configured field key as the grouping column's result name.
        let names: Vec<_> = definitions.keys().cloned().collect();
        let prefix = if category.starts_with(':') { "_" } else { ":" };
        let aliases: Vec<_> = (0..names.len()).map(|i| format!("{prefix}{i}")).collect();
        let metrics = Value::Object(
            aliases
                .iter()
                .cloned()
                .zip(definitions.into_values())
                .collect(),
        );
        let (rows, _) = view.aggregate(reference, &metrics, active, &groups, grain)?;
        for row in rows.iter().filter(|row| !row[category].is_null()) {
            let (_, values) = data
                .entry(string_or_json(&row[category]))
                .or_insert_with(|| (row[category].clone(), Map::new()));
            for (key, alias) in names.iter().zip(&aliases) {
                values.insert(key.clone(), row[alias].clone());
            }
        }
    }
    Ok(Some(Value::Array(
        data.into_values()
            .map(|(category, values)| json!({"category":category,"values":values}))
            .collect(),
    )))
}
pub fn resolve_encoding(
    view: &LocalView,
    reference: &Value,
    manifest: &Value,
    component: &Value,
    active: &[Value],
) -> Result<Vec<Value>> {
    let binding = &component["binding"];
    let measures = binding["measures"]
        .as_object()
        .ok_or_else(|| Error::new("INVALID_DOCUMENT", "Encoding requires bound measures"))?;
    let mut definitions = Map::new();
    for (key, mid) in measures {
        definitions.insert(
            key.clone(),
            manifest["metrics"][mid.as_str().unwrap_or("")].clone(),
        );
    }
    if let Some(attributes) = binding["attributes"].as_object() {
        definitions.extend(attributes.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    let mut groups = vec![binding["categoryField"].as_str().unwrap_or("").to_string()];
    if let Some(series) = binding["seriesField"].as_str().filter(|s| !s.is_empty()) {
        groups.push(series.into());
    }
    let (rows, _) = view.aggregate(
        reference,
        &Value::Object(definitions.clone()),
        active,
        &groups,
        None,
    )?;
    Ok(rows.iter().map(|r|json!({"category":r[&groups[0]],"series":groups.get(1).map(|g|r[g].clone()),"values":definitions.keys().map(|k|(k.clone(),r[k].clone())).collect::<Map<_,_>>()})).collect())
}
