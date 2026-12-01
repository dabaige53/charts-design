import { DataUpdate } from "./publication-refresh";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pencil,
  Save,
  X,
  Maximize2,
  Minimize2,
  FileDown,
  MessageSquareText,
  MousePointer2,
  ExternalLink,
} from "lucide-react";
import { toast } from "sonner";
import { useFullscreenElement } from "./fullscreen";
import {
  Button,
} from "./ui";
import { Input } from "./components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "./components/ui/empty";
import { ComponentView } from "./component-view";
import { DashboardGrid } from "./grid";
import { AnalyticalReportPage, ReportView } from "./report";
import {
  ChoiceSelect,
  IconAction,
} from "./controls";
import { useDashboardRuntime, layoutOperations } from "./runtime";
import { FilterBar } from "./dashboard-filters";
import { VisibleComponent } from "./visible-component";
import { browserDownload, deliverExport, type Download } from "./host";
import { RecoveryAlert } from "./recovery-alert";
import { PositionComments } from "./position-comments";
import { createAnnotationClient } from "./annotation-client";
import { WorkspaceCatalog, WorkspacePublish } from "./workspace-center";
import { PreviewPage } from "./preview-page";
import { useVisibleVersionCheck } from "./resource-refresh";
import type { AnnotationAccess, Config, Document, Position, ToolCall } from "./types";
import { hasLiveData } from "./types";
export function DashboardApp({
  initial,
  call,
  onFullscreen,
  pageFullscreen = false,
  download = browserDownload,
  readOnly = false,
  staticMode = false,
  buildId,
  primaryFilterIds,
  projectRoot,
  annotationAccess: providedAnnotationAccess,
  annotationCall,
  annotationHeaders,
  browserAnnotationUrl,
  annotationsInitiallyOpen = false,
  onOpenBrowser,
}: {
  initial: Document;
  call: ToolCall;
  onFullscreen?: () => void;
  pageFullscreen?: boolean;
  download?: Download;
  readOnly?: boolean;
  staticMode?: boolean;
  buildId?: string;
  primaryFilterIds?: string[];
  projectRoot?: string | null;
  annotationAccess?: AnnotationAccess;
  annotationCall?: ToolCall;
  annotationHeaders?: () => Record<string, string>;
  browserAnnotationUrl?: string;
  annotationsInitiallyOpen?: boolean;
  onOpenBrowser?: (url: string) => Promise<void>;
}) {
  const runtime = useDashboardRuntime(initial, call),
    doc = runtime.document;
  const liveData = hasLiveData(doc);
  const filterCall: ToolCall = useCallback((name, args) => call(name, args), [call, runtime.dataEpoch]);
  const analytical = doc.manifest.viewMode === "report";
  const fullscreenElement = useFullscreenElement();
  const isPageFullscreen = pageFullscreen || fullscreenElement === document.documentElement;
  const editUnavailable = "此链接为查看预览，请使用编辑预览链接操作";
  const baseAnnotationAccess = providedAnnotationAccess || doc.annotationAccess;
  const accessKey = JSON.stringify([baseAnnotationAccess?.scope, baseAnnotationAccess?.endpoint, doc.id]);
  const [negotiatedAccess, setNegotiatedAccess] = useState<{ key: string; value: Partial<AnnotationAccess> } | null>(null);
  const annotationAccess = useMemo(() => baseAnnotationAccess ? {
    ...baseAnnotationAccess, ...(negotiatedAccess?.key === accessKey ? negotiatedAccess.value : {}),
  } : undefined, [baseAnnotationAccess, negotiatedAccess, accessKey]);
  const onAnnotationCapabilities = useCallback((value: Partial<AnnotationAccess>) => {
    setNegotiatedAccess(current => current?.key === accessKey && JSON.stringify(current.value) === JSON.stringify(value)
      ? current : { key: accessKey, value });
  }, [accessKey]);
  const canReadAnnotations = annotationAccess?.canRead ?? !staticMode;
  const canAnnotate = annotationAccess?.canAnnotate ?? (!readOnly && !staticMode);
  const canManageAnnotations = annotationAccess?.canManageAnnotations ?? (!readOnly && !staticMode);
  const notesCall = useMemo(() => annotationCall || (annotationAccess?.endpoint
    ? createAnnotationClient(annotationAccess, () => doc.revision, annotationHeaders)
    : call), [annotationCall, annotationAccess, annotationHeaders, doc.revision, call]);
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(initial.manifest.title),
    [boards, setBoards] = useState<Config[]>([]),
    [panel, setPanel] = useState<"publish" | "catalog" | null>(null),
    [switchingId, setSwitchingId] = useState<string | null>(null),
    [notesOpen, setNotesOpen] = useState(annotationsInitiallyOpen),
    [annotationBusy, setAnnotationBusy] = useState(false),
    [layoutKey, setLayoutKey] = useState(0);
  const annotationRoot = useRef<HTMLDivElement>(null);
  const navigationSequence = useRef(0);
  const draft = useRef<Record<string, Position[]>>({});
  useEffect(() => {
    setTitle(doc.manifest.title);
  }, [doc.id, doc.manifest.title]);
  useEffect(() => {
    if (!runtime.saveRecoveryEpoch) return;
    // Reconciliation may read another author's revision. Discard the stale
    // layout editor so a later click cannot replay it against that revision.
    setEditing(false);
    draft.current = {};
    setTitle(doc.manifest.title);
    setPanel(null);
    setLayoutKey((value) => value + 1);
  }, [runtime.saveRecoveryEpoch]);
  useEffect(() => {
    if (doc.browserSinglePage || (readOnly ? !staticMode : analytical)) return;
    let live = true;
    call("dashboard_list")
      .then((r) => {
        if (live) setBoards(r.dashboards);
      })
      .catch((e) => runtime.setError(String(e)));
    return () => {
      live = false;
    };
  }, [readOnly, staticMode, analytical, call, doc.id, doc.browserSinglePage]);
  useVisibleVersionCheck({
    call, dashboardId: doc.id, revision: doc.revision, buildId, staticMode: staticMode || analytical,
    blocked: editing || annotationBusy || notesOpen || runtime.saving,
    reload: runtime.reload, setError: runtime.setError,
  });
  const dataUpdate = !readOnly && !staticMode && doc.publicationAvailable !== false ? <DataUpdate key={doc.id} call={call} dashboardId={doc.id}
    disabled={editing || runtime.saving || annotationBusy || notesOpen} liveReload={liveData ? runtime.reload : undefined} /> : undefined;
  if (readOnly) return <PreviewPage key={doc.id} document={doc} access={annotationAccess} call={annotationCall || call}
    headers={annotationHeaders} initiallyOpen={annotationsInitiallyOpen}
    dataCall={call} error={runtime.error} primaryFilterIds={primaryFilterIds} navigation={boards.length > 1 && <ChoiceSelect
      label="切换看板" labelHidden value={doc.id} disabled={!!switchingId}
      options={boards.map(board => ({ value: board.id, label: board.title || board.id }))}
      onChange={id => {
        setSwitchingId(id);
        void call("dashboard_get", { dashboardId: id }).then(result => runtime.accept(result.document))
          .catch(error => runtime.setError(String(error))).finally(() => setSwitchingId(null));
      }} />
    } />;
  const publication = <>
    {browserAnnotationUrl && <Button variant="ghost" disabled={editing || runtime.saving} onClick={() => {
      if (onOpenBrowser) void onOpenBrowser(browserAnnotationUrl).catch(error => runtime.setError(String(error)));
      else window.open(browserAnnotationUrl, "_blank", "noopener,noreferrer");
    }}>预览</Button>}
    {doc.publicationAvailable !== false && <><Button variant="outline" disabled={editing || runtime.saving} onClick={() => setPanel("publish")}>发布</Button>
    <Button variant="ghost" disabled={editing || runtime.saving} onClick={() => setPanel("catalog")}>工作区目录</Button>
    <Dialog open={panel !== null} onOpenChange={open => { if (!open) setPanel(null); }}>
      <DialogContent className="max-h-[90vh] overflow-auto">
        <DialogHeader><DialogTitle>{panel === "publish" ? "发布到工作区" : "工作区目录"}</DialogTitle></DialogHeader>
        {panel === "publish" && <WorkspacePublish key={doc.id + ":" + doc.revision} document={doc} call={call} onOpenBrowser={onOpenBrowser} />}
        {panel === "catalog" && <WorkspaceCatalog call={call} onOpenBrowser={onOpenBrowser} />}
      </DialogContent>
    </Dialog></>}
  </>;
  if (analytical) {
    return (
      <AnalyticalReportPage document={doc} refresh={<>{runtime.error && <RecoveryAlert title="操作未完成" message={runtime.error} onRetry={() => runtime.setError("")} retryLabel="返回报告" />}{dataUpdate}{publication}</>} component={(id) => (
        <VisibleComponent key={id} id={id} onVisible={runtime.activate}>
          <ComponentView
            document={doc}
            id={id}
            reading
            tableState={runtime.view.tables[id]}
            onTableChange={(state) => runtime.setTable(id, state)}
            loading={runtime.loading.includes(id)}
            error={runtime.errors[id]}
            onRetry={() => void runtime.retry(id)}
          />
        </VisibleComponent>
      )} />
    );
  }
  const guard = (work: () => Promise<void>) => {
    void work().catch((e) => runtime.setError(String(e)));
  };
  const deliver = (file: Config) =>
    deliverExport(file, download, (offset, limit) =>
      call("dashboard_export_read", {
        dashboardId: doc.id,
        exportId: file.id,
        format: file.format,
        offset,
        limit,
      }),
    );
  const exportTable = async (id: string) => {
    const state = runtime.view.tables[id] || doc.computed?.tables?.[id] || {};
    const result = await call("dataset_export", {
      dashboardId: doc.id,
      expectedRevision: doc.revision,
      ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
      componentId: id,
      filters: runtime.view.filters,
      search: state.keyword || "",
      ...(state.sortCol
        ? {
            sort: [{ field: state.sortCol, direction: state.sortDir || "asc" }],
          }
        : {}),
      ...(state.visible
        ? {
            columns: (state.columns ?? state.visible).filter((key: string) =>
              state.visible!.includes(key),
            ),
          }
        : {}),
    });
    await deliver(result.export);
  };
  const saveTable = async (id: string) => {
    const c = doc.manifest.components[id],
      state = runtime.view.tables[id] ?? {},
      config = doc.computed?.components[id] ?? c.config ?? c.presentation ?? {};
    const keys = (config.columns || []).map((column: Config) => column.key),
      saved = {
        columns: state.columns ?? keys,
        visible: state.visible ?? keys,
      };
    const value =
      c.kind === "legacy"
        ? {
            ...c,
            config: {
              ...c.config,
              tableState: { ...c.config?.tableState, ...saved },
            },
          }
        : {
            ...c,
            presentation: {
              ...c.presentation,
              tableState: { ...c.presentation?.tableState, ...saved },
            },
          };
    if (await runtime.save([{ op: "put_component", id, value }]))
      toast.success("列配置已保存");
  };
  const component = (id: string) => (
    <VisibleComponent key={id} id={id} onVisible={runtime.activate}>
      <ComponentView
        document={doc}
        id={id}
        editing={editing}
        grain={runtime.view.grains[id] || "month"}
        onGrain={(g) => runtime.setGrain(id, g)}
        tableState={runtime.view.tables[id]}
        onTableChange={(s) => runtime.setTable(id, s)}
        onInspect={() =>
          call("semantic_inspect", {
            dashboardId: doc.id, componentId: id, expectedRevision: doc.revision,
            ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
          })
        }
        onReadData={(doc.manifest.components[id].datasetId || doc.manifest.components[id].binding?.datasetId || doc.staticComponentDatasets?.[id])
          ? (state) => call("component_data", {
              dashboardId: doc.id,
              componentId: id,
              expectedRevision: doc.revision,
              ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
              filters: runtime.view.filters,
              offset: (state.page - 1) * state.pageSize,
              limit: state.pageSize,
              search: state.keyword || "",
              ...(state.sortCol ? { sort: [{ field: state.sortCol, direction: state.sortDir || "asc" }] } : {}),
            })
          : undefined}
        onExport={() => exportTable(id)}
        onSaveTable={() => guard(() => saveTable(id))}
        onChartType={async (code) => {
          if (await runtime.save([{ op: "set_original_chart", id, code }]))
            toast.success("图表类型已保存");
        }}
        onSelect={(point) => runtime.selectPoint(id, point)}
        selectedName={runtime.view.linkageSource === id
          ? runtime.view.filters.find((filter) => filter.id === "runtime-linkage")?.values[0]
          : undefined}
        download={download}
        loading={runtime.loading.includes(id)}
        error={runtime.errors[id]}
        onError={runtime.setError}
        onRetry={() => void runtime.retry(id)}
        filters={runtime.view.filters}
      />
    </VisibleComponent>
  );
  return (
    <div ref={annotationRoot} className="min-h-screen bg-canvas">
      <header className="dashboard-header flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-6 py-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            {editing ? (
              <Input
                aria-label="看板标题"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            ) : (
              <h1 className="text-xl font-semibold text-brand">
                {doc.manifest.title}
              </h1>
            )}
            {doc.manifest.meta?.subtitle && (
              <p className="mt-1 text-xs text-muted-foreground">
                {doc.manifest.meta.subtitle}
              </p>
            )}
          </div>
        </div>
        <div data-annotation-ui role="group" aria-label="看板操作" className="screen-only flex flex-wrap items-center gap-2 max-sm:w-full max-sm:[&>[data-slot=field]]:basis-full">
          {!doc.browserSinglePage && boards.length > 1 && (
            <ChoiceSelect
              label="切换看板"
              labelHidden
              value={switchingId || doc.id}
              disabled={editing || runtime.saving || annotationBusy || notesOpen || !!switchingId}
              options={boards.map((b) => ({
                value: b.id,
                label: b.title || b.id,
              }))}
              onChange={(id) =>
                guard(async () => {
                  const sequence = ++navigationSequence.current;
                  setSwitchingId(id);
                  try {
                    const result = await call("dashboard_get", {
                      dashboardId: id,
                      dataMode: "local",
                    });
                    if (sequence !== navigationSequence.current) return;
                    setEditing(false);
                    draft.current = {};
                    runtime.accept(result.document);
                  } finally {
                    if (sequence === navigationSequence.current) setSwitchingId(null);
                  }
                })
              }
            />
          )}
          {switchingId && <span role="status" className="sr-only">正在切换…</span>}
          {dataUpdate}
          <IconAction label={isPageFullscreen ? "退出页面全屏" : "页面全屏"} onClick={onFullscreen} pressed={isPageFullscreen}>
            {isPageFullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconAction>
          {canReadAnnotations && (
            <IconAction
              label={notesOpen ? "退出位置批注" : canAnnotate ? "添加位置批注" : "查看批注"}
              pressed={notesOpen}
              variant={notesOpen ? "default" : "ghost"}
              disabled={editing || runtime.saving}
              unavailable="请先完成当前编辑"
              onClick={() => setNotesOpen((value) => !value)}
            >
              {notesOpen && canAnnotate ? <MousePointer2 /> : <MessageSquareText />}
            </IconAction>
          )}
          {browserAnnotationUrl && !canReadAnnotations && <IconAction label="在浏览器中批注"
            onClick={() => onOpenBrowser ? guard(() => onOpenBrowser(browserAnnotationUrl))
              : window.open(browserAnnotationUrl, "_blank", "noopener,noreferrer")}>
            <ExternalLink />
          </IconAction>}
          {publication}
          {(
            <IconAction
              label="导出 HTML"
              disabled={staticMode || liveData}
              unavailable={liveData ? "实时 SQL 看板通过服务页面查看" : "请在编辑预览页导出 HTML"}
              onClick={() =>
                guard(async () => {
                  const result = await call("dashboard_export", {
                    dashboardId: doc.id,
                    expectedRevision: doc.revision,
                    ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
                    format: "html",
                    filters: runtime.view.filters,
                    tableStates: runtime.view.tables,
                    granularities: runtime.view.grains,
                  });
                  await deliver(result.export);
                })
              }
            >
              <FileDown />
            </IconAction>
          )}
          {(editing ? (
              <>
                <IconAction
                  label="取消布局编辑"
                  disabled={runtime.saving}
                  unavailable="正在保存，请稍候"
                  onClick={() => {
                    setEditing(false);
                    draft.current = {};
                    setTitle(doc.manifest.title);
                    setLayoutKey((v) => v + 1);
                  }}
                >
                  <X />
                </IconAction>
                <IconAction
                  label={runtime.saving ? "正在保存布局…" : "保存布局"}
                  variant="default"
                  disabled={runtime.saving}
                  unavailable="正在保存，请稍候"
                  onClick={() =>
                    guard(async () => {
                      const operations = layoutOperations(title, draft.current);
                      if (await runtime.save(operations)) {
                        setEditing(false);
                        draft.current = {};
                        toast.success("布局已保存");
                      }
                    })
                  }
                >
                  <Save />
                </IconAction>
              </>
            ) : (
              <IconAction
                label="编辑布局"
                disabled={readOnly || runtime.saving || annotationBusy || notesOpen}
                unavailable={readOnly ? editUnavailable : "请先完成当前操作"}
                onClick={() =>
                  guard(async () => {
                    const result = await call("dashboard_get", { dashboardId: doc.id });
                    if (result.document.revision !== doc.revision) {
                      runtime.setError("草稿与当前保存版本不同，请先完成保存，再重新加载后编辑。");
                      return;
                    }
                    setEditing(true);
                  })
                }
              >
                <Pencil />
              </IconAction>
            ))}
        </div>
      </header>
      <main className={`dashboard-main mx-auto ${doc.manifest.viewMode === "filtered-report" ? "p-3 sm:p-6" : "max-w-[1800px] p-4"}`}>
        {runtime.error && (
          <RecoveryAlert
            className="mb-4"
            title="部分数据或操作未能完成"
            message={runtime.error}
            onRetry={editing ? () => runtime.setError("") : () => void runtime.reload()}
            retryLabel={editing ? "继续编辑" : "重新加载数据"}
            busy={runtime.saving}
          />
        )}
        {editing && (
          <p className="sr-only" role="status">
            拖动标题旁的手柄，或缩放组件右下角。保存后更新项目草稿。
          </p>
        )}
        <FilterBar
          key={doc.id}
          document={doc}
          filters={doc.manifest.viewMode === "filtered-report" ? runtime.view.filters.filter((f) => f.scope !== "table") : runtime.view.filters}
          call={filterCall}
          onChange={runtime.setFilter}
          onApply={runtime.setFilters}
          onClear={doc.manifest.viewMode === "filtered-report" ? () => runtime.view.filters.filter((f) => f.scope !== "table").forEach((f) => runtime.setFilter(f.id, [])) : runtime.clear}
          primaryFilterIds={primaryFilterIds}
        />
        {doc.manifest.viewMode === "filtered-report" ? (
          <ReportView document={doc} component={component} tableFilters={(id) => {
            const filters = runtime.view.filters.filter((f) => f.scope === "table" && f.componentIds[0] === id);
            return <FilterBar tableId={id} key={`${doc.id}:${id}`} document={doc} filters={filters} call={filterCall} onChange={runtime.setFilter} onApply={runtime.setFilters} onClear={() => filters.forEach((f) => runtime.setFilter(f.id, []))} />;
          }} />
        ) : (
          <DashboardGrid
            key={`${doc.id}:${layoutKey}`}
            document={doc}
            editing={editing}
            onLayoutChange={(positions, bp) => {
              draft.current[bp] = positions;
            }}
          >
            {component}
          </DashboardGrid>
        )}
        {!Object.keys(doc.manifest.components).length && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>此看板还没有组件</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </main>
      {canReadAnnotations && !editing && (
        <PositionComments
          key={JSON.stringify([annotationAccess?.scope || projectRoot, doc.id])}
          document={doc}
          root={annotationRoot}
          active={notesOpen}
          onActiveChange={setNotesOpen}
          onActivityChange={setAnnotationBusy}
          call={notesCall}
          readOnly={!canAnnotate}
          canManage={canManageAnnotations}
          author={annotationAccess?.author}
          scope={annotationAccess?.scope}
          initiallyListOpen={annotationsInitiallyOpen}
          onCapabilitiesChange={onAnnotationCapabilities}
          filters={runtime.view.filters}
          projectRoot={projectRoot}
          onNotesChange={runtime.setAnnotations}
        />
      )}

    </div>
  );
}
