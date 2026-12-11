import { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
import { ChoiceSelect } from "./controls";
import { TooltipProvider } from "./components/ui/tooltip";
import { Toaster } from "sonner";
import { RecoveryAlert } from "./recovery-alert";
import { expandRecords } from "../shared/tool-result.mjs";
import type { Config, Document, ToolCall } from "./types";

type PublishedDocument = Document & { dataQueryEndpoint: string };

function initialPageFromUrl(): string | undefined {
  const value = new URLSearchParams(window.location.search).get("page")?.trim();
  return value || undefined;
}

async function readDocument(pageId?: string): Promise<PublishedDocument> {
  const target = pageId
    ? new URL(`pages/${encodeURIComponent(pageId)}/page.json`, window.location.href)
    : new URL("page.json", window.location.href);
  const response = await fetch(target, { cache: "no-store" });
  if (!response.ok) throw Object.assign(Error("无法读取已发布的看板"), { status: response.status });
  const document = await response.json();
  if (!document.dataQueryEndpoint) throw Error("看板需要通过当前发布流程发布");
  return expandRecords(document);
}

export function PublishedPage({ initial }: { initial: PublishedDocument }) {
  const [doc, setDoc] = useState(initial);
  const current = useRef(initial);
  const expired = useRef<PublishedDocument | null>(null);
  const pageRequest = useRef(0);
  const [loadingPage, setLoadingPage] = useState(false);
  const [publicationChanged, setPublicationChanged] = useState(false);
  const [pageError, setPageError] = useState<{ message: string; pageId: string; recoverRemoved: boolean }>();

  async function loadPage(pageId: string, recoverRemoved = false) {
    const request = ++pageRequest.current;
    setLoadingPage(true);
    setPageError(undefined);
    try {
      let next: PublishedDocument;
      try {
        next = await readDocument(pageId);
      } catch (error) {
        if (!recoverRemoved || (error as { status?: number }).status !== 404) throw error;
        next = await readDocument();
      }
      if (request !== pageRequest.current) return;
      if (next.id !== current.current.id) {
        const url = new URL(window.location.href);
        if (next.id === pageId) url.searchParams.set("page", next.id);
        else url.searchParams.delete("page");
        window.history.replaceState(null, "", url);
      }
      document.title = next.manifest.title;
      current.current = next;
      expired.current = null;
      setDoc(next);
      setPublicationChanged(false);
    } catch (error) {
      if (request === pageRequest.current)
        setPageError({ message: (error as Error).message, pageId, recoverRemoved });
    } finally {
      if (request === pageRequest.current) setLoadingPage(false);
    }
  }

  const onPublicationChanged = useCallback(() => {
    if (current.current !== doc) return;
    expired.current = doc;
    setPublicationChanged(true);
  }, [doc]);
  const isCurrentPublication = useCallback(() => current.current === doc && expired.current !== doc, [doc]);
  const readError = useCallback(async (response: Response, fallback: string) => {
    const result = response.headers.get("content-type")?.includes("application/json")
      ? await response.json() : {};
    if (result.error?.code === "PUBLICATION_CHANGED") onPublicationChanged();
    return Object.assign(Error(result.error?.message ?? fallback), { code: result.error?.code });
  }, [onPublicationChanged]);
  const dataQueryEndpoint = doc.dataQueryEndpoint;
  const requestData = useCallback(async (name: string, args: Config) => {
    if (!isCurrentPublication())
      throw Object.assign(Error("页面版本已更新，请加载最新版本。"), { code: "PUBLICATION_CHANGED" });
    const response = await fetch(new URL(`${dataQueryEndpoint}/${name}`, window.location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!response.ok) throw await readError(response, "无法查询看板数据");
    return response;
  }, [dataQueryEndpoint, isCurrentPublication, readError]);
  const queryData = useCallback<ToolCall>(async (name, args) =>
    (await requestData(name, args ?? {})).json(), [requestData]);
  const collectionCall: ToolCall = async name => {
    const update = name === "workspace_reader_collect";
    const request = pageRequest.current;
    const response = await fetch(new URL("collection", window.location.href), {
      method: update ? "POST" : "GET",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message ?? "无法读取或更新采集数据");
    if (update && request === pageRequest.current && current.current === doc && !loadingPage)
      await loadPage(doc.id, true);
    return {
      ...result,
      dashboardId: result.dashboardId ?? doc.dashboardId,
      targetWorkspace: result.targetWorkspace ?? window.location.host,
    };
  };
  const endpoint = doc.savedQueriesEndpoint;
  const post: ToolCall = async (path, args) => {
    if (!isCurrentPublication()) throw Error("页面版本已更新，请重试。");
    const response = await fetch(new URL(path, window.location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!response.ok) throw await readError(response, "操作未能完成");
    return response.json();
  };
  const queryCall: ToolCall | undefined = endpoint ? async (action, args) => {
    const path = action === "page_saved_queries" ? "list" : action === "page_save_query" ? "save" : action;
    const result = await post(`${endpoint}/${path}`, args);
    return action === "delete" && result.deleted === true ? { ...result, saved: true } : result;
  } : undefined;
  const pages = doc.pages ?? [];
  const navigation = pages.length > 1 && <ChoiceSelect
    label="切换页面" labelHidden value={doc.id} disabled={loadingPage}
    options={pages.map(page => ({ value: page.id, label: page.title }))}
    onChange={pageId => { void loadPage(pageId); }} />;
  const tableSettingsEndpoint = doc.tableSettingsEndpoint ?? doc.readerTableSettingsEndpoint;
  return <>{publicationChanged && <RecoveryAlert title="看板已更新" message="重新加载后可继续使用当前页面。"
    onRetry={() => void loadPage(doc.id, true)} retryLabel="加载最新版本" busy={loadingPage} />}
    {pageError && <RecoveryAlert title="页面未能加载" message={pageError.message}
      onRetry={() => void loadPage(pageError.pageId, pageError.recoverRemoved)} busy={loadingPage} />}
    <PreviewPage document={doc} published collectionCall={collectionCall} queryCall={queryCall}
    onPublicationChanged={onPublicationChanged} isCurrentPublication={isCurrentPublication}
    dataCall={queryData}
    exportData={async args => {
      const response = await requestData("dataset_export", args);
      if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/csv")
        throw Error("服务端未返回 CSV 文件，请重试。");
      return response.blob();
    }}
    tableSettingsCall={tableSettingsEndpoint ? post : undefined}
    navigation={navigation} /><Toaster /></>;
}

const container = document.getElementById("root");
if (container) {
  const root = createRoot(container);
  void readDocument(initialPageFromUrl()).then(doc => {
    document.title = doc.manifest.title;
    root.render(<TooltipProvider><PublishedPage initial={doc} /></TooltipProvider>);
  }).catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
}
