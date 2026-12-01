import { createRoot } from "react-dom/client";
import { PreviewPage } from "./preview-page";
import { TooltipProvider } from "./components/ui/tooltip";
import type { Document } from "./types";

const root = createRoot(document.getElementById("root")!);
async function openPreview() {
  const response = await fetch(new URL("document.json", location.href), { cache: "no-store" });
  if (!response.ok) throw Error("无法读取已发布的看板");
  const doc: Document = await response.json();
  document.title = doc.manifest.title;
  root.render(<TooltipProvider><PreviewPage document={doc} /></TooltipProvider>);
}
void openPreview().catch(error => root.render(<p role="alert">{String(error.message || error)}</p>));
