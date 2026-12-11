import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
import { ChoiceSelect } from "./controls";
import { TooltipProvider } from "./components/ui/tooltip";
import { Toaster } from "sonner";
import type { Config, Document, ToolCall } from "./types";

type PublishedDocument = Document & { dataQueryEndpoint: string };

function initialPageFromUrl(): string | undefined {
  const value = new URLSearchParams(location.search).get("page")?.trim();
  return value || undefined;
}

async function readDocument(pageId?: string): Promise<PublishedDocument> {
  const target = pageId
    ? new URL(`pages/${encodeURIComponent(pageId)}/page.json`, location.href)
    : new URL("page.json", location.href);
  const response = await fetch(target, { cache: "no-store" });
  if (!response.ok) throw Error("无法读取已发布的看板");
  const document = await response.json();
  if (!document.dataQueryEndpoint) throw Error("看板需要通过当前发布流程发布");
  return document;
}

function PublishedPage({ initial }: { initial: PublishedDocument }) {
  const [doc, setDoc] = useState(initial);
  const dataQueryEndpoint = doc.dataQueryEndpoint;
  const requestData = useCallback(async (name: string, args: Config) => {
    const response = await fetch(new URL(`${dataQueryEndpoint}/${name}`, location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!response.ok) {
      const result = await response.json();
      throw Error(result.error?.message ?? "无法查询看板数据");
    }
    return response;
  }, [dataQueryEndpoint]);
  const queryData = useCallback<ToolCall>(async (name, args) =>
    (await requestData(name, args ?? {})).json(), [requestData]);
  const collectionCall: ToolCall = async name => {
    const update = name === "workspace_reader_collect";
    const response = await fetch(new URL("collection", location.href), {
      method: update ? "POST" : "GET",
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message ?? "无法读取或更新采集数据");
    if (update) setDoc(await readDocument(doc.id));
    return update ? result : { ...result, targetWorkspace: location.host };
  };
  const endpoint = doc.savedQueriesEndpoint;
  const post: ToolCall = async (path, args) => {
    const response = await fetch(new URL(path, location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message ?? "操作未能完成");
    return result;
  };
  const queryCall: ToolCall | undefined = endpoint ? (action, args) => {
    const path = action === "page_saved_queries" ? "list" : action === "page_save_query" ? "save" : action;
    return post(`${endpoint}/${path}`, args);
  } : undefined;
  const pages = doc.pages ?? [];
  const navigation = pages.length > 1 && <ChoiceSelect
    label="切换页面" labelHidden value={doc.id}
    options={pages.map(page => ({ value: page.id, label: page.title }))}
    onChange={pageId => {
      void readDocument(pageId).then(next => {
        const nextUrl = new URL(location.href);
        nextUrl.searchParams.set("page", pageId);
        history.replaceState(null, "", nextUrl.toString());
        document.title = next.manifest.title;
        setDoc(next);
      });
    }} />;
  const tableSettingsEndpoint = doc.tableSettingsEndpoint ?? doc.readerTableSettingsEndpoint;
  return <><PreviewPage document={doc} published collectionCall={collectionCall} queryCall={queryCall}
    dataCall={queryData}
    exportData={async args => (await requestData("dataset_export", args)).blob()}
    tableSettingsCall={tableSettingsEndpoint ? (_, args) => post(tableSettingsEndpoint, args) : undefined}
    navigation={navigation} /><Toaster /></>;
}

const root = createRoot(document.getElementById("root")!);
void readDocument(initialPageFromUrl()).then(doc => {
  document.title = doc.manifest.title;
  root.render(<TooltipProvider><PublishedPage initial={doc} /></TooltipProvider>);
}).catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
