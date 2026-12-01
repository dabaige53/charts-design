---
name: analytical-reports
description: Migrate external legacy reports. Create, revise and refresh evidence-based analytical reports as Markdown with inline declarative charts in Charts Design. Use for narrative business reports, research-style analysis and text–figure–text documents with sources and calculation notes. For interactive KPI dashboards, use executive-charts.
---

# Analytical Reports

Write a report that answers the user's question with traceable data and figures. Save Markdown as the report source. The shared renderer presents `report` as a standalone, full-width academic reading page. Use MCP or CLI to revise the source and chart declarations.

For an external report migration, first delegate a [page-by-page source audit and MCP mapping](../executive-charts/references/existing-project-checklist.md#从外部历史报表迁入-mcp) when a subagent is available; otherwise perform it directly. Preserve prose, figures, table filters and metric definitions. Create and edit through MCP directly; the [native authoring guide](../executive-charts/references/mcp-authoring.md) provides an initial call and report variant. When the user already has files, use the unified native CLI to validate or submit them.

## Read the project and evidence

Read [shared MCP delivery](../executive-charts/references/mcp-delivery.md) for project routing and the editing flow. On an existing report, read `dashboard_get`, its Markdown, referenced components and data before changing it.

To publish a report, use `workspace_preview` in the original project and submit its token and revision to `workspace_publish` for the configured local or cloud workspace. Use the returned stable `viewUrl` in the product. Readers can interact with the published charts and add position annotations. Make revisions in the original project and republish to the same workspace. See the [shared delivery routes](../executive-charts/references/mcp-delivery.md#export-and-publication).

When readers need filter controls, use `filtered-report` and the shared [filter and selection defaults](../executive-charts/references/best.md#操作与更新). Authored Markdown does not recalculate with reader filters: identify the scope of numeric claims and avoid implying they describe every filtered state.

Inspect the source's grain, time range, units and calculations. Register sources, datasets and metrics so figures and prose use the same definitions. Data write receipts provide field and metric definitions and `nextCalls`; use `dataset_preview` to inspect a small sample before components exist. It does not apply component filters or establish full-data distributions. Review imported `unverified` sum metrics before using them in claims. Read [metric definitions](../executive-charts/references/mcp-read.md#指标定义) when defining calculations.

For a new report, use [the academic master](references/academic-master.md) for reading structure. Read `charts://examples/academic-report` when its runnable Markdown and declaration batch are needed; reuse an already inspected example for the same server version. Replace case-specific sources, data, IDs and claims with the current report's evidence. Do not ask about routine section or typography choices when the task and evidence suffice.

Read the connected `charts://contract` once for relevant operations and batch selected presets with `chart_declarations {"codes":["c02","t01"]}`; use 1–8 unique codes or `code` for one. Choose figures by [question and evidence](../executive-charts/references/best.md#按问题与证据选图), including uncertainty and comparison baselines. [Component rendering](../executive-charts/references/mcp-authoring.md#渲染方式) covers native ECharts and custom HTML/JavaScript.

## Compose the report

Lead with the main finding, then develop the evidence in reading order. Include the title, relevant context and methods, analytical sections, figures and conclusions. Add an abstract, keywords, appendix or limitations when they help this report's reader. Authors, citations and causal claims require supporting evidence.

Use ordinary Markdown. The renderer numbers second-level sections and figures. Place a top-level `chart` fence where each saved component belongs:

```chart
{"componentId":"trend","caption":"Monthly revenue","source":"Source: reviewed sales snapshot; revenue summed by month, in CNY."}
```

Introduce the finding, reference `[图](#fig-trend)`, insert the figure, then explain what the comparison means. Repeated references to a component target its first figure. Caption and source are plain strings, limited to 500 and 1000 Unicode characters respectively.

Use the reader's language and [data formatting](../executive-charts/references/best.md#数值格式). Keep narrative in Markdown. Write component details using the [information icon copy examples](../executive-charts/references/mcp-read.md#信息图标内的说明). KPI cards follow the [KPI content rules](../executive-charts/references/best.md#指标卡参数).

## Notes and appendix

Use named notes for definitions, provenance or qualifications:

```markdown
收入[^revenue]

[^revenue]: 收入按同一观察范围求和，单位万元。
```

The renderer numbers notes in a final 注释 section with links back to the text. Define every reference; repeated references share a number. Put note references in prose beside figures. Longer formulas and schema descriptions can use a normal `## 附录：指标口径` section.

## Write and deliver

1. Choose the ID and title for a new report, or read the latest revision of an existing report with `dashboard_get`. If data needs importing and inspection first, follow [shared delivery](../executive-charts/references/mcp-delivery.md#project-and-data), retaining the returned revision.
2. Use `dashboard_submit` with `createTitle` for a new report or `expectedRevision` for an edit. Include source, dataset, metric and component operations together with `set_report_markdown` and `set_view_mode`=`report` (or `filtered-report` when controls are needed). Pass the Markdown string directly; a local `.md` or JSON patch file is optional. Component references resolve within the submission. Save structure diagrams using the [component diagram instructions](../executive-charts/SKILL.md#save-structure-diagrams).
3. Inspect affected figures together with `dashboard_view`, using `responseMode: "patch"`, `componentIds` and `includeEvidence: true`. Check numeric claims against the same dataset version and filter scope, then check figure references, notes, units and sources. Use an explicit small `component_data.limit` for a row spot-check. Full-data export is a separate request.
4. On a failed check, submit corrections at the retained draft revision. After a successful save, use `browserLinks.viewUrl` from `dashboard_preview` in the requested workspace to open the report.
5. Deliver the report or requested export with its main finding, data provenance and concrete unresolved issues.

## Revise or refresh

Preserve accepted Markdown, captions, notes, sources and stable component IDs outside the requested change. For refreshed data, recompute affected statements and figures together. If a report intentionally describes a fixed snapshot, retain and identify that snapshot.

Use `dashboard_annotations` for comments in the original project. Open the published preview to read comments saved in its workspace. Check a questioned number against the source before changing it. Historical versions and export routes follow the shared delivery workflow.

## Statistical figures

For distributions and raw-observation comparisons, read the statistical declarations and [statistical backend](../../docs/implementation/statistical-charts.md). Use `kind: "statistical"`, a histogram, boxplot or regression `plot`, a typed dataset, and explicit `analysis.definition` and `unit`.

These figures consume raw observations and render static SVG/PNG. Embed them with the same chart fences. Use the report caption as the figure title.
