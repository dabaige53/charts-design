import React, { useEffect, useState } from "react";
import { Button } from "./ui";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { PreviewPage } from "./preview-page";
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

export function WorkspacePublish({ document, call, onOpenBrowser }: {
  document: Document; call: ToolCall; onOpenBrowser?: (url: string) => Promise<void>;
}) {
  const [targets, setTargets] = useState<string[]>([]);
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<Config | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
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
    <Button disabled={busy || !target} onClick={() => {
      if (preview) {
        setPreviewOpen(true);
        return;
      }
      void run(async () => {
        setPublishedUrl(null);
        setPreview(await call("workspace_preview", { dashboardId: document.id, expectedRevision: document.revision }));
        setPreviewOpen(true);
      });
    }}>预览当前内容</Button>
    {publishedUrl && <p>预览链接 <a className="break-all text-primary underline" href={publishedUrl}
      target="_blank" rel="noreferrer" onClick={onOpenBrowser ? (event) => {
        event.preventDefault();
        void onOpenBrowser(publishedUrl).catch(e => setError(String(e.message || e)));
      } : undefined}>{publishedUrl}</a></p>}
    <Dialog open={previewOpen && !!preview} onOpenChange={(open) => { if (!busy) setPreviewOpen(open); }}>
      <DialogContent aria-describedby={undefined} showCloseButton={!busy}
        className="h-[92vh] max-w-[96vw] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[96vw]">
        <DialogHeader><DialogTitle className="font-medium tracking-normal normal-case">发布到 {target}</DialogTitle></DialogHeader>
        <div className="overflow-y-auto">{preview && <PreviewPage document={preview.document as Document} />}</div>
        <DialogFooter>
          {preview && <Button disabled={busy || !target} onClick={() => void run(async () => {
            try {
              const result = await call("workspace_publish", {
                dashboardId: document.id, expectedRevision: document.revision,
                previewToken: preview.previewToken, targetWorkspace: target,
              });
              const url = webUrl(result.viewUrl);
              if (!url) throw Error("发布成功，但服务未返回有效的预览链接。");
              setPublishedUrl(url);
            } finally {
              setPreviewOpen(false);
              setPreview(null);
            }
          })}>{busy ? "正在发布…" : "确认发布"}</Button>}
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
            referrerPolicy="no-referrer" className="min-h-[50vh] w-full border" />}</>}
      </DialogContent>
    </Dialog>
  </div>;
}
