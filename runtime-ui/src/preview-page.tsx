import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MessageSquareText } from "lucide-react";
import { toast } from "sonner";
import { ComponentView } from "./component-view";
import { FilterBar } from "./dashboard-filters";
import { linkageConsumers, useDashboardRuntime } from "./runtime";
import { VisibleComponent } from "./visible-component";
import { Alert, AlertDescription } from "./components/ui/alert";
import { DataUpdate, DataUpdatedAt } from "./publication-refresh";
import { ReportView } from "./report";
import { PositionComments } from "./position-comments";
import { createAnnotationClient } from "./annotation-client";
import { Button } from "./ui";
import { PageFullscreenAction } from "./controls";
import { toggleDocumentFullscreen } from "./fullscreen";
import { browserDownload, csvBlob, type Download } from "./host";
import { resolveFilterDefaults } from "./filter-defaults";
import type { AnnotationAccess, Config, Document, Filter, TableState, ToolCall } from "./types";

const ignore = () => {};

type PreviewPageProps = {
  document: Document; access?: AnnotationAccess; call?: ToolCall; headers?: () => Record<string, string>;
  initiallyOpen?: boolean; dataCall: ToolCall; error?: string; primaryFilterIds?: string[]; navigation?: ReactNode;
  onFullscreen?: () => void; pageFullscreen?: boolean; published?: boolean; collectionCall?: ToolCall; queryCall?: ToolCall;
  download?: Download;
  tableSettingsCall?: ToolCall;
  exportData?: (args: Config) => Promise<Blob>;
};

export function PreviewPage(props: PreviewPageProps) {
  const { document: initial, dataCall: read } = props;
  const hasDefaults = initial.manifest.filters.some(filter => filter.defaultExpression !== undefined);
  const [resolved, setResolved] = useState<{ document: Document; read: ToolCall }>();
  useEffect(() => {
    if (!hasDefaults) return;
    let current = true;
    void resolveFilterDefaults(initial, read).then(document => {
      if (current) setResolved({ document, read });
    });
    return () => { current = false; };
  }, [initial, read, hasDefaults]);
  if (hasDefaults && resolved?.document.id !== initial.id) {
    return <p role="status" className="p-6">正在应用默认筛选…</p>;
  }
  const page = hasDefaults && resolved ? resolved : { document: initial, read };
  return <PreviewContent {...props} {...page} fixedDefaults={initial.manifest.filters} />;
}

function PreviewContent({
  document: initial, access = initial.annotationAccess, call, headers, initiallyOpen = false, error, primaryFilterIds, navigation,
  onFullscreen, pageFullscreen, published = false, collectionCall, queryCall, tableSettingsCall, exportData, download = browserDownload, read,
  fixedDefaults,
}: PreviewPageProps & { read: ToolCall; fixedDefaults: Filter[] }) {
  const runtime = useDashboardRuntime(initial, read);
  const doc = runtime.document;
  const fullscreen = onFullscreen ?? (published && document.fullscreenEnabled ? () => {
    void toggleDocumentFullscreen().catch(error => runtime.setError(String(error)));
  } : undefined);
  const root = useRef<HTMLDivElement>(null);
  const [notesOpen, setNotesOpen] = useState(initiallyOpen);
  const [canAnnotate, setCanAnnotate] = useState(access?.canAnnotate ?? false);
  const [canManage, setCanManage] = useState(access?.canManageAnnotations ?? false);
  const permissions = useCallback((value: Partial<AnnotationAccess>) => {
    if (typeof value.canAnnotate === "boolean") setCanAnnotate(value.canAnnotate);
    if (typeof value.canManageAnnotations === "boolean") setCanManage(value.canManageAnnotations);
  }, []);
  const client = useMemo(() => access?.endpoint
    ? createAnnotationClient({ ...access, canAnnotate, canManageAnnotations: canManage }, () => doc.revision, headers)
    : call, [access, call, doc.revision, headers, canAnnotate, canManage]);
  const report = ["report", "filtered-report"].includes(doc.manifest.viewMode ?? "");
  const showHeading = !report || !/^\s*#\s+/m.test(doc.manifest.report?.markdown ?? "");
  const filters = runtime.view.filters;
  const renderFilters = (items: Filter[], tableId?: string) => <FilterBar document={doc} filters={items}
    activeFilters={filters} call={read} readOnly queryCall={queryCall} tableId={tableId} primaryFilterIds={tableId ? undefined : primaryFilterIds}
    onChange={runtime.setFilter} onApply={runtime.setFilters} fixedDefaults={fixedDefaults} />;
  const exportTable = async (id: string, state: TableState | undefined) => {
    const component = doc.manifest.components[id];
    const config = doc.computed?.components[id] ?? component.config ?? component.presentation ?? {};
    const settings = { ...config.tableState, ...doc.readerTableSettings?.[id], ...state };
    if (exportData) {
      const columns = settings.visible
        ? (settings.columns ?? settings.visible).filter((key: string) => settings.visible.includes(key))
        : undefined;
      const blob = await exportData({
        componentId: id,
        expectedRevision: doc.revision,
        dataVersion: doc.dataVersion,
        filters,
        columns,
        search: settings.keyword || "",
        ...(settings.sortCol ? { sort: [{ field: settings.sortCol, direction: settings.sortDir || "asc" }] } : {}),
      });
      await download({ name: `${id}.csv`, mimeType: "text/csv", blob });
      return;
    }
    const pageSize = 9999;
    let totalRows: number | undefined;
    let columns: Config[] = [];
    const rows: unknown[][] = [];
    for (let page = 1; totalRows === undefined || rows.length < totalRows; page++) {
      // Use the same scoped read as the table, with the filter and sort state captured at click time.
      const result = await read("dashboard_view", {
        dashboardId: doc.id, expectedRevision: doc.revision,
        ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
        filters, componentIds: [id], responseMode: "patch",
        tableStates: { [id]: { ...settings, page, pageSize } },
      });
      const table = result.computed?.tables?.[id];
      const data = result.computed?.components?.[id];
      if (result.id !== doc.id || result.revision !== doc.revision || !table ||
          table.page !== page || table.pageSize !== pageSize ||
          !Number.isSafeInteger(table.totalRows) || table.totalRows < 0 ||
          (totalRows !== undefined && table.totalRows !== totalRows) ||
          !Array.isArray(data?.rows) || data.rows.length !== Math.min(pageSize, table.totalRows - rows.length)) {
        throw Error("未能读取完整的表格数据，请重试。");
      }
      if (page === 1) {
        totalRows = table.totalRows;
        const specs: Config[] = data.columns;
        const keys = [...new Set([...(settings.columns ?? []), ...specs.map(column => column.key)])];
        columns = keys
          .filter((key: string) => !settings.visible || settings.visible.includes(key))
          .map((key: string) => specs.find(column => column.key === key))
          .filter(column => column !== undefined);
      }
      for (const row of data.rows) rows.push(columns.map(column => row[column.key]));
    }
    const blob = csvBlob(columns.map(column => column.title || column.label || column.key), rows);
    await download({ name: `${id}.csv`, mimeType: "text/csv", blob });
  };
  const render = (id: string) => {
    const { binding, datasetId, family, kind } = doc.manifest.components[id];
    const bound = Boolean(binding?.datasetId || datasetId || doc.staticComponentDatasets?.[id]);
    const saved = doc.readerTableSettings?.[id];
    const currentTable = runtime.view.tables[id];
    const tableState = saved ? {
      ...(currentTable ?? doc.computed?.tables?.[id] ?? { page: 1, pageSize: 10 }),
      columns: currentTable?.columns ?? saved.columns,
      visible: currentTable?.visible ?? saved.visible,
    } : currentTable;
    const linked = binding?.categoryField && linkageConsumers(doc, id, binding.categoryField).length;
    return <VisibleComponent key={id} id={id} onVisible={runtime.activate}>
      <ComponentView document={doc} id={id} reading={report} preview
        filters={filters} grain={runtime.view.grains[id] || "month"} onGrain={grain => runtime.setGrain(id, grain)}
        tableState={tableState} onTableChange={bound ? next => runtime.setTable(id, next) : undefined}
        onSelect={linked ? point => runtime.selectPoint(id, point) : undefined}
        selectedName={runtime.view.linkageSource === id
          ? (runtime.view.linkageValue ?? filters.find(filter => filter.id === "runtime-linkage")?.values[0]) : undefined}
        download={download}
        onSaveTable={bound && tableSettingsCall && doc.readerTableSettingsEndpoint ? async settings => {
          await tableSettingsCall(doc.readerTableSettingsEndpoint!, { componentId: id, ...settings });
          toast.success("发布页的列配置已保存");
        } : undefined}
        onExport={bound && (family || kind) === "table" ? () => exportTable(id, tableState) : undefined}
        onReadData={bound ? state => read("component_data", {
          dashboardId: doc.id, componentId: id, expectedRevision: doc.revision,
          ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
          filters, offset: (state.page - 1) * state.pageSize, limit: state.pageSize,
          search: state.keyword || "",
          ...(state.sortCol ? { sort: [{ field: state.sortCol, direction: state.sortDir || "asc" }] } : {}),
        }) : undefined}
        loading={runtime.loading.includes(id)} error={runtime.errors[id]} onRetry={() => void runtime.retry(id)} />
    </VisibleComponent>;
  };
  return <div ref={root} className="preview-page min-h-screen bg-canvas">
    <header className="dashboard-header flex flex-wrap items-center justify-between gap-3 border-b bg-card px-6 py-4">
      <div>{showHeading && <h1 data-annotation-key="page-title" className="text-xl font-medium">{doc.manifest.title}</h1>}
        {!report && doc.manifest.meta?.subtitle && <p data-annotation-key="page-subtitle" className="text-xs text-muted-foreground">{doc.manifest.meta.subtitle}</p>}</div>
      <div data-annotation-ui className="flex flex-wrap items-center gap-3">{navigation}<DataUpdatedAt value={doc.snapshot?.updatedAt} />
        {collectionCall && <DataUpdate call={collectionCall} dashboardId={doc.id} reader />}
        {(published || onFullscreen) && <PageFullscreenAction onToggle={fullscreen} hostFullscreen={pageFullscreen} />}
        {access?.canRead && client && <Button size="icon" variant="ghost" aria-label={canAnnotate ? "添加位置批注" : "查看批注"}
          aria-pressed={notesOpen} onClick={() => setNotesOpen(!notesOpen)}><MessageSquareText /></Button>}</div>
    </header>
    <main className={report ? "analytical-report-page" : "mx-auto max-w-[1800px] p-4"}>
      {runtime.error && <Alert variant="destructive"><AlertDescription>{runtime.error}</AlertDescription></Alert>}
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {renderFilters(report ? filters.filter(filter => filter.scope !== "table" &&
        (doc.manifest.viewMode !== "report" || filter.componentIds.length > 0)) : filters)}
      {report ? <ReportView document={doc} component={render}
        tableFilters={id => renderFilters(filters.filter(filter => filter.scope === "table" && filter.componentIds[0] === id), id)} /> : <div className="preview-layout">
        {Object.keys(doc.manifest.components).map((id, index) => {
          const style: Record<string, string> = {};
          for (const [size, columns] of [["desktop",12],["tablet",8],["mobile",4]] as const) {
            const position = doc.manifest.layout?.[size]?.find(item => item.id === id)
              ?? { x: 0, y: index * 8, w: columns, h: 8 };
            style["--" + size + "-col"] = (position.x + 1) + " / span " + position.w;
            style["--" + size + "-row"] = (position.y + 1) + " / span " + position.h;
          }
          return <div key={id} className="preview-cell min-h-0 min-w-0 p-2" style={style as CSSProperties}>{render(id)}</div>;
        })}
      </div>}
    </main>
    {access?.canRead && client && <PositionComments document={doc} root={root} active={notesOpen} onActiveChange={setNotesOpen}
      onActivityChange={ignore} call={client} readOnly={!canAnnotate} canManage={canManage} author={access.author}
      scope={access.scope} filters={filters} initiallyListOpen={initiallyOpen} onNotesChange={ignore}
      onCapabilitiesChange={permissions} />}
  </div>;
}
