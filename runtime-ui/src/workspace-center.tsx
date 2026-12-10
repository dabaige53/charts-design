import { useEffect, useId, useState } from "react";
import { Button } from "./ui";
import { Checkbox } from "./components/ui/checkbox";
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

type WorkspaceTarget = { name: string; url: string; wholeDashboard?: boolean };
type PublicationSummary = {
  title: string;
  componentCount: number;
  datasets: { id: string; rowCount: number; fieldCount: number }[];
  files: string[];
  collector: {
    entry: string; interpreter: string; intervalSeconds: number | null;
    cron?: { expression: string; timeZone: string };
  } | null;
};
type DraftSelection = { dashboardId: string; expectedRevision: number };
type GroupMember = DraftSelection & { title: string };
type PublicationCheck = {
  previewToken: string;
  summary?: PublicationSummary;
  dashboards?: { dashboardId: string; summary: PublicationSummary }[];
  groupMembers?: GroupMember[];
};
type BatchCheck = {
  previewToken: string;
  dashboards: { dashboardId: string; summary: PublicationSummary }[];
  selection: DraftSelection[];
};
type TargetCatalog = {
  dashboards: {
    dashboardId: string; title: string; product: string; updatedAt?: string; contentUpdatedAt?: string; viewUrl?: string;
  }[];
  unavailable: string[];
  workspace?: { canManage: boolean; directory?: string; file?: string } | null;
};

export function WorkspacePublish({ document, call, onOpenBrowser, onPublishing }: {
  document: Document;
  call: ToolCall;
  onOpenBrowser?: (url: string) => Promise<void>;
  onPublishing?: (busy: boolean) => void;
}) {
  const { id: dashboardId, revision: expectedRevision } = document;
  const targetId = useId();
  const [targets, setTargets] = useState<WorkspaceTarget[]>([]);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<{ wholeDashboard: boolean; check: PublicationCheck } | null>(null);
  const [selectedPeers, setSelectedPeers] = useState<string[]>([]);
  const [batchCheck, setBatchCheck] = useState<BatchCheck | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [catalog, setCatalog] = useState<{ target: string; value: TargetCatalog } | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ links: { url: string | null; title?: string }[]; directory?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checkError, setCheckError] = useState("");
  const [batchError, setBatchError] = useState("");
  const [copied, setCopied] = useState(false);
  const wholeDashboard = targets.find(item => item.name === target)?.wholeDashboard === true;
  const check = preview?.wholeDashboard === wholeDashboard ? preview.check : null;

  useEffect(() => {
    let active = true;
    call("workspace_targets", {}).then((result) => {
      if (!active) return;
      setTargets(result.workspaces);
      setTarget(result.defaultWorkspace || "");
    }).catch((failure) => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call]);

  useEffect(() => {
    let active = true;
    setCheckError("");
    call("workspace_preview", { dashboardId, expectedRevision, summaryOnly: true, ...(wholeDashboard ? { wholeDashboard } : {}) }).then(result => {
      if (active) setPreview({ wholeDashboard, check: result as PublicationCheck });
    }).catch(failure => { if (active) setCheckError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call, dashboardId, expectedRevision, checkAttempt, wholeDashboard]);

  useEffect(() => {
    if (!target) return;
    let active = true;
    call("workspace_catalog", { targetWorkspace: target }).then(result => {
      if (active) setCatalog({ target, value: result as TargetCatalog });
    }).catch(failure => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call, target, catalogAttempt]);

  const current = catalog?.target === target ? catalog.value : undefined;
  const unavailable = current?.unavailable.includes(target);
  const canManage = current?.workspace?.canManage !== false;
  const peers = wholeDashboard ? [] : check?.groupMembers ?? [];
  const selected = peers.filter(peer => selectedPeers.includes(peer.dashboardId));
  const activeBatch = selected.length ? batchCheck : null;
  const summaries = activeBatch?.dashboards ?? check?.dashboards ??
    (check?.summary && !selected.length ? [{ dashboardId, summary: check.summary }] : []);
  const confirmed = selected.length ? activeBatch : check;
  const canPublish = !!(target && current && !unavailable && canManage && confirmed && !receipt && !busy && !previewing);
  const folder = current?.workspace?.directory;
  const copyUrl = wholeDashboard ? receipt?.links[0]?.url : null;
  const previewBatch = async () => {
    const selection = [{ dashboardId, expectedRevision }, ...selected.map(({ dashboardId, expectedRevision }) =>
      ({ dashboardId, expectedRevision }))];
    setPreviewing(true);
    setBatchError("");
    setBatchCheck(null);
    try {
      const result = await call("workspace_preview", { dashboards: selection, summaryOnly: true });
      setBatchCheck({ ...(result as Omit<BatchCheck, "selection">), selection });
    } catch (failure) {
      setBatchError(failure instanceof Error ? failure.message : String(failure));
      setPreview(null);
      setCheckAttempt(attempt => attempt + 1);
    } finally {
      setPreviewing(false);
    }
  };
  const publish = async () => {
    if (!canPublish || !confirmed) return;
    setBusy(true);
    onPublishing?.(true);
    setError("");
    try {
      const result = await call("workspace_publish", {
        ...(activeBatch ? { dashboards: activeBatch.selection } : { dashboardId, expectedRevision }),
        ...(wholeDashboard ? { wholeDashboard } : {}),
        previewToken: confirmed.previewToken, targetWorkspace: target,
      });
      const links = activeBatch ? activeBatch.dashboards.map(({ dashboardId, summary }) => ({
        title: summary.title,
        url: webUrl(result.dashboards?.find((board: Config) => board.sourceDashboardId === dashboardId)?.viewUrl),
      })) : [{ url: webUrl(result.viewUrl) }];
      setReceipt({ links, directory: result.directory ?? folder });
      setCatalogAttempt(attempt => attempt + 1);
      if (links.some(link => !link.url)) setError("发布成功，但服务未返回有效的预览链接。");
    } catch (failure) {
      setConfirmationOpen(false);
      setError(failure instanceof Error ? failure.message : String(failure));
      setPreview(null);
      setBatchCheck(null);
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
      {!wholeDashboard && current && !unavailable && canManage && <dl className="space-y-3">
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">目标文件夹</dt>
          <dd className="wrap-anywhere font-mono text-xs">{current.workspace?.directory ?? "未提供"}</dd>
        </div>
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">写入文件</dt>
          <dd className="wrap-anywhere font-mono text-xs">{current.workspace?.file ?? "未提供"}</dd>
        </div>
      </dl>}
    </div>
    {!!peers.length && <fieldset className="space-y-2 border-t pt-4" disabled={busy || previewing || !!receipt}>
      <legend className="text-base font-medium">一并发布的同组看板</legend>
      {peers.map(peer => <label key={peer.dashboardId} className="flex items-center gap-2">
        <Checkbox checked={selectedPeers.includes(peer.dashboardId)} onCheckedChange={checked => {
          setSelectedPeers(ids => checked === true ? [...ids, peer.dashboardId] : ids.filter(id => id !== peer.dashboardId));
          setBatchCheck(null);
          setBatchError("");
        }} />
        <span>{peer.title}</span>
      </label>)}
      {!!selected.length && <Button variant="outline" disabled={previewing || busy || !!receipt} onClick={() => void previewBatch()}>
        {previewing ? "正在预览…" : "预览所选看板"}
      </Button>}
    </fieldset>}
    <section className="space-y-3 border-t pt-4">
      <h3 className="text-base font-medium">同步清单</h3>
      {checkError && <p role="alert" className="text-destructive">{checkError}</p>}
      {batchError && <p role="alert" className="text-destructive">{batchError}</p>}
      {summaries.map(({ dashboardId, summary }) => <dl key={dashboardId} className="space-y-3">
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">项目文件</dt>
          <dd>{summary.files.length ? <ul className="space-y-1 font-mono">{summary.files.map(file =>
            <li className="wrap-anywhere" key={file}>{file}</li>)}</ul> : "无"}</dd>
        </div>
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">看板定义</dt>
          <dd className="grid gap-1 sm:grid-cols-2 sm:gap-3"><span>{summary.title}</span><span className="text-xs">{summary.componentCount} 个组件</span></dd>
        </div>
        <div className="grid gap-1 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-3">
          <dt className="text-xs text-muted-foreground">数据快照</dt>
          <dd>{summary.datasets.length ? <ul className="space-y-1">{summary.datasets.map(dataset =>
            <li className="grid gap-1 sm:grid-cols-2 sm:gap-3" key={dataset.id}>
              <code className="wrap-anywhere">{dataset.id}</code><span className="text-xs">{dataset.rowCount} 行 · {dataset.fieldCount} 个字段</span>
            </li>)}</ul> : "无"}</dd>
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
      </dl>)}
      {!check && !checkError && <p role="status" className="text-muted-foreground">正在读取同步清单…</p>}
    </section>
    <section className="space-y-3 border-t pt-4">
      <h3 className="text-base font-medium">工作区目录</h3>
      {unavailable ? <p role="alert" className="text-destructive">无法读取工作区 {target}</p>
        : current?.dashboards.length ? <table className="w-full table-fixed text-left">
          <thead className="bg-muted text-xs"><tr>
            <th scope="col" className="w-1/5 px-3 py-2 font-medium">名称</th>
            <th scope="col" className="w-[16%] px-3 py-2 font-medium">分类</th>
            <th scope="col" className="w-[26%] px-3 py-2 font-medium">更新时间</th>
            <th scope="col" className="px-3 py-2 font-medium">发布地址</th>
          </tr></thead>
          <tbody className="divide-y">{current.dashboards.map(board => <tr key={board.dashboardId}>
            <td className="wrap-anywhere px-3 py-3 font-medium">{board.title}</td>
            <td className="wrap-anywhere px-3 py-3">{board.product}</td>
            <td className="px-3 py-3 tabular-nums">{dateLabel(board.contentUpdatedAt ?? board.updatedAt, undefined, "second")}</td>
            <td className="wrap-anywhere px-3 py-3 text-xs">{board.viewUrl || "—"}</td>
          </tr>)}</tbody>
        </table> : (current || !error) && <p className="text-muted-foreground">{current ? "暂无已发布页面" : target ? "正在读取目录…" : "请选择目标工作区"}</p>}
      {!canManage && <p role="status" className="text-muted-foreground">此工作区只有查看权限。</p>}
    </section>
    <Dialog open={confirmationOpen} onOpenChange={open => {
      if (!busy) setConfirmationOpen(open);
    }}>
      <DialogFooter className="border-t pt-4">
        <DialogTrigger asChild>
          <Button disabled={!receipt && !canPublish}>{receipt ? "发布回执" : "确认发布"}</Button>
        </DialogTrigger>
      </DialogFooter>
      <DialogContent showCloseButton={false} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="font-sans text-lg font-medium tracking-normal normal-case">
            {receipt ? "发布成功" : "确认发布"}
          </DialogTitle>
        </DialogHeader>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <dl className="grid gap-3">
          {receipt ? receipt.links.map(({ url, title }, index) => url && <div key={index} className="grid gap-1">
            <dt className="text-xs text-muted-foreground">{title ?? "发布链接"}</dt>
            <dd><a className="wrap-anywhere text-primary underline" href={url}
              target="_blank" rel="noreferrer" onClick={onOpenBrowser ? event => {
                event.preventDefault();
                void onOpenBrowser(url).catch(failure => setError(String(failure.message || failure)));
              } : undefined}>{url}</a></dd>
          </div>) : <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">目标工作区</dt>
            <dd>{target}</dd>
          </div>}
          {!receipt && (activeBatch || check?.dashboards) && <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">{wholeDashboard ? "发布页面" : "发布看板"}</dt>
            <dd>{summaries.map(({ summary }) => summary.title).join("、")}</dd>
          </div>}
          {!wholeDashboard && <div className="grid gap-1">
            <dt className="text-xs text-muted-foreground">目标文件夹</dt>
            <dd className="wrap-anywhere font-mono text-xs">{(receipt ? receipt.directory : folder) ?? "未提供"}</dd>
          </div>}
        </dl>
        <DialogFooter>
          {copyUrl && <Button variant="outline" onClick={async () => {
            try {
              await navigator.clipboard.writeText(copyUrl);
              setCopied(true);
              setError("");
            } catch {
              setError("无法复制，请选中发布链接并手动复制。");
            }
          }}>{copied ? "已复制" : "复制链接"}</Button>}
          <DialogClose asChild>
            <Button variant={receipt ? "default" : "outline"} disabled={busy}>{receipt ? "完成" : "取消"}</Button>
          </DialogClose>
          {!receipt && <Button disabled={!canPublish} onClick={() => void publish()}>{busy ? "正在发布…" : "确认发布"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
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
    {catalog?.unavailable?.map((name: string) => <p key={name} className="text-destructive">无法读取工作区 {name}</p>)}
    {catalog && !catalog.dashboards.length && <p>暂无已发布页面</p>}
    {[...groups].map(([workspace, products]) => <section key={workspace} className="space-y-3">
      <h3 className="font-medium">{workspace}</h3>
      {[...products].map(([product, items]) => <section key={product} className="space-y-3">
        <h4 className="font-medium">{product}</h4>
        {items.map((item) => <article key={item.dashboardId} className="space-y-2 border-b pb-3">
          <h5 className="font-medium">{item.title}</h5>
          <p>{item.updatedAt}</p>
          {!!item.preview?.length && <p>{item.preview.join("、")}</p>}
          <Button variant="outline" disabled={!webUrl(item.viewUrl)} onClick={() => {
            setSelected(item);
          }}>查看页面</Button>
        </article>)}
      </section>)}
    </section>)}
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open) { setSelected(null); } }}>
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
