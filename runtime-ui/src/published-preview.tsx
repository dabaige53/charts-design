import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
import { ChoiceSelect } from "./controls";
import { TooltipProvider } from "./components/ui/tooltip";
import type { Document, ToolCall } from "./types";

async function readDocument(): Promise<Document> {
  const response = await fetch(new URL("document.json", location.href), { cache: "no-store" });
  if (!response.ok) throw Error("无法读取已发布的看板");
  return response.json();
}

function PublishedPage({ initial }: { initial: Document }) {
  const [doc, setDoc] = useState(initial);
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
  const queryCall: ToolCall | undefined = endpoint ? async (name, args) => {
    const action = name === "dashboard_save_query" ? "save" : "list";
    const response = await fetch(new URL(`${endpoint}/${action}`, location.href), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error?.message ?? "无法读取或保存查询");
    return result;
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
  return <PreviewPage document={doc} published collectionCall={collectionCall} queryCall={queryCall} navigation={navigation} />;
}

const root = createRoot(document.getElementById("root")!);
void readDocument().then(doc => {
  document.title = doc.manifest.title;
  root.render(<TooltipProvider><PublishedPage initial={doc} /></TooltipProvider>);
}).catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
