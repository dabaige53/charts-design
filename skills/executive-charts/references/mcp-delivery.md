# Shared MCP delivery

Use this flow for dashboards and Markdown reports. Read the connected tools' schemas and the relevant operations in `charts://contract` before forming calls. Reuse discovery for the same server version; reread it after reconnecting to a different build or encountering a capability mismatch.

## Short authoring path

1. Read the existing document once, or select a new dashboard ID. For known small data, prepare native operations directly using the [complete authoring example](mcp-authoring.md#直接初始化小型看板). If data must be imported first, create a container, import it and follow the receipt's `nextCalls` to `dataset_preview`. Inspect metadata and a small sample; resolve only missing access or business rules that affect correctness.
2. Choose the required chart and KPI shapes from the analytical question. Fetch `chart_declarations` with `codes` for 1–8 unique selections, or `code` for one; never send both. Consult full-page examples, the full catalog or full schemas only for unfamiliar capabilities.
3. Reuse data references. Submit related definitions, components, filters and layout together with `dashboard_submit`; its successful receipt includes checking and saving. Run separate validation/Doctor only for a concrete diagnostic need.
4. Verify affected components together with a patch view and evidence, then open one saved preview. Recheck only the changed behavior after a correction.

Serialize writes to one dashboard because each consumes the prior revision. Independent declaration reads and source inspection may run in parallel. A title or layout edit does not require reimporting rows, rebuilding UI resources or exporting a website.

Use native MCP arguments for both small and larger declaration batches within the tool limits. When the user already has local JSON/Markdown files, the native CLI validates and submits the same declarations.

## Project and data

Pass `projectRoot` on every project call, including discovery, diagnostics and chunk reads. Locally it is the absolute durable asset directory; on the self-hosted server it is the configured project name. One MCP registration serves multiple projects.

Read `dashboard_get` before editing. Keep the returned revision, stable component IDs, data references and comments. For affected components, retain the metric scope, aggregation, baseline, units, tooltip fields, sorting, drilldown and filter consumers.

When fields and calculations are already known, include `put_source`, `put_dataset`, `put_metric` and `put_component` in one `dashboard_submit` with `createTitle`. Otherwise use `dashboard_create` for an empty container and pass its revision to `dataset_import`, `dataset_attach` or `query_execute`. A component is not required for data inspection.

Use `dataset_import` with exactly one of `rows` or `csvText` for small data. Supply `fields` when types must be explicit; empty `rows` require fields. Use `dataset_attach` for a configured SQLite table, or `query_execute` for configured read-only SQL. Choose snapshot versus live mode using [local data](local-data.md). Source aliases and table/schema information must come from the supplied project context or operator; this MCP does not discover or configure connections. Missing access or an unknown alias needs that context, not a generated connection script.

Data write receipts include `dataset.fields`, `dataset.sourceId`, complete definitions in `dataset.metrics` keyed by ID, the current revision and `nextCalls` for native follow-up reads. Use the returned `dataset_preview` call to inspect rows and `dashboard_get` only when the complete draft is needed. Preview reads the dataset without component filters; use `component_data` after binding to inspect a component's filtered rows. Inspect inferred metrics before binding them: automatic sum metrics remain `unverified`, and a numeric identifier is not a sum metric. Reuse immutable references returned by the tools.

For large local files that need transfer to a remote server, use the [remote upload client](../../../docs/operations/self-hosted-server.md#更新已有看板的数据): `charts-design-runtime remote upload` transfers a data version for an existing dashboard; `charts-design-runtime transfer` imports selected new pages. Both share preflight, bounded concurrency and verified resume. Keep the state file after interruption. Bind the verified output ref with `put_dataset_ref` and the current revision, preserving dataset metadata and metric definitions. This is a bulk transport path; ordinary MCP content authoring does not need an upload script.

For KPI comparisons, aggregate each period at the same scope and grain before calculating the change. Distinguish percentage changes from percentage-point differences. Tooltip totals, shares and detail tables must use the same denominator, including the declared treatment of hidden series.

## Edit, check and display

1. For a new artifact submit `createTitle` and initial `operations` together. Use `dashboard_create` when importing a complete reviewed document or when an empty container is needed before data import. For an existing artifact read `dashboard_get`.
2. For edits, call `dashboard_submit` with the latest `expectedRevision` and related `operations`. Replacement operations must include all fields being retained. Omit operations when saving an already reviewed draft, e.g. after a data import. The service checks all components and saves the checked revision. It never publishes.
3. Use `dashboard_view` with `responseMode: "patch"`, explicit affected `componentIds` and `includeEvidence: true` to verify totals, units, ratios, baselines and filter scope together. Include the displayed revision and data version when available. Automated checks cannot establish that a business definition is correct.
4. After success, call `dashboard_preview` once with the same project and dashboard. Deliver the saved result and relevant source details.

Deliver the returned `browserLinks.viewUrl` for a preview of the latest save. A loopback link works on the author's computer while the local preview process runs. For a server preview, request the link from the self-hosted workspace holding that save. If both previews are requested, obtain one from each workspace. Use `browserLinks.editUrl` for requested editing access. Keep signed links out of logs and public documents.

For an affected filter or chart interaction, check the [interaction defaults](design_standards.md#操作与更新) in the actual delivery view. Apply a filter and close the menu, or click a chart item and move the pointer away. Confirm the visible active state survives the update, the intended components update, and clearing the selection restores both the styling and the prior filter scope. Repeat in the standalone export when it is part of the delivery.

`dashboard_get` reads the editable draft; project previews read the latest completed checkpoint. On `DOCTOR_FAILED`, read the issues and submit corrections to the retained draft. On `REVISION_CONFLICT` or an uncertain write, read the current state before retrying.

Use data write receipts for row counts and version references. Request `includeEvidence: true` in a component `dashboard_view` to compare results with their sources and metric definitions in the same revision. Refreshing data creates a new dataset version; authored prose must be recalculated for that version or remain explicitly tied to its earlier snapshot.

For a dataset spot-check before binding, use `dataset_preview` with `dashboardId`, `datasetId` and a small `limit` (default 20, maximum 100). Reuse the version arguments in the receipt's `nextCalls`. For a bound component's filtered rows, request `component_data` with an explicit small `limit` such as 10. Advance `offset` only as needed. Use `dashboard_filter_options` with search and paging for candidate values. A sample does not establish a distribution, distinct count or complete coverage; obtain those through the source query or complete data when the task needs them. Use `dataset_export` for full rows instead of retrieving every page through chat.

## Comments and history

Read `dashboard_annotations` for comments and their original targets, then inspect the current document. Use stable component IDs to locate the affected content. When a visual anchor is ambiguous, confirm its location before editing.

Annotations save independently of design revisions. Preserve their original context across restoration. To change comments when requested, use `dashboard_annotations_update` with the exact previously read `expectedAnnotations` and the replacement `annotations`.

Use the editor's **版本与分享 → 版本** tab to view or restore a saved version. A restored version creates a new draft. Save it before opening the preview.

## Export and publication

| Requested result | Route |
| --- | --- |
| JSON configuration or HTML snapshot | `dashboard_export`; deliver the returned local file or remote download link |
| Full matching CSV rows | `dataset_export`; deliver the returned CSV |
| Standalone static website ZIP | `dashboard_export_site`; deliver the returned ZIP |
| Set a saved version as the formal publication | Call `dashboard_publish` with the saved `revision`. |
| Share the latest save from the self-hosted workspace | Call `dashboard_share` with the server project name, `dashboardId` and `access: "view"`. Deliver the signed `url`. |
| Share an independent copy pinned to a saved revision | Call `dashboard_share_publish` with that `revision` and a new UUID v4 `requestId`. Omit `expiration` for a seven-day link. |
| Manage existing shares | Open **版本与分享 → 分享** in the editor. |

When the user asks for a link to a report or dashboard already saved on the self-hosted server, use `dashboard_share`. It serves the project's latest save directly, including large reports, without exporting a ZIP. A signed link grants access to whoever holds it. Honor any stated audience or sign-in requirement.

`dashboard_share_publish` packages the saved version as a ZIP and sends it to the share service configured by the operator. Use it when the user requests a fixed copy, a share key, or that independent share site. If publishing fails, keep the saved version and report the error. Get agreement before changing the destination or access policy, including deploying to another Pages branch.

Save a draft with `dashboard_submit`. In the editor, select a saved version and choose **设为正式发布版** or **分享此版本** for the requested action. Each share has its own key and expiration. Retry a share with identical arguments and the original `requestId` after an uncertain receipt. `dashboard_share_status` lists shares without exposing visitor keys. Static website ZIPs contain the React application and used dataset shards. Remote file exports return managed download links.

Details: [static website export](../../../docs/operations/static-deployment.md), [self-hosted service and sharing](../../../docs/operations/self-hosted-server.md).

Live SQL dashboards require the running source service; independent static export and sharing reject them with `LIVE_DATA_REQUIRES_RUNTIME`. For an explicitly requested fixed copy, create a separate snapshot through the existing import/query flow and save it before sharing. Do not silently replace an existing live source to obtain a link.

## Diagnose a failed delivery

For `UI_UNAVAILABLE`, see the [local update procedure](../../../docs/operations/local-mcp-update.md). For service failures, give the operator the request ID and follow the project's [transport diagnostics](../../../docs/operations/mcp-transport-diagnostics.md). Correct the reported cause and repeat the failed step. Keep credentials and raw business rows out of logs.

If a tool returns `transport.resourceUri`, read that exact MCP resource for the complete JSON; preserve any project routing already encoded in its URI. Do not treat the envelope as the document. Chunk assembly belongs to the client protocol. For hosts with resource size limits or an explicitly requested file workflow, use the [complete configuration download client](../../../docs/operations/mcp-transport-diagnostics.md#完整配置下载).

For slow saved previews or filters, follow the [preview performance checks](local-data.md#performance-investigations). For MCP call delays, use [transport diagnostics](../../../docs/operations/mcp-transport-diagnostics.md).
