//! Read-only diagnostics check definitions, immutable data, components, and layout risks.
use super::{
    assets,
    error::{Error, Result},
    layouts, model,
    service::Service,
    statistics,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Instant;
use uuid::Uuid;
pub fn data_version(doc: &Value) -> Result<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(super::serialization::python_json(&doc["snapshot"], true, true)?.as_bytes())
    )[..20]
        .to_owned())
}
pub fn document_fingerprint(doc: &Value) -> Result<String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(super::serialization::python_json(doc, true, true)?.as_bytes())
    ))
}
// Keep the diagnostic record's identity and measurement fields explicit at each check.
#[allow(clippy::too_many_arguments)]
fn checked<F: FnOnce() -> Result<()>>(
    checks: &mut Vec<Value>,
    events: &mut Vec<Value>,
    id: &str,
    board: &str,
    revision: &Value,
    name: &str,
    component: Option<&str>,
    work: F,
) {
    let start = Instant::now();
    let result = work();
    checks.push(match result {
        Ok(()) => json!({"check": name, "componentId": component, "status": "passed"}),
        Err(error) => {
            let action = if error.code == "FILTER_TITLE_CONTAINS_NUMBER" {
                "将筛选器标题改为不含数字的业务名称"
            } else {
                "检查该组件绑定和项目数据文件"
            };
            json!({"check": name, "componentId": component, "status": "failed",
                "code": error.code, "message": error.message, "action": action})
        }
    });
    events.push(json!({"requestId":id,"tool":"dashboard_doctor","stage":name,"code":"","bytes":0,"dashboardId":board,"durationMs":start.elapsed().as_secs_f64()*1000.0,"revision":revision}));
}

fn card_size_warning(
    placement: &Value,
    component: &Value,
    breakpoint: &str,
    columns: i64,
    template: &str,
    reference: Option<&Value>,
) -> Option<Value> {
    let id = placement["id"].as_str()?;
    let width = placement["w"].as_i64()?;
    let height = placement["h"].as_i64()?;
    let (code, min_height, min_width, rule) = match layouts::role(component) {
        "kpi" => (
            "KPI_CARD_SIZE",
            layouts::kpi_height(component),
            (breakpoint == "mobile" && layouts::kpi_full_width_on_mobile(component))
                .then_some(columns),
            "KPI 建议高度由卡型、主指标优先级和标题长度计算。指定的宽卡型和主指标在手机上通栏。"
                .into(),
        ),
        "chart" => (
            "CHART_CARD_HEIGHT",
            reference?[breakpoint]
                .as_array()?
                .iter()
                .find(|p| p["id"] == id)?["h"]
                .as_i64()?,
            None,
            format!("按布局模板 {template} 在该断点生成的图表高度作为参考。"),
        ),
        _ => return None,
    };
    if height >= min_height && min_width.is_none_or(|minimum| width >= minimum) {
        return None;
    }
    let mut expected = json!({"minHeightRows": min_height});
    if let Some(minimum) = min_width {
        expected["minWidthColumns"] = json!(minimum);
    }
    Some(json!({
        "code": code,
        "componentId": id,
        "breakpoint": breakpoint,
        "actual": {"widthColumns": width, "heightRows": height},
        "expected": expected,
        "rule": rule
    }))
}

fn uses_dashboard_grid(manifest: &Value) -> bool {
    !matches!(
        manifest["viewMode"].as_str(),
        Some("report" | "filtered-report")
    )
}

const TABLE_ROW_CAPACITY: &str = "TABLE_ROW_CAPACITY";
const TABLE_COLUMN_CAPACITY: &str = "TABLE_COLUMN_CAPACITY";

fn table_layout_warnings(manifest: &Value, id: &str, view: &Value) -> Vec<Value> {
    // Minimum geometry of GridStack, Card and DataTable in the default dashboard view.
    const GRID_ROW_PX: u64 = 48;
    const GRID_MARGIN_PX: u64 = 8;
    const ROW_HEIGHT_PX: u64 = 36;
    const CELL_X_PADDING_PX: u64 = 12;
    const CARD_X_PADDING_PX: u64 = 16;
    const TABLE_FIXED_HEIGHT_PX: u64 =
        2 * GRID_MARGIN_PX + 12 + 16 + 12 + 19 + ROW_HEIGHT_PX + 8 + 16;

    let computed = &view["computed"];
    let config = &computed["components"][id];
    if computed["filterUnavailable"][id] == true {
        return vec![];
    }
    let Some(columns) = config["columns"].as_array() else {
        return vec![];
    };
    let visible = config["tableState"]["visible"].as_array();
    let visible_count = columns
        .iter()
        .filter(|column| visible.is_none_or(|keys| keys.contains(&column["key"])))
        .count() as u64;
    let table = &computed["tables"][id];
    let page_rows = match (table["totalRows"].as_u64(), table["pageSize"].as_u64()) {
        (Some(total), Some(size)) => Some(total.min(size)),
        _ => config["rows"].as_array().map(|rows| rows.len() as u64),
    };
    let mut warnings = Vec::new();
    for (breakpoint, grid_columns) in layouts::COLS {
        let Some(placement) = manifest["layout"][breakpoint]
            .as_array()
            .and_then(|placements| placements.iter().find(|p| p["id"] == id))
        else {
            continue;
        };
        let (Some(width), Some(height)) = (placement["w"].as_u64(), placement["h"].as_u64()) else {
            continue;
        };
        let grid_columns = grid_columns as u64;
        if width == 0 || width > grid_columns {
            continue;
        }
        let grid_height = height.saturating_mul(GRID_ROW_PX);
        let max_rows = grid_height.saturating_sub(TABLE_FIXED_HEIGHT_PX) / ROW_HEIGHT_PX;
        if visible_count > 0 {
            if let Some(page_rows) = page_rows {
                let expected = if breakpoint == "desktop" {
                    page_rows
                } else {
                    page_rows.min(1)
                };
                if max_rows < expected {
                    warnings.push(json!({
                        "code": TABLE_ROW_CAPACITY,
                        "componentId": id,
                        "breakpoint": breakpoint,
                        "actual": {"heightRows": height, "gridHeightPx": grid_height,
                            "reservedHeightPx": TABLE_FIXED_HEIGHT_PX, "rowHeightPx": ROW_HEIGHT_PX,
                            "maxCompleteRows": max_rows, "defaultPageRows": page_rows,
                            "visibleColumns": visible_count},
                        "expected": {"minCompleteRows": expected},
                        "rule": "按 48px 网格和每行至少 36px 计算容量上限，预留网格边距、卡片内边距、标题、表头、分页和间距。桌面默认页应完整可见，窄屏表内滚动至少需要一行空间。"
                    }));
                }
            }
        }

        // Use the desktop/tablet entry widths and the last whole-pixel mobile width.
        let reference_width = match breakpoint {
            "desktop" => 1000,
            "tablet" => 600,
            _ => 599,
        };
        let content_width = (reference_width * width)
            .div_ceil(grid_columns)
            .saturating_sub(2 * (GRID_MARGIN_PX + CARD_X_PADDING_PX));
        let min_column_width = 2 * CELL_X_PADDING_PX;
        let max_columns = content_width / min_column_width;
        if (!columns.is_empty() && visible_count == 0) || visible_count > max_columns {
            warnings.push(json!({
                "code": TABLE_COLUMN_CAPACITY,
                "componentId": id,
                "breakpoint": breakpoint,
                "actual": {"widthColumns": width, "configuredColumns": columns.len(),
                    "visibleColumns": visible_count, "referenceContainerWidthPx": reference_width,
                    "maxContentWidthPx": content_width, "minColumnWidthPx": min_column_width},
                "expected": {"minVisibleColumns": 1, "maxPossibleColumnsWithoutHorizontalScroll": max_columns},
                "rule": "默认列配置至少显示一列。按断点参考容器宽度、网格边距与卡片内边距估算内容宽度，每列仅左右内边距就需要 24px；超过无横滚容量时提示。"
            }));
        }
    }
    warnings
}

fn empty_grid_row_warnings(breakpoint: &str, mut spans: Vec<(&str, u64, u64)>) -> Vec<Value> {
    spans.sort_unstable_by_key(|&(id, start, _)| (start, id));
    let mut occupied_until = 0;
    let mut warnings = Vec::new();
    for (id, start, end) in spans {
        if start >= end {
            continue;
        }
        if start > occupied_until {
            warnings.push(json!({
                "code": "LAYOUT_EMPTY_GRID_ROWS",
                "componentId": id,
                "breakpoint": breakpoint,
                "actual": {"emptyYRange": [occupied_until, start], "emptyRows": start - occupied_until},
                "expected": {"emptyRows": 0},
                "rule": "按保存网格合并所有卡片纵向区间 [y, y + h)。从网格顶部到最后一张卡的范围内，没有任何卡片覆盖的完整行提示留白，组件 ID 指向空白后的首张卡。"
            }));
        }
        occupied_until = occupied_until.max(end);
    }
    warnings
}

fn layout_warnings(manifest: &Value) -> Vec<Value> {
    if !uses_dashboard_grid(manifest) {
        return vec![];
    }

    let saved_template = &manifest["layoutTemplate"];
    let template = saved_template["id"].as_str().unwrap_or("executive");
    // Definition validation reports invalid template declarations separately.
    let reference = layouts::compute_layout(
        manifest,
        template,
        saved_template["order"].as_array().map(Vec::as_slice),
    )
    .ok();
    let mut warnings = Vec::new();
    for (breakpoint, columns) in layouts::COLS {
        let mut kpis = Vec::new();
        let mut others = Vec::new();
        for placement in manifest["layout"][breakpoint]
            .as_array()
            .into_iter()
            .flatten()
        {
            let Some(id) = placement["id"].as_str() else {
                continue;
            };
            let Some(component) = manifest["components"].get(id) else {
                continue;
            };
            let (Some(start), Some(height)) = (placement["y"].as_u64(), placement["h"].as_u64())
            else {
                continue;
            };
            let Some(end) = start.checked_add(height) else {
                continue;
            };
            warnings.extend(card_size_warning(
                placement,
                component,
                breakpoint,
                columns,
                template,
                reference.as_ref(),
            ));
            if layouts::role(component) == "kpi" {
                kpis.push((id, start, end));
            } else {
                others.push((id, start, end));
            }
        }

        for &(kpi_id, kpi_start, kpi_end) in &kpis {
            for &(other_id, other_start, other_end) in &others {
                let start = kpi_start.max(other_start);
                let end = kpi_end.min(other_end);
                if start < end {
                    warnings.push(json!({
                        "code": "KPI_MIXED_ROW",
                        "componentId": kpi_id,
                        "relatedComponentId": other_id,
                        "breakpoint": breakpoint,
                        "actual": {
                            "kpiYRange": [kpi_start, kpi_end],
                            "otherYRange": [other_start, other_end],
                            "overlapRows": end - start
                        },
                        "expected": {"overlapRows": 0},
                        "rule": "KPI 卡与非 KPI 卡分行。按 manifest.layout 中的纵向区间 [y, y + h) 检查。"
                    }));
                }
            }
        }
        warnings.extend(empty_grid_row_warnings(
            breakpoint,
            kpis.into_iter().chain(others).collect(),
        ));
    }
    warnings
}

pub fn diagnose(
    service: &Service,
    doc: &Value,
    mode: &str,
    previous: Option<&Value>,
) -> Result<Value> {
    let board = super::service::string(doc, "id")?;
    let id = Uuid::new_v4().simple().to_string();
    let mut checks = Vec::new();
    let mut events = Vec::new();
    if let Some(previous) = previous {
        if let Some(check) = previous["checks"].as_array().and_then(|v| v.first()) {
            checks.push(check.clone());
        } else {
            checked(
                &mut checks,
                &mut events,
                &id,
                board,
                &doc["revision"],
                "definition",
                None,
                || model::validate(doc),
            );
        }
    } else {
        checked(
            &mut checks,
            &mut events,
            &id,
            board,
            &doc["revision"],
            "definition",
            None,
            || model::validate(doc),
        );
    }
    checked(
        &mut checks,
        &mut events,
        &id,
        board,
        &doc["revision"],
        "filter_titles",
        None,
        || {
            let invalid: Vec<_> = doc["manifest"]["filters"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|filter| {
                    let label = filter["label"].as_str()?;
                    label.contains(char::is_numeric).then(|| {
                        format!("{}「{label}」", filter["id"].as_str().unwrap_or_default())
                    })
                })
                .collect();
            if invalid.is_empty() {
                Ok(())
            } else {
                Err(Error::new(
                    "FILTER_TITLE_CONTAINS_NUMBER",
                    format!("筛选器标题禁止包含数字，请修改：{}", invalid.join("、")),
                ))
            }
        },
    );
    for (collection, prefix) in [
        ("datasetRefs", "dataset:"),
        ("componentDataRefs", "component-data:"),
    ] {
        for (key, reference) in doc["snapshot"][collection]
            .as_object()
            .into_iter()
            .flatten()
        {
            checked(
                &mut checks,
                &mut events,
                &id,
                board,
                &doc["revision"],
                &format!("{prefix}{key}"),
                None,
                || {
                    service
                        .store
                        .data
                        .describe(super::service::string(reference, "version")?)?;
                    Ok(())
                },
            );
        }
    }
    let manifest = &doc["manifest"];
    let components = &manifest["components"];
    let check_table_layout = uses_dashboard_grid(manifest);
    let mut table_warnings = Vec::new();
    let mut ids: Vec<String> = if mode == "quick" {
        doc["manifest"]["layout"]["desktop"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| v["y"].as_f64().unwrap_or(0.0) < 8.0)
            .filter_map(|v| v["id"].as_str().map(String::from))
            .collect()
    } else {
        doc["manifest"]["components"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(key, _)| key.clone())
            .collect()
    };
    let reusable_components = previous.filter(|_| checks.iter().all(|v| v["status"] == "passed"));
    if let Some(previous) = reusable_components {
        checks.extend(
            previous["checks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|v| v["check"] == "component")
                .cloned(),
        );
        table_warnings.extend(
            previous["warnings"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|warning| {
                    matches!(
                        warning["code"].as_str(),
                        Some(TABLE_ROW_CAPACITY | TABLE_COLUMN_CAPACITY)
                    )
                })
                .cloned(),
        );
        ids.clear();
    }
    if mode == "quick" && check_table_layout && reusable_components.is_none() {
        for (key, component) in components.as_object().into_iter().flatten() {
            if layouts::role(component) == "table" && !ids.contains(key) {
                // Missing table evidence must not turn a layout warning into a failed check.
                if let Ok(view) = service.views.prepare_component(doc, key) {
                    table_warnings.extend(table_layout_warnings(manifest, key, &view));
                }
            }
        }
    }
    for key in ids {
        checked(
            &mut checks,
            &mut events,
            &id,
            board,
            &doc["revision"],
            "component",
            Some(&key),
            || {
                let component = &components[&key];
                if check_table_layout && layouts::role(component) == "table" {
                    let view = service.views.prepare_component(doc, &key)?;
                    table_warnings.extend(table_layout_warnings(manifest, &key, &view));
                } else {
                    service.views.check_component(doc, &key)?;
                }
                if component["kind"] == "statistical" {
                    let mut selected = doc.clone();
                    selected["manifest"]["components"] = json!({&key:component});
                    let selected = service.store.statistical_document(&selected)?;
                    let artifact = statistics::render_statistical(&selected, &key, "svg")?;
                    if artifact.get("error").is_some() {
                        return Err(Error::new(
                            artifact["code"]
                                .as_str()
                                .unwrap_or("STATISTICAL_RENDER_FAILED"),
                            artifact["error"]
                                .as_str()
                                .unwrap_or("Statistical rendering failed"),
                        ));
                    }
                }
                Ok(())
            },
        );
    }
    let mut warnings: Vec<Value> = doc["manifest"]["annotations"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|note| {
            note["componentId"]
                .as_str()
                .is_some_and(|key| doc["manifest"]["components"].get(key).is_none())
        })
        .map(|note| json!({"code":"ANNOTATION_ANCHOR_UNAVAILABLE","annotationId":note["id"]}))
        .collect();
    warnings.extend(layout_warnings(manifest));
    warnings.extend(table_warnings);
    let passed = checks.iter().all(|check| check["status"] == "passed");
    service.transport.log_many(&events)?;
    Ok(
        json!({"dashboardId":board,"requestId":id,"revision":doc["revision"],"dataVersion":data_version(doc)?,"uiBuildId":assets::ui_build_id(),"backendBuildId":assets::backend_build_id(),"mode":mode,"checks":checks,"warnings":warnings,"passed":passed}),
    )
}
