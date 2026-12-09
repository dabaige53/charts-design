import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
import { ChoiceSelect } from "./controls";
import { TooltipProvider } from "./components/ui/tooltip";
import { Toaster } from "sonner";
import type { Config, Document, ToolCall } from "./types";

type PublishedDocument = Document & { dataQueryEndpoint: string };

async function readDocument(): Promise<PublishedDocument> {
  const response = await fetch(new URL("document.json", location.href), { cache: "no-store" });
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
    if (update) setDoc(await readDocument());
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
    const path = action === "dashboard_saved_queries" ? "list" : action === "dashboard_save_query" ? "save" : action;
    return post(`${endpoint}/${path}`, args);
  } : undefined;
  const peers = doc.publishedPeers ?? [];
  const navigation = peers.length > 0 && <ChoiceSelect
    label="切换看板" labelHidden value={doc.id}
    options={[{ value: doc.id, label: doc.manifest.title }, ...peers.map(peer => ({
      value: peer.id, label: peer.title,
    }))]}
    onChange={id => {
      const peer = peers.find(peer => peer.id === id);
      if (peer) location.assign(peer.viewUrl);
    }} />;
  return <><PreviewPage document={doc} published collectionCall={collectionCall} queryCall={queryCall}
    dataCall={queryData}
    exportData={async args => (await requestData("dataset_export", args)).blob()}
    tableSettingsCall={doc.readerTableSettingsEndpoint ? post : undefined} navigation={navigation} /><Toaster /></>;
}

const root = createRoot(document.getElementById("root")!);
void readDocument().then(doc => {
  document.title = doc.manifest.title;
  root.render(<TooltipProvider><PublishedPage initial={doc} /></TooltipProvider>);
}).catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
