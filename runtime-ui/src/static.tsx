import { useEffect, useState } from "react";
import { createStaticClient } from "../../runtime-ui/shared/static-client.mjs";
import { DashboardApp } from "./dashboard";
import { DashboardGrid } from "./grid";
import { ComponentView } from "./component-view";
import { AnalyticalReportPage, ReportView } from "./report";
import { Alert, AlertDescription } from "./components/ui/alert";
import type { Document, ToolCall } from "./types";

export function SnapshotApp({ document: doc }: { document: Document }) {
  if (doc.manifest.viewMode === "report") {
    return <AnalyticalReportPage document={doc} component={(id) => <ComponentView document={doc} id={id} reading />} />;
  }
  const component = (id: string) => <ComponentView document={doc} id={id} />;
  return (
    <main className="p-6">
      <h1 className="mb-2 text-2xl font-medium text-brand">
        {doc.manifest.title}
      </h1>
      <p className="mb-5 text-sm text-muted-foreground">
        当前视图快照 · 版本 {doc.revision}
      </p>
      {doc.manifest.viewMode === "filtered-report" ? (
        <ReportView document={doc} component={component} />
      ) : (
        <DashboardGrid document={doc} editing={false} onLayoutChange={() => {}}>
          {component}
        </DashboardGrid>
      )}
    </main>
  );
}
export function StaticSite() {
  const [state, setState] = useState<{ doc: Document; call: ToolCall } | null>(
      null,
    ),
    [error, setError] = useState("");
  useEffect(() => {
    let live = true,
      clients: ReturnType<typeof createStaticClient>[] = [];
    const earlyDocument: Promise<Response | null> | undefined = window.__chartsBoot?.documentRequest;
    if (earlyDocument) delete window.__chartsBoot.documentRequest;
    void Promise.resolve(earlyDocument)
      .then((response) => response ?? fetch(new URL("document.json", location.href)))
      .then(async (response) => {
        if (!response.ok) throw Error(`网页数据加载失败（${response.status}）`);
        const doc = (await response.json()) as Document;
        const pages: { id: string; title: string; path: string }[] = doc.staticPages || [{ id: doc.id, title: doc.manifest.title, path: "document.json" }];
        const documents = new Map<string, Document>([[doc.id, doc]]);
        const queries = new Map<string, ReturnType<typeof createStaticClient>>();
        const load = async (id: string) => {
          const page = pages.find((item) => item.id === id);
          if (!page) throw Error("页面不在此分享中");
          let value = documents.get(id);
          if (!value) {
            const response = await fetch(new URL(page.path, location.href));
            if (!response.ok) throw Error(`网页数据加载失败（${response.status}）`);
            value = await response.json() as Document;
            documents.set(id, value);
          }
          return value;
        };
        const queryFor = async (id: string) => {
          const current = await load(id);
          let query = queries.get(id);
          if (!query) {
            const page = pages.find((item) => item.id === id)!;
            const assetBase = new URL(window.__chartsBoot?.assetBase ?? "", location.href);
            query = createStaticClient(current, new URL(page.path, location.href).href, new URL("static-worker.js", assetBase).href);
            queries.set(id, query);
            clients.push(query);
          }
          return { current, query };
        };
        const call: ToolCall = async (name, args = {}) => {
          if (name === "dashboard_list")
            return { dashboards: pages };
          if (name === "dashboard_get" || name === "dashboard_preview")
            return { document: await load(args.dashboardId || doc.id) };
          if (name === "dashboard_save_query" || name === "dashboard_saved_queries") {
            const current = await load(args.dashboardId || doc.id);
            const save = name === "dashboard_save_query";
            if (!current.publication) {
              // Standalone exports have no server. The history component reads this browser's entries.
              if (!save) return { queries: [] };
              const key = `charts-design:query:${JSON.stringify([current.id, null, args.tableId])}:${args.name}`;
              if (localStorage.getItem(key) !== null) throw Error("已有同名查询，请换一个名称。");
              localStorage.setItem(key, JSON.stringify(args.conditions));
              return { saved: true };
            }
            const url = new URL("api/queries", location.href);
            if (!save) url.search = new URLSearchParams(args).toString();
            const response = await fetch(url, save ? {
              method: "POST", credentials: "same-origin", cache: "no-store",
              headers: { "Content-Type": "application/json" }, body: JSON.stringify(args),
            } : { credentials: "same-origin", cache: "no-store" });
            const value = await response.json();
            if (!response.ok) throw Error(value.error?.message ?? "无法访问共享查询");
            return value;
          }
          const { current, query } = await queryFor(args.dashboardId || doc.id);
          if (name === "runtime_info")
            return { dashboardRevision: current.revision };
          if (name === "dashboard_view") return query.query(args);
          if (name === "component_data") return query.query({ ...args, detail: true });
          if (name === "dashboard_filter_options")
            return query.query({ ...args, filters: [] });
          if (name === "semantic_inspect") {
            const component = current.manifest.components[args.componentId],
              ids = component.binding
                ? Object.values(component.binding.measures)
                : component.measures || [];
            return {
              component,
              metrics: Object.fromEntries(
                ids.map((id: any) => [id, current.manifest.metrics[id]]),
              ),
            };
          }
          if (name === "dataset_export") {
            const result = await query.query({
              ...args,
              componentIds: [args.componentId],
              export: { columns: args.columns },
              tableStates: {
                [args.componentId]: {
                  keyword: args.search,
                  sortCol: args.sort?.[0]?.field,
                  sortDir: args.sort?.[0]?.direction,
                },
              },
            });
            const bytes = new TextEncoder().encode("\ufeff" + result.csv);
            let text = "";
            for (let offset = 0; offset < bytes.length; offset += 16384)
              text += String.fromCharCode(
                ...bytes.subarray(offset, offset + 16384),
              );
            return {
              export: {
                filename: args.componentId + ".csv",
                mimeType: "text/csv",
                content: btoa(text),
              },
            };
          }
          throw Error("独立静态网页不支持此操作。请回到本项目 MCP。");
        };
        const selectedId = new URLSearchParams(location.search).get("dashboardId") || doc.id;
        const selectedDocument = await load(selectedId);
        if (live) setState({ doc: selectedDocument, call });
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
      clients.forEach((client) => client.destroy());
    };
  }, []);
  if (error)
    return (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  if (!state)
    return (
      <p role="status" className="p-6">
        正在加载网页…
      </p>
    );
  return (
    <DashboardApp
      initial={state.doc}
      call={state.call}
      readOnly
      staticMode
      annotationsInitiallyOpen={state.doc.annotationsOpen === true}
      onFullscreen={
        document.fullscreenEnabled
          ? () => {
              const action = document.fullscreenElement
                ? document.exitFullscreen()
                : document.documentElement.requestFullscreen();
              void action.catch((error) => setError(String(error)));
            }
          : undefined
      }
    />
  );
}
