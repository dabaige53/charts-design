//! Describe saved filter bindings and compare their actual query results.
use super::{
    error::{require, Error, Result},
    service::{array, string, Service},
};
use serde_json::{json, Value};

pub(super) fn describe(document: &Value, options: &Value) -> Result<Value> {
    let manifest = &document["manifest"];
    let filters = array(manifest, "filters")?;
    let components = &manifest["components"];
    let filter_id = options["filter"].as_str();
    let component_id = options["component"].as_str();
    if let Some(id) = filter_id {
        require(
            filters.iter().any(|filter| filter["id"] == id),
            format!("Unknown filter: {id}"),
            "INVALID_ARGUMENT",
        )?;
    }
    if let Some(id) = component_id {
        require(
            components.get(id).is_some(),
            format!("Unknown component: {id}"),
            "INVALID_ARGUMENT",
        )?;
    }
    let mut results = Vec::new();
    for filter in filters
        .iter()
        .filter(|filter| filter_id.is_none_or(|id| filter["id"] == id))
    {
        let consumers = array(filter, "componentIds")?;
        if component_id.is_some_and(|id| !consumers.iter().any(|consumer| consumer == id)) {
            continue;
        }
        let field = string(filter, "field")?;
        let targets = consumers.iter().map(|id| {
            let component = &components[id.as_str().unwrap_or_default()];
            let dataset = component["datasetId"].as_str().unwrap_or_default();
            let definition = &manifest["datasets"][dataset]["fields"][field];
            let other_filters: Vec<_> = filters.iter().filter(|other|
                other["id"] != filter["id"] && other["componentIds"].as_array().is_some_and(|ids| ids.contains(id))
            ).map(|other| &other["id"]).collect();
            json!({
                "id":id,"title":component["title"],"kind":component["kind"],"datasetId":dataset,
                "family":component["family"],"chartType":component["chartType"],"chartCode":component["config"]["code"],
                "filterField":{"name":field,"label":definition["label"],"type":definition["type"]},
                "categoryField":component["binding"].get("categoryField").unwrap_or(&component["x"]),
                "seriesField":component["binding"].get("seriesField").unwrap_or(&component["series"]),
                "measures":component["binding"].get("measures").unwrap_or(&component["measures"]),
                "otherFilters":other_filters,
                "explanation":format!("先按 {dataset}.{field} 筛选记录，再计算「{}」。", component["title"].as_str().unwrap_or_default())
            })
        }).collect::<Vec<_>>();
        results.push(json!({
            "id":filter["id"],"label":filter["label"],"field":filter["field"],"op":filter["op"],
            "scope":filter["scope"].as_str().unwrap_or("report"),
            "optionScope":if filter["op"] == "in" { json!(filter["optionScope"].as_str().unwrap_or("matching")) } else { Value::Null },
            "required":filter["required"] == true,"values":filter["values"],
            "defaultExpression":filter["defaultExpression"],"components":targets
        }));
    }
    Ok(json!({"dashboardId":document["id"],"revision":document["revision"],"filters":results}))
}

pub(super) fn check(
    service: &Service,
    mut source: Value,
    descriptions: &Value,
    options: &Value,
) -> Result<Value> {
    let filter_id = string(options, "filter")?;
    let Some(description) = descriptions.get(0) else {
        return Ok(
            json!({"status":"notBound","filterId":filter_id,"componentId":options["component"]}),
        );
    };
    let _live_rows = super::live_data::materialize(&mut source, &service.store.data)?;
    let doc = service.store.compact(&source)?;
    let mut filters = doc["manifest"]["filters"].clone();
    let index = filters
        .as_array()
        .unwrap()
        .iter()
        .position(|filter| filter["id"] == filter_id)
        .ok_or_else(|| {
            Error::new(
                "INVALID_DOCUMENT",
                "Filter was not found in the inspected revision",
            )
        })?;
    let values = if let Some(input) = options["values"].as_str() {
        let values: Value = serde_json::from_str(input)?;
        require(
            values.as_array().is_some_and(|values| !values.is_empty()),
            "--values must be a non-empty JSON array",
            "INVALID_ARGUMENT",
        )?;
        values
    } else if filters[index]["values"]
        .as_array()
        .is_some_and(|values| !values.is_empty())
    {
        filters[index]["values"].clone()
    } else if filters[index]["op"] == "in" {
        service.views.filter_options(&doc, filter_id, "", 0, 1)?["values"].clone()
    } else {
        json!([])
    };
    if values.as_array().is_some_and(Vec::is_empty) {
        return Ok(json!({"status":"noTestValue","filterId":filter_id}));
    }
    filters[index]["values"] = values.clone();
    super::validation::validate_filters(&doc["manifest"], &filters)?;
    let mut baseline = filters.clone();
    baseline[index]["values"] = json!([]);
    baseline[index]["required"] = json!(false);

    let mut results = Vec::new();
    for component in array(description, "components")? {
        let id = string(component, "id")?;
        if options["component"]
            .as_str()
            .is_some_and(|requested| requested != id)
        {
            continue;
        }
        let blocking: Vec<_> = array(&doc["manifest"], "filters")?
            .iter()
            .filter(|other| {
                other["id"] != filter_id
                    && super::model::required_filter_is_empty(other)
                    && other["componentIds"]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|value| value == id))
            })
            .map(|other| &other["id"])
            .collect();
        if !blocking.is_empty() {
            results.push(json!({"componentId":id,"status":"blockedByRequiredFilter","blockingFilterIds":blocking}));
            continue;
        }
        let ids = [id.to_owned()];
        let run = |conditions| {
            service
                .views
                .prepare_select(&doc, Some(conditions), None, None, Some(&ids), false)
        };
        let compared = run(&baseline).and_then(|before| run(&filters).map(|after| (before, after)));
        let result = match compared {
            Ok((before, after)) => compare(
                id,
                doc["manifest"]["components"][id]["binding"]["categoryTarget"].as_str(),
                &before["computed"],
                &after["computed"],
            ),
            Err(error) => json!({"componentId":id,"status":"error","error":error.json()["error"]}),
        };
        results.push(result);
    }
    Ok(
        json!({"status":"checked","filterId":filter_id,"dataVersion":super::doctor::data_version(&doc)?,
        "values":values,"components":results}),
    )
}

fn compare(id: &str, category_target: Option<&str>, before: &Value, after: &Value) -> Value {
    let b = &before["components"][id];
    let a = &after["components"][id];
    let summarize = |computed: &Value| {
        let component = &computed["components"][id];
        let data = &component["data"];
        let points = computed["grouped"][id]
            .as_array()
            .or_else(|| data["records"].as_array())
            .or_else(|| {
                category_target.and_then(|key| {
                    data[key]
                        .as_array()
                        .or_else(|| data["month"][key].as_array())
                })
            });
        let rows = computed["tables"][id]["totalRows"].as_u64();
        json!({
            "available":computed["filterUnavailable"][id].as_bool().map(|unavailable|
                !unavailable && rows != Some(0) && !points.is_some_and(Vec::is_empty)),
            "rowCount":rows,
            "pointCount":points.map(Vec::len),
            "value":component["value"],
        })
    };
    let baseline = summarize(before);
    let selected = summarize(after);
    let status = if baseline["available"].is_null() || selected["available"].is_null() {
        "notComputed"
    } else if baseline["available"] == false {
        "noBaselineData"
    } else if selected["available"] == false {
        "noMatchingRows"
    } else if a != b
        || before["grouped"][id] != after["grouped"][id]
        || baseline["rowCount"] != selected["rowCount"]
    {
        "changed"
    } else {
        "unchanged"
    };
    json!({"componentId":id,"status":status,"before":baseline,"after":selected})
}
