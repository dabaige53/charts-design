import { useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Button } from "./ui";
import type { Config, ToolCall } from "./types";

function dateLabel(value?: string) {
  if (!value) return "暂无";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "暂无";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DataUpdatedAt({ value }: { value?: string }) {
  return <p className="text-xs text-muted-foreground">数据更新时间 <time dateTime={value}>{dateLabel(value)}</time></p>;
}

const intervals = new Map([[300,"每 5 分钟"],[900,"每 15 分钟"],[1800,"每 30 分钟"],[3600,"每 1 小时"],[21600,"每 6 小时"],[86400,"每 24 小时"]]);

export function DataUpdate({ call, dashboardId, disabled, liveReload }: {
  call: ToolCall; dashboardId: string; disabled?: boolean; liveReload?: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preferred, setPreferred] = useState(3600);
  const request = useRef(0);
  async function load() {
    const seq = ++request.current;
    const result = await call("workspace_collection_status", { dashboardId });
    if (seq !== request.current) return;
    setInfo(result);
    if (result.intervalSeconds > 0) setPreferred(result.intervalSeconds);
  }
  function toggle(next: boolean) {
    setOpen(next);
    if (next) {
      setError("");
      setInfo(null);
      void load().catch(e => setError(String(e.message || e)));
    } else { request.current++; }
  }
  const published = info?.state === "published";
  const ready = published && !!info?.collector;
  const seconds: number = info?.intervalSeconds || 0;
  async function run(interval?: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (ready) {
        const args = { targetWorkspace: info!.targetWorkspace, dashboardId: info!.dashboardId };
        if (interval === undefined) await call("workspace_collect", args);
        else await call("workspace_schedule", { ...args, intervalSeconds: interval });
      } else if (liveReload && interval === undefined) await liveReload();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally {
      try { await load(); }
      catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      setBusy(false);
    }
  }
  const options = new Map(intervals);
  if (!options.has(preferred)) options.set(preferred, `每 ${preferred} 秒`);
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild><Button variant="outline" disabled={disabled} aria-label="数据更新">
      数据更新 <ChevronDown aria-hidden="true" className="size-3.5" />
    </Button></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} aria-label="数据更新" className="w-[min(24rem,calc(100vw-1.5rem))] max-h-[var(--radix-popover-content-available-height)] overflow-auto rounded-lg p-0 gap-0">
      <div className="flex items-center justify-between border-b px-5 py-3">
        <h2 className="font-medium">数据更新</h2>
        <Button variant="ghost" size="icon" aria-label="关闭数据更新" onClick={() => toggle(false)}><X className="size-4" /></Button>
      </div>
      {error && <p role="alert" className="px-5 pt-3 text-destructive">{error}</p>}
      {!info && !error && <p role="status" className="p-5 text-muted-foreground">正在读取采集配置…</p>}
      {info && <>
        <section className="space-y-3 px-5 py-4">
          <div className="flex items-center justify-between gap-3"><h3 className="font-medium">采集配置</h3>
            {(ready || liveReload) && <Button disabled={busy} onClick={() => void run()}>立即采集</Button>}</div>
          {info.targetWorkspace && <div className="flex justify-between gap-4"><span className="text-muted-foreground">工作区</span><span>{info.targetWorkspace}</span></div>}
          {info.collector && <div className="flex justify-between gap-4"><span className="shrink-0 text-muted-foreground">采集脚本</span><code className="break-all text-right text-xs">{info.collector.entry}</code></div>}
          {published && <div className="flex justify-between gap-4"><span className="text-muted-foreground">已发布数据</span><time dateTime={info.dataUpdatedAt}>{dateLabel(info.dataUpdatedAt)}</time></div>}
          {!ready && <p className="text-muted-foreground">{!info.collector ? (liveReload ? "当前草稿使用实时数据源。" : "此看板尚未配置采集脚本。") : info.targetWorkspace ? "发布到工作区后可运行此脚本。" : "请先配置默认发布工作区。"}</p>}
        </section>
        {ready && <section className="space-y-3 border-t px-5 py-4">
          <div className="flex items-center justify-between"><h3 className="font-medium">定时采集</h3>
            <button type="button" role="switch" aria-label="定时采集" aria-checked={seconds > 0} disabled={busy}
              className="inline-flex h-5 w-9 items-center rounded-full bg-muted-foreground/40 p-0.5 aria-checked:bg-primary focus-visible:outline-ring disabled:opacity-60"
              onClick={() => void run(seconds ? 0 : preferred)}><span className={`size-4 rounded-full bg-background transition-transform ${seconds ? "translate-x-4" : ""}`} /></button></div>
          {seconds > 0 && <><label className="flex items-center justify-between gap-4"><span className="text-muted-foreground">采集间隔</span>
            <select className="rounded border bg-background px-2 py-1" value={seconds} disabled={busy} onChange={event => void run(Number(event.target.value))}>
              {[...options].sort(([a],[b])=>a-b).map(([n,label])=><option key={n} value={n}>{label}</option>)}</select></label>
            {info.nextRunAt && <p className="text-xs text-muted-foreground">下次采集 <time dateTime={info.nextRunAt}>{dateLabel(info.nextRunAt)}</time></p>}</>}
        </section>}
        {published && <details className="border-t px-5 py-3"><summary className="cursor-pointer text-xs text-muted-foreground">运行日志</summary>
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed">{(info.logs || []).map((log: Config) =>
            [dateLabel(log.startedAt), log.trigger === "scheduled" ? "定时" : log.trigger === "manual" ? "手动" : "",log.status === "success" ? "成功" : "失败",`${log.durationMs}ms`,log.error].filter(Boolean).join("  ")).join("\n") || "暂无采集日志"}</pre>
        </details>}
      </>}
    </PopoverContent>
  </Popover>;
}
