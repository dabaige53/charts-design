import { useState } from "react";
import { Button } from "./ui";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./components/ui/dialog";
import type { Config } from "./types";

function LocalTime({ value }: { value?: string }) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return <>暂无记录</>;
  return <time dateTime={value}>{date.toLocaleString("zh-CN", { hour12: false, timeZoneName: "short" })}</time>;
}

export function DataUpdatedAt({ value }: { value?: string }) {
  return <p className="text-xs text-muted-foreground">数据更新时间 <LocalTime value={value} /></p>;
}

export function RefreshHistory({ logs }: { logs: Config[] }) {
  return <section className="space-y-2"><h3 className="font-medium">刷新记录</h3>
    {logs.length ? <ul>{logs.map((log, index) => <li key={index}>
      <LocalTime value={log.startedAt} /> · {log.trigger === "manual" ? "手动 · " : log.trigger === "scheduled" ? "定时 · " : ""}
      {log.status === "success" ? "成功" : "失败"} · {log.durationMs} ms{log.error ? ` · ${log.error}` : ""}
    </li>)}</ul> : <p>暂无刷新记录</p>}
  </section>;
}

export function PublishedRefresh() {
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<Config[] | null>(null);
  const [error, setError] = useState("");
  const history = async () => {
    setOpen(true);
    setLogs(null);
    setError("");
    try {
      const response = await fetch(new URL("refresh-history.json", location.href), { cache: "no-store" });
      if (!response.ok) throw Error("无法读取刷新记录");
      setLogs((await response.json()).logs);
    } catch (cause) { setError(String(cause)); }
  };
  return <><Button variant="outline" onClick={() => void history()}>刷新</Button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent>
      <DialogHeader><DialogTitle>刷新</DialogTitle></DialogHeader>
      <Button variant="outline" onClick={() => location.reload()}>读取最新数据</Button>
      {error ? <p role="alert">{error}</p> : logs ? <RefreshHistory logs={logs} /> : <p role="status">正在读取刷新记录…</p>}
    </DialogContent></Dialog></>;
}
