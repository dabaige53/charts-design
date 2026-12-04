import { useState } from "react";
import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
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
  return <PreviewPage document={doc} published collectionCall={collectionCall} />;
}

const root = createRoot(document.getElementById("root")!);
void readDocument().then(doc => {
  document.title = doc.manifest.title;
  root.render(<TooltipProvider><PublishedPage initial={doc} /></TooltipProvider>);
}).catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
