import { useEffect, useId, useState } from "react";
import { Button } from "./ui";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { dateLabel } from "./publication-refresh";
import type { Config, Document, ToolCall } from "./types";

function webUrl(value: unknown): string | null {
  try {
    if (typeof value !== "string" || !value.trim()) return null;
    const url = new URL(value, window.location.href);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

type WorkspaceTarget = { name: string; url: string };
type PageSummary = {
  pageId: string;
  title: string;
  revision: number;
  files: string[];
  publicAnnotations: number;
  datasets: string[];
};
type DashboardSummary = {
  dashboardId: string;
  title: string;
  defaultPage: string;
  pageOrder: string[];
  product: string;
  pages: PageSummary[];
  collector: {
    entry: string;
    interpreter: string;
    intervalSeconds: number | null;
    cron?: { expression: string; timeZone: string };
  } | null;
  collectorFiles: string[];
};
type PublicationCheck = {
  targetWorkspace: string;
  previewToken: string;
  dashboard: DashboardSummary;
};
type TargetCatalog = {
  dashboards: {
    dashboardId: string;
    title: string;
    product: string;
    updatedAt?: string;
    viewUrl?: string;
    pageOrder?: string[];
  }[];
  unavailable: { targetWorkspace: string; error: string }[];
};

export function WorkspacePublish({ document, call, onOpenBrowser, onPublishing }: {
  document: Document;
  call: ToolCall;
  onOpenBrowser?: (url: string) => Promise<void>;
  onPublishing?: (busy: boolean) => void;
}) {
  const { id: pageId, revision: pageRevision } = document;
  const targetId = useId();
  const [targets, setTargets] = useState<WorkspaceTarget[]>([]);
  const [target, setTarget] = useState("");
  const [check, setCheck] = useState<PublicationCheck | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [catalog, setCatalog] = useState<{ target: string; value: TargetCatalog } | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ url: string | null; directory?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkError, setCheckError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    call("workspace_targets", {}).then((result) => {
      if (!active) return;
      setTargets(result.workspaces ?? []);
      setTarget(result.defaultWorkspace || result.workspaces?.[0]?.name || "");
    }).catch((failure) => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call]);

  useEffect(() => {
    if (!target) return;
    let active = true;
    setCheck(null);
    setCheckError("");
    call("workspace_preview", { targetWorkspace: target, summaryOnly: true }).then(result => {
      if (active) setCheck(result as PublicationCheck);
    }).catch(failure => { if (active) setCheckError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call, target, pageId, pageRevision, checkAttempt]);

  useEffect(() => {
    if (!target) return;
    let active = true;
    call("workspace_catalog", { targetWorkspace: target }).then(result => {
      if (active) setCatalog({ target, value: result as TargetCatalog });
    }).catch(failure => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call, target, catalogAttempt]);

  const current = catalog?.target === target ? catalog.value : undefined;
  const unavailable = current?.unavailable?.some(item => item.targetWorkspace === target);
  const summary = check?.dashboard;
  const canPublish = !!(target && current && !unavailable && check && !receipt && !busy);

  const publish = async () => {
    if (!canPublish || !check) return;
    setBusy(true);
    onPublishing?.(true);
    setError("");
    try {
      const result = await call("workspace_publish", {
        previewToken: check.previewToken,
        targetWorkspace: target,
      });
      const url = webUrl(result.viewUrl);
      setConfirmationOpen(false);
      setReceipt({ url, directory: result.directory });
      setCatalogAttempt(attempt => attempt + 1);
      if (!url) setError("发布成功，但服务未返回有效的预览链接。");
    } catch (failure) {
      setConfirmationOpen(false);
      setError(failure instanceof Error ? failure.message : String(failure));
      setCheck(null);
      setCheckAttempt(attempt => attempt + 1);
    } finally {
      setBusy(false);
      onPublishing?.(false);
    }
  };

  return <div className="space-y-5 px-7 pb-6 max-sm:px-4">
    {error && !confirmationOpen && <p role="alert" className="text-destructive">{error}</p>}
    <div className="space-y-3">
      <div className="grid items-center gap-2 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
        <label htmlFor={targetId} className="font-medium">目标工作区</label>
        <Select value={target} disabled={busy || !targets.length} onValueChange={value => {
            setTarget(value);
            setCatalog(null);
            setReceipt(null);
            setCopied(false);
            setError("");
          }}>
          <SelectTrigger id={targetId} className="w-full min-w-0 [&>[data-slot=select-value]]:min-w-0">
            <SelectValue placeholder="选择工作区" />
          </SelectTrigger>
          <SelectContent position="popper" align="start" className="w-(--radix-select-trigger-width)">
            {targets.map(({ name, url }) => <SelectItem key={name} value={name} textValue={name}>
              <span className="shrink-0 font-medium">{name}</span><span className="truncate text-muted-foreground">{url}</span>
            </SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </div>

    <section className="space-y-3 border-t pt-4">
      <h3 className="text-base font-medium">同步清单</h3>
      {checkError && <p role="alert" className="text-destructive">{checkError}</p>}
      {summary ? <dl className="space-y-3">
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">Dashboard</dt>
          <dd className="grid gap-1 sm:grid-cols-2 sm:gap-3">
            <span>{summary.title}</span>
            <code className="text-xs text-muted-foreground">{summary.dashboardId}</code>
          </dd>
        </div>
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">页面清单</dt>
          <dd>
            <ul className="space-y-2">
              {summary.pages.map(page => <li key={page.pageId} className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{page.title}</span>
                  <code className="text-xs text-muted-foreground">{page.pageId}</code>
                  {page.pageId === summary.defaultPage && <span className="text-xs text-muted-foreground">默认页</span>}
                  {page.publicAnnotations > 0 && <span className="text-xs text-muted-foreground">{page.publicAnnotations} 条公开批注</span>}
                </div>
                {page.files.length > 0 && <p className="font-mono text-xs text-muted-foreground">{page.files.join(", ")}</p>}
              </li>)}
            </ul>
          </dd>
        </div>
        {summary.collector && <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">采集配置</dt>
          <dd className="grid gap-1 sm:grid-cols-2 sm:gap-3">
            <span className="wrap-anywhere"><span className="mr-2 text-xs text-muted-foreground">入口</span><code>{summary.collector.entry}</code></span>
            <span className="wrap-anywhere"><span className="mr-2 text-xs text-muted-foreground">解释器</span><code>{summary.collector.interpreter}</code></span>
            {summary.collector.intervalSeconds && <span><span className="mr-2 text-xs text-muted-foreground">采集间隔</span>{summary.collector.intervalSeconds} 秒</span>}
            {summary.collector.cron && <>
              <span className="wrap-anywhere"><span className="mr-2 text-xs text-muted-foreground">Cron</span><code>{summary.collector.cron.expression}</code></span>
              <span className="wrap-anywhere"><span className="mr-2 text-xs text-muted-foreground">时区</span>{summary.collector.cron.timeZone}</span>
            </>}
          </dd>
        </div>}
      </dl> : !checkError && <p role="status" className="text-muted-foreground">正在读取同步清单…</p>}
    </section>

    <section className="space-y-3 border-t pt-4">
      <h3 className="text-base font-medium">工作区目录</h3>
      {unavailable ? <p role="alert" className="text-destructive">无法读取工作区 {target}</p>
        : current ? (current.dashboards.length ? <ul className="space-y-2">
            {current.dashboards.map(item => <li key={item.dashboardId} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{item.title} <code className="text-xs text-muted-foreground">{item.dashboardId}</code></span>
              <span className="text-xs text-muted-foreground">{dateLabel(item.updatedAt)}</span>
            </li>)}
          </ul> : <p className="text-sm text-muted-foreground">暂无已发布看板。</p>)
        : target && <p role="status" className="text-muted-foreground">正在读取工作区目录…</p>}
    </section>

    <div className="flex flex-wrap items-center gap-3 border-t pt-4">
      {receipt ? <>
        {receipt.url && <Button variant="outline" onClick={() => {
          void navigator.clipboard?.writeText(receipt.url!).then(() => setCopied(true));
        }}>{copied ? "已复制链接" : "复制链接"}</Button>}
        {receipt.url && onOpenBrowser && <Button onClick={() => void onOpenBrowser(receipt.url!)}>打开固定链接</Button>}
        {receipt.url && <code className="wrap-anywhere text-xs text-muted-foreground">{receipt.url}</code>}
      </> : <Dialog open={confirmationOpen} onOpenChange={setConfirmationOpen}>
        <DialogTrigger asChild>
          <Button disabled={!canPublish}>发布到工作区</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认发布整张 Dashboard</DialogTitle>
          </DialogHeader>
          <p className="text-sm">将发布 <strong>{summary?.title}</strong>（{summary?.pages.length ?? 0} 个页面）到工作区 <strong>{target}</strong>，沿用该 Dashboard 的固定读者入口。</p>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline" disabled={busy}>取消</Button></DialogClose>
            <Button disabled={busy} onClick={() => void publish()}>{busy ? "正在发布…" : "确认发布"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>}
    </div>
  </div>;
}

export function WorkspaceCatalog({ call, onOpenBrowser }: { call: ToolCall; onOpenBrowser?: (url: string) => Promise<void> }) {
  const [catalog, setCatalog] = useState<Config | null>(null);
  const [selected, setSelected] = useState<Config | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    call("workspace_catalog", {}).then((result) => { if (active) setCatalog(result); })
      .catch((failure) => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call]);
  const url = selected && webUrl(selected.viewUrl);
  const groups = new Map<string, Map<string, Config[]>>();
  for (const item of catalog?.dashboards || []) {
    if (!groups.has(item.targetWorkspace)) groups.set(item.targetWorkspace, new Map());
    const products = groups.get(item.targetWorkspace)!;
    if (!products.has(item.product)) products.set(item.product, []);
    products.get(item.product)!.push(item);
  }
  const canEmbed = url && window.__chartsBoot?.mode !== "mcp" && new URL(url).origin !== window.location.origin;
  return <div className="space-y-4">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {!catalog && !error && <p role="status">正在读取目录…</p>}
    {catalog?.unavailable?.map((entry: string | { targetWorkspace: string }) => {
      const name = typeof entry === "string" ? entry : entry.targetWorkspace;
      return <p key={name} className="text-destructive">无法读取工作区 {name}</p>;
    })}
    {catalog && !catalog.dashboards.length && <p>暂无已发布页面</p>}
    {[...groups].map(([workspace, products]) => <section key={workspace} className="space-y-3">
      <h3 className="font-medium">{workspace}</h3>
      {[...products].map(([product, items]) => <section key={product} className="space-y-3">
        <h4 className="font-medium">{product}</h4>
        {items.map((item) => <article key={item.dashboardId} className="space-y-2 border-b pb-3">
          <h5 className="font-medium">{item.title}</h5>
          <p>{item.updatedAt}</p>
          <Button variant="outline" disabled={!webUrl(item.viewUrl)} onClick={() => setSelected(item)}>查看页面</Button>
        </article>)}
      </section>)}
    </section>)}
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
      <DialogContent className="h-[92vh] max-w-[96vw] overflow-y-auto sm:max-w-[96vw]">
        <DialogHeader><DialogTitle>{selected?.title}</DialogTitle></DialogHeader>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {url && <><a href={url} target="_blank" rel="noreferrer" className="break-all text-primary underline"
          onClick={onOpenBrowser ? (event) => {
            event.preventDefault();
            void onOpenBrowser(url).catch(e => setError(String(e.message || e)));
          } : undefined}>{url}</a>
          {canEmbed && <iframe title={`${selected.title}只读页面`} src={url} sandbox="allow-scripts allow-same-origin"
            allowFullScreen referrerPolicy="no-referrer" className="min-h-[50vh] w-full border" />}</>}
      </DialogContent>
    </Dialog>
  </div>;
}
