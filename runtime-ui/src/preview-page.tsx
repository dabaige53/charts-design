import { useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { MessageSquareText } from "lucide-react";
import { ComponentView } from "./component-view";
import { createVersionReader } from "./cos-client";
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
import type { AnnotationAccess, Document, Filter, ToolCall } from "./types";

const ignore = () => {};

export function PreviewPage({
  document: initial, access = initial.annotationAccess, call, headers, initiallyOpen = false, dataCall, error, primaryFilterIds, navigation,
  onFullscreen, pageFullscreen, published = false, collectionCall, queryCall,
}: {
  document: Document; access?: AnnotationAccess; call?: ToolCall; headers?: () => Record<string, string>;
  initiallyOpen?: boolean; dataCall?: ToolCall; error?: string; primaryFilterIds?: string[]; navigation?: ReactNode;
  onFullscreen?: () => void; pageFullscreen?: boolean; published?: boolean; collectionCall?: ToolCall; queryCall?: ToolCall;
}) {
  const read = useMemo(() => dataCall
    ?? createVersionReader({ ...initial, staticFiles: undefined }, "").call, [initial, dataCall]);
  const runtime = useDashboardRuntime(initial, read, !dataCall);
  const doc = runtime.document;
  const fullscreen = onFullscreen ?? (published && document.fullscreenEnabled ? () => {
    void toggleDocumentFullscreen().catch(error => runtime.setError(String(error)));
  } : undefined);
  const root = useRef<HTMLDivElement>(null);
  const [notesOpen, setNotesOpen] = useState(initiallyOpen);
  const [canAnnotate, setCanAnnotate] = useState(access?.canAnnotate ?? false);
  const permissions = useCallback((value: Partial<AnnotationAccess>) => {
    if (typeof value.canAnnotate === "boolean") setCanAnnotate(value.canAnnotate);
  }, []);
  const client = useMemo(() => access?.endpoint
    ? createAnnotationClient({ ...access, canAnnotate }, () => doc.revision, headers)
    : call, [access, call, doc.revision, headers, canAnnotate]);
  const report = ["report", "filtered-report"].includes(doc.manifest.viewMode ?? "");
  const showHeading = !report || !/^\s*#\s+/m.test(doc.manifest.report?.markdown ?? "");
  const filters = runtime.view.filters;
  const renderFilters = (items: Filter[], tableId?: string) => <FilterBar document={doc} filters={items}
    call={read} readOnly queryCall={queryCall} tableId={tableId} primaryFilterIds={tableId ? undefined : primaryFilterIds}
    onChange={runtime.setFilter} onApply={runtime.setFilters}
    onClear={() => runtime.setFilters(new Map(items.map(filter => [filter.id, []])))} />;
  const render = (id: string) => {
    const { binding, datasetId } = doc.manifest.components[id];
    const bound = Boolean(binding?.datasetId || datasetId || doc.staticComponentDatasets?.[id]);
    const tableState = runtime.view.tables[id];
    const linked = binding?.categoryField && linkageConsumers(doc, id, binding.categoryField).length;
    return <VisibleComponent key={id} id={id} onVisible={runtime.activate}>
      <ComponentView document={doc} id={id} reading={report} preview
        filters={filters} grain={runtime.view.grains[id] || "month"} onGrain={grain => runtime.setGrain(id, grain)}
        tableState={tableState} onTableChange={bound ? next => runtime.setTable(id, next) : undefined}
        onSelect={linked ? point => runtime.selectPoint(id, point) : undefined}
        selectedName={runtime.view.linkageSource === id
          ? (runtime.view.linkageValue ?? filters.find(filter => filter.id === "runtime-linkage")?.values[0]) : undefined}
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
    <main className={report ? "analytical-report-page" : "mx-auto max-w-[1800px] p-4"} onClickCapture={event => {
      if ((event.target as Element).closest("a")) event.preventDefault();
    }}>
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
      onActivityChange={ignore} call={client} readOnly={!canAnnotate} canManage={false} author={access.author}
      scope={access.scope} filters={filters} initiallyListOpen={initiallyOpen} onNotesChange={ignore}
      onCapabilitiesChange={permissions} />}
  </div>;
}
