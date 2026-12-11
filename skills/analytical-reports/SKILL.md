---
name: analytical-reports
description: Create, migrate, revise and publish evidence-based analytical reports in Charts Design. Use for narrative business reports and research-style analysis that combine Markdown, figures, sources and calculation notes.
---

# Analytical Reports

Write a report that answers the user's question with traceable data and figures. Save Markdown as the report source. The shared renderer presents `report` as a standalone, full-width academic reading page. Use MCP or CLI to revise the source and chart declarations.

For an external report migration, inventory each source page before editing. Map its sections, figures, notes, table filters and metric definitions to the report. Compare both versions using the same data period, reader permissions and filter choices. Record any missing source evidence. Use MCP to create or revise the report, or the native CLI to validate and submit existing files.

## Read the project and evidence

Use the Dashboard's standard author project directory (`projectRoot`) for each authoring call. MCP and CLI operate exclusively on the standard working tree (`charts-project.json` + `pages/<pageId>/page.json`). On an existing report, read its current declaration via `page_get`, its Markdown, referenced components and data before changing it. Use the returned revision for the next write.

When readers need filter controls, use `filtered-report`. Bind each filter to its field and consuming components, and bind `categoryField` (plus `linkGroup` across datasets when needed) on charts that should support click-to-link with native highlight and dimming. Check both the selected and cleared states. Numeric claims in authored Markdown describe a fixed scope. Name that scope when nearby figures can be filtered.

Inspect the source's grain, time range, units and calculations. Register sources, datasets and metrics so figures and prose use the same definitions. Follow the write receipt's `nextCalls` to inspect a sample with `dataset_preview`. Use the full data for distributions. Review imported `unverified` metrics. For ratios, specify the numerator, denominator, aggregation and treatment of missing values or a zero denominator.

For a new report, follow the [report structure](#compose-the-report). Read `charts://examples/academic-report` when runnable Markdown and a declaration batch are needed, or use `init --demo --mode report` in the CLI. Reuse an already inspected example for the same server version. Replace case-specific sources, data, IDs and claims with the current report's evidence. Resolve routine section and typography choices from the task and evidence.

Read the connected `charts://contract` for relevant operations and batch selected presets with `chart_declarations {"codes":["c02","t01"]}`; use 1–8 unique codes or `code` for one. Match the figure to the evidence: ordered periods for trends, comparable measures for rankings, and an explicit denominator for shares. Include uncertainty or a comparison baseline when supported. For custom ECharts or HTML figures, use the renderer and bindings supported by the connected declarations.

## Compose the report

Lead with the main finding, then develop the evidence in reading order. Include the title, relevant context and methods, analytical sections, figures and conclusions. Add an abstract, keywords, appendix or limitations when they help this report's reader. Authors, citations and causal claims require supporting evidence.

The runnable master uses six synthetic rows and two declarative revenue charts. It starts with a centered title, subtitle, abstract and keywords, then gives data grain, time interval, units and calculation rules. Its monthly section introduces a finding and figure reference before the line chart, then explains the result. Its regional section uses a bar chart and states the limits of the comparison. It closes with conclusions, limitations, provenance and calculation notes.

Keep typography restrained. The report renderer hides chart-card titles and actions, numbers figures and applies restrained grayscale to native bar and line charts. Other chart families retain needed category distinctions. The related `charts://examples/executive-dashboard` case uses the same dataset with KPI cards, grid layouts, a scoped filter and a table.

Use ordinary Markdown. The renderer numbers second-level sections and figures. Place a top-level `chart` fence where each saved component belongs:

```chart
{"componentId":"trend","caption":"Monthly revenue","source":"Source: reviewed sales snapshot; revenue summed by month, in CNY."}
```

Introduce the finding, reference `[图](#fig-trend)`, insert the figure, then explain what the comparison means. Repeated references to a component target its first figure. Caption and source are plain strings, limited to 500 and 1000 Unicode characters respectively.

Use the reader's language and apply the same unit and precision to comparable values. Distinguish percentage change from a difference in percentage points. Keep findings in Markdown. Show metric names, values, units and comparisons on KPI cards; put their definitions and calculation scope in component details.

## Notes and appendix

Use named notes for definitions, provenance or qualifications:

```markdown
收入[^revenue]

[^revenue]: 收入按同一观察范围求和，单位万元。
```

The renderer numbers notes in a final 注释 section with links back to the text. Define every reference; repeated references share a number. Put note references in prose beside figures. Longer formulas and schema descriptions can use a normal `## 附录：指标口径` section.

## Write and deliver

1. For a new report Dashboard, call `dashboard_init` (or `page_create` to add a report page to an existing Dashboard); for an existing report page, read the latest revision with `page_get`. To inspect data before composing, call `dataset_import` and `dataset_preview`, retaining the returned revision.
2. Call `page_submit` with `pageId` and `expectedRevision`. Include source, dataset, metric and component operations together with `set_report_markdown` and `set_view_mode`=`report` (or `filtered-report` when controls are needed). Pass the Markdown string directly. Submit component structure diagrams with `put_component` using the connected `structureDiagramSchema`. Use `config.presentation.structureDiagram` for legacy components and `presentation.structureDiagram` for other kinds.
3. Check changed claims, figures and notes against the same dataset version and filter scope. For copy edits, the save receipt is sufficient. If you need sample rows, set a small `component_data.limit`.
4. Use `page_preview` for a temporary preview and `page_export` for HTML or JSON. For publication, identify the configured destination with `workspace_targets` when needed. Call `workspace_preview` for the Dashboard (optionally passing `targetWorkspace`). After confirmation, pass the returned `previewToken` and the chosen `targetWorkspace` to `workspace_publish`. If the Dashboard changed, run `workspace_preview` again before publishing. Deliver the returned `viewUrl`. For a new analysis, include its main finding and sources.

## Revise or refresh

Preserve accepted Markdown, captions, notes, sources and stable component IDs outside the requested change. For refreshed data, recompute affected statements and figures together. If a report intentionally describes a fixed snapshot, retain and identify that snapshot.

Both author and published sides store comments in page-level `annotations.sqlite3` keyed by stable annotation ID, recording author or reader origin, component ID, and source publication version for reader feedback. Republishing merges author annotations by Page ID and annotation ID while preserving reader feedback; retries remain idempotent. Git tracks the history and diffs of formal declarations rather than mirror drafts or file-based revision snapshots. Each publication workspace serves the current published Dashboard.

## Statistical figures

For distributions and raw-observation comparisons, use the connected statistical declarations. Use `kind: "statistical"`, a histogram, boxplot or regression `plot`, a typed dataset, and explicit `analysis.definition` and `unit`.

These figures consume raw observations and render static SVG/PNG. Embed them with the same chart fences. Use the report caption as the figure title.
