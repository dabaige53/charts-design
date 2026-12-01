import { DataUpdatedAt, RefreshHistory } from "./publication-refresh";
import React, { useEffect, useState } from "react";
import { Button } from "./ui";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { DashboardApp } from "./dashboard";
import { createVersionReader } from "./cos-client";
import type { Config, Document, ToolCall } from "./types";

function webUrl(value: string): string | null {
  try {
    const url = new URL(value, window.location.href);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function ReadOnlyPreview({ document }: { document: Document }) {
  const [reader, setReader] = useState<ReturnType<typeof createVersionReader> | null>(null);
  useEffect(() => {
    const value = createVersionReader({ ...document, staticFiles: undefined }, "");
    setReader(value);
    return () => value.destroy();
  }, [document]);
  return reader ? <DashboardApp initial={document} call={reader.call} readOnly staticMode
    annotationAccess={{ endpoint: "", scope: "", canRead: false, canAnnotate: false, canManageAnnotations: false }} />
    : <p>正在打开预览…</p>;
}

export function WorkspacePublish({ document, call, onOpenBrowser }: {
  document: Document; call: ToolCall; onOpenBrowser?: (url: string) => Promise<void>;
}) {
  const [targets, setTargets] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<Config | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [published, setPublished] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    call("workspace_targets", {}).then((result) => {
      if (!active) return;
      setTargets(result.workspaces.map((workspace: Config) => workspace.name));
      setTarget(result.defaultWorkspace || "");
    }).catch((failure) => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const url = published && webUrl(published.viewUrl);
  return <div className="space-y-4">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <label className="flex flex-col gap-2">
      工作区
      <select aria-label="发布工作区" className="h-8 border bg-background px-3" value={target}
        disabled={busy} onChange={(event) => setTarget(event.target.value)}>
        <option value="">选择工作区</option>
        {targets.map((name) => <option key={name} value={name}>{name}</option>)}
      </select>
    </label>
    <Button disabled={busy || !target} onClick={() => void run(async () => {
      setPreview(null);
      setPublished(null);
      const result = await call("workspace_preview", { dashboardId: document.id, expectedRevision: document.revision });
      setPreview(result);
      setPreviewOpen(true);
    })}>预览当前内容</Button>
    {preview && <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" onClick={() => setPreviewOpen(true)}>查看预览</Button>
      <Button disabled={busy || !target} onClick={() => void run(async () => {
        const result = await call("workspace_publish", {
          dashboardId: document.id, expectedRevision: document.revision,
          previewToken: preview.previewToken, targetWorkspace: target,
        });
        setPublished(result);
        setPreview(null);
      })}>确认发布</Button>
    </div>}
    {url && <p>只读链接 <a className="break-all text-primary underline" href={url}
      target="_blank" rel="noreferrer" onClick={onOpenBrowser ? (event) => {
        event.preventDefault();
        void run(() => onOpenBrowser(url));
      } : undefined}>{url}</a></p>}
    <Dialog open={previewOpen && !!preview} onOpenChange={setPreviewOpen}>
      <DialogContent className="h-[92vh] max-w-[96vw] overflow-y-auto sm:max-w-[96vw]">
        <DialogHeader><DialogTitle>发布预览</DialogTitle></DialogHeader>
        {preview && <ReadOnlyPreview document={preview.document as Document} />}
      </DialogContent>
    </Dialog>
  </div>;
}

export function WorkspaceCatalog({ call, onOpenBrowser }: { call: ToolCall; onOpenBrowser?: (url: string) => Promise<void> }) {
  const [catalog, setCatalog] = useState<Config | null>(null);
  const [selected, setSelected] = useState<Config | null>(null);
  const [seconds, setSeconds] = useState("");
  const [frameEpoch, setFrameEpoch] = useState(0);
  const [inspection, setInspection] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await work(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    let active = true;
    call("workspace_catalog", {}).then((result) => { if (active) setCatalog(result); })
      .catch((failure) => { if (active) setError(String(failure.message || failure)); });
    return () => { active = false; };
  }, [call]);
  const inspect = async (item: Config) => {
    const info = await call("workspace_inspect", { targetWorkspace: item.targetWorkspace, dashboardId: item.dashboardId });
    setInspection(info);
    setSeconds(String(info.intervalSeconds ?? 0));
  };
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
            setInspection(null);
          }}>查看页面</Button>
          {item.canManage && <Button variant="outline" disabled={busy} onClick={() => {
            setSelected(item);
            setInspection(null);
            void run(() => inspect(item));
          }}>管理</Button>}
        </article>)}
      </section>)}
    </section>)}
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open) { setSelected(null); setInspection(null); } }}>
      <DialogContent className="h-[92vh] max-w-[96vw] overflow-y-auto sm:max-w-[96vw]">
        <DialogHeader><DialogTitle>{selected?.title}</DialogTitle></DialogHeader>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {url && <><a href={url} target="_blank" rel="noreferrer" className="break-all text-primary underline"
          onClick={onOpenBrowser ? (event) => {
            event.preventDefault();
            void run(() => onOpenBrowser(url));
          } : undefined}>{url}</a>
          {canEmbed && <iframe key={frameEpoch} title={`${selected.title}只读页面`} src={url} sandbox="allow-scripts allow-same-origin"
            referrerPolicy="no-referrer" className="min-h-[50vh] w-full border" />}</>}
        {selected?.canManage && inspection && <section className="space-y-3">
          <DataUpdatedAt value={inspection.dataUpdatedAt} />
          <details open><summary>刷新</summary><div className="space-y-3 py-2">
            {inspection.collector && <>
              <Button disabled={busy} onClick={() => void run(async () => {
                try {
                  await call("workspace_collect", { targetWorkspace: selected.targetWorkspace, dashboardId: selected.dashboardId });
                  setFrameEpoch(epoch => epoch + 1);
                } finally { await inspect(selected); }
              })}>更新数据</Button>
              <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
                event.preventDefault();
                void run(async () => {
                  await call("workspace_schedule", { targetWorkspace: selected.targetWorkspace,
                    dashboardId: selected.dashboardId, intervalSeconds: Number(seconds) });
                  await inspect(selected);
                });
              }}>
                <label className="flex flex-col gap-1">定时刷新间隔（秒，0 表示关闭）
                  <input type="number" min="0" step="1" required value={seconds}
                    className="h-8 border bg-background px-3" onChange={event => setSeconds(event.target.value)} />
                </label>
                <Button type="submit" variant="outline" disabled={busy || !seconds || !Number.isSafeInteger(Number(seconds)) || Number(seconds) < 0 || Number(seconds) === (inspection.intervalSeconds ?? 0)}>保存设置</Button>
              </form>
            </>}
            <RefreshHistory logs={inspection.logs} />
          </div></details>
          {inspection.collector && <details><summary>采集配置</summary>
            <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(inspection.collector, null, 2)}</pre></details>}
          {inspection.sources && <details><summary>数据来源</summary>
            <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(inspection.sources, null, 2)}</pre></details>}
          <h3 className="font-medium">文件</h3>
          {Object.entries(inspection.files as Record<string, string>).map(([path, text]) =>
            <details key={path}><summary>{path}</summary><pre className="overflow-auto whitespace-pre-wrap">{text}</pre></details>)}
        </section>}
      </DialogContent>
    </Dialog>
  </div>;
}
