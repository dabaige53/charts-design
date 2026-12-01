import { Component, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { Toaster } from "sonner";
import { DashboardApp } from "./dashboard";
import { SnapshotApp, StaticSite } from "./static";
import { RecoveryAlert } from "./recovery-alert";
import { TooltipProvider } from "./components/ui/tooltip";
import { createProjectContext } from "../../runtime-ui/shared/project-context.mjs";
import { resolveToolResult } from "../../runtime-ui/shared/tool-result.mjs";
import { createToolQueue } from "../../runtime-ui/shared/request-queue.mjs";
import { browserDownload, type Download } from "./host";
import { WebAccess } from "./web-access";
import { createCosTools } from "./cos-client";
import { WorkspaceCatalog } from "./workspace-center";
import { Button } from "./ui";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import type { AnnotationAccess, Config, Document, ToolCall } from "./types";
declare const WEB_BUILD: boolean;
const boot = window.__chartsBoot || { mode: "mcp" };
let app: App | undefined;
const webTokenKey = `charts-design-token:${boot.apiBase || "/api/tools/"}:${boot.projectRoot || ""}:${boot.dashboardId || ""}`;
function readWebToken() {
  if (boot.mode !== "web") return "";
  const stored = sessionStorage.getItem(webTokenKey) || "";
  const fragment = location.hash.slice(1);
  const token =
    new URLSearchParams(fragment).get("token") ||
    (!stored && /^[A-Za-z0-9_.-]{33,}$/.test(fragment) ? fragment : "");
  if (token) {
    sessionStorage.setItem(webTokenKey, token);
    history.replaceState(history.state, "", location.pathname + location.search);
  }
  return token || stored;
}
let webToken = readWebToken();
const annotationHeaders = (): Record<string, string> => webToken ? { Authorization: "Bearer " + webToken } : {};
const browserAnnotationsOnly: AnnotationAccess = {
  endpoint: "", canRead: false, canAnnotate: false, canManageAnnotations: false, scope: "mcp-browser",
};
class WebAuthError extends Error {}
const queue = createToolQueue();
// Editors immediately consume the updated document; Agent calls default to receipts.
const documentWrites = new Set([
  "dashboard_create", "dashboard_patch", "dashboard_restore",
  "dataset_import", "dataset_attach", "query_execute",
  "dashboard_migrate", "dashboard_migration_rollback",
]);
const send = (name: string, args: Config) =>
  queue(name, async () => {
    if (boot.mode === "mcp") {
      if (!app) throw Error("MCP 宿主尚未连接");
      return app.callServerTool({
        name,
        arguments: documentWrites.has(name) ? { ...args, responseMode: "full" } : args,
      });
    }
    const response = await fetch((boot.apiBase || "/api/tools/") + name, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + webToken,
      },
      body: JSON.stringify(args),
    });
    const value = await response.json();
    if (response.status === 401) throw new WebAuthError();
    if (!response.ok) throw Object.assign(Error(value.error?.message || "请求失败"), { code: value.error?.code });
    return value;
  }, args);
const context = createProjectContext(send);
const remoteCall: ToolCall = async (name, args = {}) =>
  resolveToolResult(
    await context.call(name, args),
    (name: string, args: Config) => context.call(name, args),
  );
const cosTools = createCosTools(remoteCall, (boot.apiBase || "").split("/api/")[0] + "/assets/static-worker.js",
  () => ({ Authorization: "Bearer " + webToken }));
const call: ToolCall = boot.mode === "web" ? cosTools.call : remoteCall;
const openBrowser = async (url: string) => {
  if (boot.mode === "mcp") {
    if (!app) throw Error("宿主尚未连接，请重新打开预览");
    const result = await app.openLink({ url });
    if (result.isError) throw Error("浏览器未打开，请使用预览回执中的浏览器链接");
  } else window.open(url, "_blank", "noopener,noreferrer");
};
const download: Download = async (file) => {
  if (boot.mode !== "mcp") return browserDownload(file);
  if (!app?.getHostCapabilities()?.downloadFile)
    throw Error("当前 MCP 宿主不支持文件下载。文件仍保存在项目导出目录。");
  const bytes = new Uint8Array(await file.blob.arrayBuffer());
  let content = "";
  for (let offset = 0; offset < bytes.length; offset += 16384)
    content += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  const result = await app.downloadFile({
    contents: [
      {
        type: "resource",
        resource: {
          uri: "file:///" + encodeURIComponent(file.name),
          mimeType: file.mimeType,
          blob: btoa(content),
        },
      },
    ],
  });
  if (result.isError) throw Error("宿主未完成下载，请重新操作。");
};
class RenderBoundary extends Component<
  { children: ReactNode },
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message || String(error) };
  }
  render() {
    if (this.state.error)
      return (
        <RecoveryAlert
          className="m-6"
          title="页面暂时无法显示"
          message={this.state.error}
          retryLabel="重新打开页面"
          onRetry={() => location.reload()}
        />
      );
    return this.props.children;
  }
}
function Root() {
  const [doc, setDoc] = useState<Document | null>(boot.document || null),
    [error, setError] = useState(""),
    [accessRequired, setAccessRequired] = useState(false),
    [attempt, setAttempt] = useState(0),
    [fullscreen, setFullscreen] = useState(false),
    [hostFullscreen, setHostFullscreen] = useState(false),
    [emptyProject, setEmptyProject] = useState(false),
    [contextReady, setContextReady] = useState(false),
    [catalogOpen, setCatalogOpen] = useState(false);
  useEffect(() => {
    if (boot.mode === "snapshot" || boot.mode === "static") return;
    setError("");
    let live = true;
    const receive = async (result: any, preloaded = false) => {
      try {
        context.accept(result);
        if (live) setContextReady(true);
        const value = await resolveToolResult(
          result,
          (name: string, args: Config) => context.call(name, args),
        );
        if (live && value.document) {
          if (preloaded && boot.mode === "web") cosTools.acceptDocument(value.document);
          setError("");
          setDoc((current) =>
            current &&
            current.id === value.document.id &&
            current.revision > value.document.revision
              ? current
              : { ...value.document, ...(value.browserLinks ? { browserLinks: value.browserLinks } : {}) },
          );
        }
      } catch (e) {
        if (live) {
          if (e instanceof WebAuthError) setAccessRequired(true);
          else setError(String(e));
        }
      }
    };
    if (boot.mode === "mcp" && !WEB_BUILD) {
      void import("@modelcontextprotocol/ext-apps").then(async ({ App }) => {
        if (!live) return;
        const connection = new App(
          { name: "charts-design UI", version: "0.1.0" },
          { availableDisplayModes: ["inline", "fullscreen"] },
        );
        app = connection;
        const updateDisplays = () => {
          const host = connection.getHostContext();
          setHostFullscreen(host?.displayMode === "fullscreen");
          setFullscreen(!!host?.availableDisplayModes?.includes("fullscreen"));
        };
        connection.ontoolresult = receive;
        connection.onteardown = async () => {
          live = false;
          return {};
        };
        connection.onhostcontextchanged = updateDisplays;
        await connection.connect();
        if (live) updateDisplays();
      }).catch((e) => {
        if (live) setError(String(e));
      });
    } else {
      context.accept({ projectRoot: boot.projectRoot ?? null });
      setFullscreen(document.fullscreenEnabled);
      if (!boot.document)
        void (async () => {
          const id = boot.dashboardId || new URLSearchParams(location.search).get("dashboardId") ||
            (await call("dashboard_list")).dashboards[0]?.id;
          if (id) {
            const earlyPreview = window.__chartsInitialPreview;
            delete window.__chartsInitialPreview;
            const preview = earlyPreview && id === boot.dashboardId ? await earlyPreview : null;
            if (preview) await receive(preview, true);
            else await receive(await call(boot.readOnly ? "dashboard_preview" : "dashboard_get", { dashboardId: id }));
          }
          else if (live)
            setEmptyProject(true);
        })().catch((e) => {
          if (live) {
            if (e instanceof WebAuthError) setAccessRequired(true);
            else setError(String(e));
          }
        });
    }
    return () => {
      live = false;
      void app?.close();
    };
  }, [attempt]);
  useEffect(() => {
    if (
      !doc ||
      boot.mode === "snapshot" ||
      boot.mode === "static" ||
      boot.idleTimeout === null
    )
      return;
    const interval = setInterval(() => {
      if (document.visibilityState === "visible")
        void call("runtime_keepalive").catch((e) => setError(String(e)));
    }, 20000);
    return () => clearInterval(interval);
  }, [!!doc]);
  window.__chartsReady = async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  };
  if (boot.mode === "snapshot") return <SnapshotApp document={boot.document} />;
  if (boot.mode === "static") return <StaticSite />;
  if (accessRequired && !doc) return <WebAccess onAccess={(token) => {
    cosTools.destroy();
    webToken = token;
    sessionStorage.setItem(webTokenKey, token);
    setAccessRequired(false);
    setAttempt((value) => value + 1);
  }} />;
  if (error && !doc)
    return (
      <RecoveryAlert
        className="m-6"
        title="看板数据未能加载"
        message={error}
        onRetry={() => setAttempt((value) => value + 1)}
        retryLabel="重新连接并加载"
      />
    );
  if (!doc)
    return (
      <div className="space-y-4 p-8">
        <p role="status" className="text-muted-foreground">
          {emptyProject ? "尚无看板，请通过本项目 MCP 创建。" : "正在等待本项目 MCP 的看板数据…"}
        </p>
        {!boot.readOnly && (emptyProject || contextReady) && <>
          <Button onClick={() => setCatalogOpen(true)}>工作区目录</Button>
          <Dialog open={catalogOpen} onOpenChange={setCatalogOpen}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
              <DialogHeader><DialogTitle>工作区目录</DialogTitle></DialogHeader>
              <WorkspaceCatalog call={call} onOpenBrowser={openBrowser} />
            </DialogContent>
          </Dialog>
        </>}
      </div>
    );
  const full = fullscreen
    ? () => {
        const action = app
          ? app.requestDisplayMode({
              mode:
                app.getHostContext()?.displayMode === "fullscreen"
                  ? "inline"
                  : "fullscreen",
            })
          : document.fullscreenElement
            ? document.exitFullscreen()
            : document.documentElement.requestFullscreen();
        void action.catch((e) => setError(String(e)));
      }
    : undefined;
  return (
    <>
    {error && <RecoveryAlert className="m-4" title="操作未完成" message={error} onRetry={() => setError("")} retryLabel="返回看板" />}
    <DashboardApp
      buildId={boot.uiBuildId}
      initial={doc}
      call={call}
      download={download}
      readOnly={!!boot.readOnly}
      onFullscreen={full}
      pageFullscreen={hostFullscreen}
      primaryFilterIds={boot.primaryFilterIds}
      projectRoot={context.projectRoot}
      annotationAccess={boot.annotationAccess || doc.annotationAccess || (boot.mode === "mcp" ? browserAnnotationsOnly : undefined)}
      annotationHeaders={annotationHeaders}
      browserAnnotationUrl={doc.browserLinks?.viewUrl || boot.browserLinks?.viewUrl}
      annotationsInitiallyOpen={boot.annotationsOpen === true}
      publicationApiBase={boot.publicationApiBase}
      browserWorkspaceUrl={doc.browserLinks?.editUrl || boot.browserLinks?.editUrl}
      onOpenBrowser={openBrowser}
    />
    </>
  );
}
export const applicationRoot = createRoot(document.getElementById("root")!);
applicationRoot.render(
  <RenderBoundary>
    <TooltipProvider>
      <Root />
      <Toaster closeButton />
    </TooltipProvider>
  </RenderBoundary>,
);
