import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ECharts } from "echarts";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { CodeXml, Download as DownloadIcon, GripVertical } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  MetricInfoIcon,
} from "./ui";
import { Alert, AlertDescription } from "./components/ui/alert";
import { Skeleton } from "./components/ui/skeleton";
import { MetricCard } from "./metric";
import { DataTable } from "./table";
import { downloadPivot, PivotTable, type PivotResult } from "./pivot";
import { EChartSurface, applyChartTooltip, chartOption, chartData, palette } from "./chart";
import { historicalOption, historicalData } from "./historical-chart";
import { ChartToolbar, IconAction } from "./controls";
import { browserDownload, csvBlob, type Download } from "./host";
import { RecoveryAlert } from "./recovery-alert";
import { SemanticDetails } from "./semantic-details";
import { CustomSurface } from "./custom-surface";
import { pageMarkdownUrls } from "./report";
import { hasComponentRows, type Config, type Document, type Filter, type TableState } from "./types";
class ComponentBoundary extends React.Component<
  { children: React.ReactNode; title: string; resetKey: unknown; onRetry?: () => void },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(e: Error) {
    return { error: e.message };
  }
  componentDidUpdate(previous: Readonly<{ resetKey: unknown }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.error)
      this.setState({ error: "" });
  }
  render() {
    return this.state.error ? (
      <RecoveryAlert
        title={`${this.props.title}暂时无法显示`}
        message={this.state.error}
        retryLabel="重新显示"
        onRetry={() => {
          this.setState({ error: "" });
          this.props.onRetry?.();
        }}
      />
    ) : (
      this.props.children
    );
  }
}
function ChartBody({
  config,
  grain,
  table,
  onReady,
  onSelect,
  selectedName,
  context,
  compact,
}: {
  config: Config;
  grain: string;
  table: boolean;
  onReady: (chart: ECharts | undefined) => void;
  onSelect?: (point: Config) => void;
  selectedName?: string | number | boolean;
  context: { document: Document; id: string };
  compact: boolean;
}) {
  const historical =
    context.document.manifest.components[context.id].kind === "chart";
  const customHtml = config.renderer === "html";
  const grouped = context.document.computed?.grouped?.[context.id];
  const option = useMemo(
    () => {
      if (customHtml) return null;
      if (!historical) return chartOption(config, grain, context);
      const option = historicalOption(context.document, context.id, palette);
      return config.tooltipFields ? applyChartTooltip(option, config, context) : option;
    },
    [config, grain, context.document.dashboardPalette, context.document.manifest, context.id, grouped],
  );
  const data = useMemo(
    () =>
      table
        ? historical
          ? historicalData(context.document, context.id)
          : chartData(config, grain, context)
        : null,
    [config, grain, table, context.document.manifest, context.id, grouped],
  );
  return (
    <>
      {data && (
      <DataTable
        config={{
          columns: data.headers.map((title, i) => ({ key: String(i), title })),
          rows: data.rows.map((r) =>
            Object.fromEntries(r.map((v, i) => [String(i), v])),
          ),
        }}
        state={{ page: 1, pageSize: Math.max(1, data.rows.length) }}
      />
      )}
      <div className={table ? "hidden" : `flex min-h-0 w-full flex-1${compact ? " max-h-96" : ""}`}>
        {customHtml ? <CustomSurface config={config} title={context.document.manifest.components[context.id].title} /> : <EChartSurface
          option={option!}
          label={
            config.title || context.document.manifest.components[context.id].title
          }
          onReady={onReady}
          onSelect={onSelect}
          selectedName={selectedName}
          adaptive={config.renderer !== "echarts"}
          compact={compact}
        />}
      </div>
    </>
  );
}

// Presentation only: all backend and host actions arrive as callbacks.
export function ComponentView({
  document: doc,
  id,
  grain = "month",
  tableState,
  onTableChange,
  editing = false,
  reading = false,
  preview = false,
  onGrain,
  onInspect,
  onReadData,
  onExport,
  onSelect,
  selectedName,
  download = browserDownload,
  loading = false,
  error,
  onError,
  onSaveTable,
  onChartType,
  onRetry,
  filters = doc.manifest.filters,
}: {
  document: Document;
  id: string;
  grain?: string;
  tableState?: TableState;
  onTableChange?: (s: TableState) => void;
  editing?: boolean;
  reading?: boolean;
  preview?: boolean;
  onGrain?: (g: string) => void;
  onInspect?: () => Promise<Config>;
  onReadData?: (state: TableState) => Promise<Config>;
  onExport?: (state: TableState, columns: Config[]) => Promise<void>;
  onSelect?: (point: Config) => void;
  selectedName?: string | number | boolean;
  download?: Download;
  loading?: boolean;
  error?: string;
  onSaveTable?: (settings: { columns: string[]; visible: string[] }) => void | Promise<void>;
  onChartType?: (code: string) => Promise<void>;
  onRetry?: () => void;
  filters?: Filter[];
  onError?: (message: string) => void;
}) {
  const c = doc.manifest.components[id],
    family = c.family || c.kind;
  const dashboard = (doc.manifest.viewMode ?? "dashboard") === "dashboard";
  const missingRequiredFilter = filters.some((filter) => filter.required && !filter.values.length && filter.componentIds.includes(id));
  const filterUnavailable = missingRequiredFilter || doc.computed?.filterUnavailable?.[id];
  const filterQueryFailed = error && filters.some((filter) => filter.values.length && filter.componentIds.includes(id));
  const dataset = doc.manifest.datasets[c.datasetId || c.binding?.datasetId];
  const source = doc.manifest.sources?.[dataset?.sourceId || c.sourceId];
  const sql = source?.query?.sql;
  const [table, setTable] = useState(false),
    [sqlOpen, setSqlOpen] = useState(false),
    [details, setDetails] = useState<Config | null>(null),
    [detailError, setDetailError] = useState(""),
    [detailOpen, setDetailOpen] = useState(false),
    [detailLoading, setDetailLoading] = useState(false),
    [tableToolbarTarget, setTableToolbarTarget] = useState<HTMLDivElement | null>(null),
    [actionError, setActionError] = useState(""),
    [expanded, setExpanded] = useState(false);
  const element = useRef<HTMLDivElement>(null),
    chart = useRef<ECharts | undefined>(undefined);
  useEffect(() => {
    const node = element.current;
    if (!node || (dashboard && !expanded) || !["kpi", "chart"].includes(family)) return;
    const fit = () => {
      const width = node.clientWidth, height = node.clientHeight;
      if (!width || !height) return;
      const scale = family === "kpi"
        ? Math.min(width / 420, height / 240)
        : Math.min(width / 560, height / 360);
      node.style.setProperty("--card-scale", String(Math.max(0.875, Math.min(1.5, scale))));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    fit();
    return () => {
      observer.disconnect();
      node.style.removeProperty("--card-scale");
    };
  }, [dashboard, expanded, family, id]);
  const config =
    doc.computed?.components?.[id] || c.config || c.presentation || {};
  const savedTable = doc.readerTableSettings?.[id];
  const effectiveTableState = {
    page: 1,
    pageSize: 10,
    ...config.tableState,
    ...doc.computed?.tables?.[id],
    ...tableState,
    columns: tableState?.columns ?? savedTable?.columns ?? config.tableState?.columns,
    visible: tableState?.visible ?? savedTable?.visible ?? config.tableState?.visible,
  };
  const custom = config.renderer === "echarts" || config.renderer === "html";
  const hasChartTable = !custom || !!config.table;
  const hasChartImage = config.renderer !== "html";
  useEffect(() => {
    if (!hasChartTable) setTable(false);
  }, [hasChartTable]);
  const ready =
    family === "text" ||
    family === "statistical" ||
    !!doc.computed?.grouped?.[id] ||
    !!doc.computed?.components?.[id] ||
    (!hasComponentRows(doc, id) && !c.binding);
  const canDownloadChart = ready && (!preview || (!loading && !error && !filterUnavailable));
  const showEmptyReaderTable = preview && family === "table" && !!onExport &&
    !missingRequiredFilter && !error && config.rows?.length === 0;
  const run = (action: () => Promise<void>) => {
    setActionError("");
    void action().catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      if (onError) onError(message);
      else setActionError(message);
    });
  };
  const inspect = async () => {
    setDetails(null);
    setDetailError("");
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      setDetails((await onInspect?.()) || { component: c });
    } catch (e) {
      setDetailError(String(e));
    } finally {
      setDetailLoading(false);
    }
  };
  const csv = () => {
    const data =
      c.kind === "chart"
        ? historicalData(doc, id)
        : chartData(config, grain, { document: doc, id });
    return download({
      name: id + ".csv",
      mimeType: "text/csv",
      blob: csvBlob(data.headers, data.rows),
    });
  };
  const image = async () => {
    if (!chart.current) throw Error("请切回图表后导出图片。");
    const canvas = chart.current.renderToCanvas({
      pixelRatio: 2,
      backgroundColor: "#fff",
    });
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(Error("图表图片生成失败，请重试。"));
      }, "image/png"),
    );
  };
  const localError = detailError;
  const card = (
        <Card
          className={reading ? "h-full min-h-0 gap-0 bg-transparent py-0 shadow-none ring-0" : "h-full min-h-0"}
          size={family === "kpi" ? "sm" : "default"}
          data-component-id={id}
          data-family={family}
          aria-busy={loading}
        >
          {(!reading || preview && ["chart", "pivot"].includes(family)) && <CardHeader className={`shrink-0${["chart", "table", "pivot"].includes(family) ? " component-header-with-tools" : ""}`}>
            {!reading && <CardTitle className="flex items-start gap-2">
              {editing && (
                <GripVertical className="resize-handle mt-1 size-4 shrink-0 text-muted-foreground" />
              )}
              <span data-annotation-key="component-title" className="min-w-0 break-words">{c.title}</span>
            </CardTitle>}
            {!reading && family !== "kpi" && (c.subtitle || config.subtitle) && (
              <CardDescription data-annotation-key="component-subtitle">
                {c.subtitle || config.subtitle}
              </CardDescription>
            )}
            <CardAction className="component-actions screen-only flex min-w-0 flex-wrap items-center gap-2">
              {family === "table" && <div ref={setTableToolbarTarget} />}
              {family === "pivot" && !loading && !error && !filterUnavailable && !!config.rows?.length && (
                <IconAction label="导出 CSV" onClick={() => void run(() => downloadPivot(config as PivotResult, id, download))}>
                  <DownloadIcon />
                </IconAction>
              )}
              {!preview && family === "statistical" && <IconAction label="查看 SQL" onClick={() => setSqlOpen(true)}><CodeXml /></IconAction>}
              {family === "chart" ? (
                <ChartToolbar
                  chartType={!custom && editing && onChartType && ["c01", "c02"].includes(config.code) ? config.code : undefined}
                  onChartType={!custom && editing && onChartType && ["c01", "c02"].includes(config.code) ? (code) => run(() => onChartType(code)) : undefined}
                  grain={grain}
                  onGrain={!custom && config.hasGranularity ? onGrain : undefined}
                  showTable={table}
                  onToggle={hasChartTable ? () => setTable(!table) : undefined}
                  onExport={canDownloadChart && hasChartTable ? () => run(csv) : undefined}
                  onImage={
                    !table && canDownloadChart && hasChartImage
                      ? () =>
                          run(async () =>
                            download({
                              name: id + ".png",
                              mimeType: "image/png",
                              blob: await image(),
                            }),
                          )
                      : undefined
                  }
                  onCopy={
                    !table &&
                    canDownloadChart &&
                    hasChartImage &&
                    typeof navigator.clipboard?.write === "function" &&
                    typeof ClipboardItem !== "undefined"
                      ? () =>
                          run(async () => {
                            await navigator.clipboard.write([
                              new ClipboardItem({ "image/png": image() }),
                            ]);
                            toast.success("图表已复制");
                          })
                      : undefined
                  }
                  expanded={expanded}
                  onExpand={() => setExpanded((value) => !value)}
                  onInfo={() => void inspect()}
                  onSql={preview ? undefined : () => setSqlOpen(true)}
                />
              ) : (
                <IconAction
                  label={`${c.title} 指标定义与语义`}
                  onClick={() => void inspect()}
                >
                  <MetricInfoIcon />
                </IconAction>
              )}
            </CardAction>
          </CardHeader>}
          <CardContent className={`relative flex min-h-0 flex-1 flex-col${reading ? " px-0" : ""}`}>
          {actionError && (
            <RecoveryAlert title="操作未完成" message={actionError} onRetry={() => setActionError("")} retryLabel="返回组件" />
          )}
          {error && !missingRequiredFilter && (
            <RecoveryAlert title={`${c.title}数据未能加载`} message={error} onRetry={onRetry} busy={loading} retryLabel="重新加载数据" />
          )}
          {(filterUnavailable && !showEmptyReaderTable) || filterQueryFailed ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground" role="status">
              <span className="sr-only">{missingRequiredFilter ? "缺少必选筛选条件" : filterQueryFailed ? "筛选未能完成" : "筛选无结果"}</span>
              <span aria-hidden="true">-</span>
            </div>
          ) : error ? null : !ready ? (
            <div className="flex flex-1 flex-col gap-3">
              <Skeleton className="h-8 w-1/3" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : family === "kpi" ? (
            <MetricCard config={config} />
          ) : family === "chart" ? (
            <ChartBody
              config={config}
              grain={grain}
              table={table && hasChartTable}
              context={{ document: doc, id }}
              compact={dashboard && !expanded}
              onReady={(instance) => {
                chart.current = instance;
              }}
              onSelect={onSelect}
              selectedName={selectedName}
            />
          ) : family === "pivot" ? (
            <PivotTable result={config as PivotResult} loading={loading} />
          ) : family === "table" ? (
            <DataTable
              config={config}
              state={effectiveTableState}
              onChange={onTableChange}
              reading={reading && !preview}
              onSaveState={(editing || preview) && onSaveTable ? settings => run(async () => onSaveTable(settings)) : undefined}
              onExport={onExport ? () => run(() => onExport(effectiveTableState, config.columns ?? [])) : undefined}
              loading={loading}
              toolbarTarget={tableToolbarTarget}
            />
          ) : family === "text" ? (
            <div className={dashboard ? "dashboard-text min-h-0 overflow-auto" : "prose-report overflow-auto"} tabIndex={dashboard ? 0 : undefined}>
              <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={pageMarkdownUrls(doc.pageAssetsEndpoint)}>
                {c.text || ""}
              </ReactMarkdown>
            </div>
          ) : family === "statistical" ? (
            <Statistical document={doc} id={id} />
          ) : (
            <Alert variant="destructive">
              <AlertDescription>
                此组件类型尚无渲染器：{family}
              </AlertDescription>
            </Alert>
          )}
          </CardContent>
        </Card>
  );
  const detailsDialog = (
        <Dialog
          open={detailOpen || !!localError}
          onOpenChange={(open) => {
            if (!open) {
              setDetailOpen(false);
              setDetails(null);
              setDetailError("");
            }
          }}
        >
          <DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden rounded-xl bg-white p-0 text-[#17212B] sm:max-w-[720px] [&>[data-slot=dialog-close]]:top-3 [&>[data-slot=dialog-close]]:right-5 [&>[data-slot=dialog-close]]:bg-transparent">
            <DialogHeader className="h-[52px] shrink-0 flex-row items-center gap-2.5 border-b border-border bg-white px-5 pr-16">
                            <DialogTitle className="font-sans text-sm tracking-normal normal-case">{c.title}</DialogTitle>
              <DialogDescription className="sr-only">{["table", "pivot"].includes(family) ? "表格与字段说明" : "图表与指标说明"}</DialogDescription>
            </DialogHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto bg-white px-5 pb-6">
              {localError ? (
                <RecoveryAlert title="指标说明未能加载" message={localError} onRetry={() => void inspect()} busy={detailLoading} retryLabel="重新加载说明" />
              ) : detailLoading ? (
                <p role="status" className="text-sm text-muted-foreground">正在加载指标说明…</p>
              ) : (
                <SemanticDetails value={details} component={c} document={doc} componentId={id} filters={filters} onReadData={onReadData} download={download} grain={grain} />
              )}
            </div>
          </DialogContent>
        </Dialog>
  );
  const sqlDialog = (
    <Dialog open={sqlOpen} onOpenChange={setSqlOpen}>
      <DialogContent className="max-h-[85vh] overflow-auto sm:max-w-[720px]">
        <DialogHeader>
          <DialogTitle>查看 SQL</DialogTitle>
          <DialogDescription>{c.title}</DialogDescription>
        </DialogHeader>
        {typeof sql === "string" && sql.trim()
          ? <pre className="overflow-x-auto whitespace-pre-wrap break-words bg-muted p-3 text-sm"><code>{sql}</code></pre>
          : <p className="text-sm text-muted-foreground">此图表没有可查看的 SQL。</p>}
      </DialogContent>
    </Dialog>
  );
  return (
    <ComponentBoundary
      title={c.title}
      resetKey={c.kind === "chart" ? doc.computed?.grouped?.[id] : config}
      onRetry={onRetry}
    >
      <div ref={element} className="flex h-full min-h-0 flex-col">
        {!expanded && card}
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent
            showCloseButton={false}
            className="flex h-[calc(100dvh-64px)] max-h-[900px] w-[calc(100vw-48px)] max-w-[1400px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1400px]"
          >
            <DialogTitle className="sr-only">{c.title} · 放大图表</DialogTitle>
            <DialogDescription className="sr-only">查看放大的当前图表，按 Esc 或点击还原图表返回。</DialogDescription>
            {card}
            {detailsDialog}
            {sqlDialog}
          </DialogContent>
        </Dialog>
        {!expanded && detailsDialog}
        {!expanded && sqlDialog}
      </div>
    </ComponentBoundary>
  );
}
function Statistical({
  document: doc,
  id,
}: {
  document: Document;
  id: string;
}) {
  const artifact = doc.statisticalArtifacts?.[id];
  if (!artifact)
    return (
      <p role="status" className="p-5 text-muted-foreground">
        统计图资源尚未加载。
      </p>
    );
  if (artifact.error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{artifact.error}</AlertDescription>
      </Alert>
    );
  const src =
    artifact.dataUri ||
    artifact.dataUrl ||
    (artifact.content
      ? `data:${artifact.mimeType || "image/png"};base64,${artifact.content}`
      : undefined);
  return src ? (
    <img
      className="min-h-0 w-full flex-1 object-contain"
      src={src}
      alt={doc.manifest.components[id].title}
    />
  ) : (
    <Alert variant="destructive">
      <AlertDescription>当前统计图资源没有可显示的图像。</AlertDescription>
    </Alert>
  );
}
