import { useId, useRef, useState } from "react";
import { Settings2, X } from "lucide-react";
import { Switch } from "radix-ui";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Input } from "./components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";
import { ChoiceSelect } from "./controls";
import { Button } from "./ui";
import type { Config, ToolCall } from "./types";

export function dateLabel(value?: string, timeZone?: string, precision: "minute" | "second" = "minute") {
  if (!value) return "暂无";
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return "暂无";
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat("sv-SE", {
        dateStyle: "short", timeStyle: precision === "second" ? "medium" : "short", timeZone,
      }).format(d);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return d.toISOString().slice(0, precision === "second" ? 19 : 16).replace("T", " ") + " UTC";
    }
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const seconds = precision === "second" ? `:${pad(d.getSeconds())}` : "";
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}${seconds}`;
}

export function DataUpdatedAt({ value }: { value?: string }) {
  return <p className="text-xs text-muted-foreground">更新时间 <time dateTime={value}>{dateLabel(value)}</time></p>;
}

type Schedule = { enabled: boolean } & (
  { mode: "interval"; intervalSeconds: number } | { mode: "cron"; expression: string; timeZone: string }
);
type CollectionRun = {
  startedAt: string;
  trigger: "manual" | "scheduled" | null;
  status: "success" | "failed";
  durationMs: number;
  error?: string | null;
};
const defaultRule: Schedule = { mode: "interval", enabled: false, intervalSeconds: 3600 };
const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const timeZones = [...new Set(["UTC", "Asia/Shanghai", localTimeZone, ...Intl.supportedValuesOf("timeZone")])].sort();
const intervals = new Map([[300, "每 5 分钟"], [900, "每 15 分钟"], [1800, "每 30 分钟"],
  [3600, "每 1 小时"], [21600, "每 6 小时"], [86400, "每 24 小时"]]);
const runErrors: Record<string, string> = { COLLECTOR_TIMEOUT: "执行超时", COLLECTOR_FAILED: "脚本执行失败" };

function savedRule(info: Config): Schedule {
  return info.schedule ?? (info.intervalSeconds > 0
    ? { mode: "interval", enabled: true, intervalSeconds: info.intervalSeconds }
    : defaultRule);
}

function cronLabel(expression: string) {
  const match = /^([0-5]?\d)\s+([01]?\d|2[0-3])\s+\*\s+\*\s+(\*|1-5)$/.exec(expression.trim());
  if (!match) return null;
  return `${match[3] === "*" ? "每天" : "周一至周五"} ${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}`;
}

function ScheduleEditor({ saved, draft, onChange, onSave, allowCron, disabled, nextRunAt }: {
  saved: Schedule; draft: Schedule;
  onChange: (value: Schedule) => void; onSave: (value: Schedule) => void;
  allowCron: boolean; disabled: boolean; nextRunAt?: string;
}) {
  const expressionId = useId();
  const intervalOptions = new Map(intervals);
  if (draft.mode === "interval" && !intervalOptions.has(draft.intervalSeconds)) {
    intervalOptions.set(draft.intervalSeconds, `每 ${draft.intervalSeconds} 秒`);
  }
  const zoneOptions = draft.mode === "cron" && !timeZones.includes(draft.timeZone)
    ? [draft.timeZone, ...timeZones] : timeZones;
  const description = draft.mode === "cron" ? cronLabel(draft.expression) : null;
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  return <section className="space-y-3 border-t px-5 py-4">
    <div className="flex items-center justify-between">
      <h3 className="text-base font-medium">定时采集</h3>
      <Switch.Root aria-label="定时采集" checked={saved.enabled} disabled={disabled}
        className="inline-flex h-5 w-9 items-center rounded-full bg-muted-foreground/40 data-[state=checked]:bg-primary focus-visible:outline-ring disabled:opacity-60"
        onCheckedChange={enabled => onSave({ ...(enabled ? draft : saved), enabled })}>
        <Switch.Thumb className="ml-0.5 block size-4 rounded-full bg-background transition-transform data-[state=checked]:translate-x-4" />
      </Switch.Root>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <ChoiceSelect label="调度方式" value={draft.mode} disabled={disabled}
        options={allowCron ? [{ value: "interval", label: "按间隔" }, { value: "cron", label: "Cron 表达式" }]
          : [{ value: "interval", label: "按间隔" }]}
        onChange={mode => onChange(mode === "cron"
          ? { mode: "cron", enabled: saved.enabled, expression: "0 9 * * 1-5", timeZone: localTimeZone || "UTC" }
          : { ...defaultRule, enabled: saved.enabled })} />
      {draft.mode === "cron" ? <ChoiceSelect label="时区" value={draft.timeZone} disabled={disabled}
        options={zoneOptions.map(zone => ({ value: zone, label: zone }))}
        onChange={timeZone => onChange({ ...draft, timeZone })} />
        : <ChoiceSelect label="采集间隔" value={String(draft.intervalSeconds)} disabled={disabled}
          options={[...intervalOptions].sort(([a], [b]) => a - b).map(([seconds, label]) => ({ value: String(seconds), label }))}
          onChange={value => onChange({ ...draft, intervalSeconds: Number(value) })} />}
    </div>
    {draft.mode === "cron" && <div className="space-y-2">
      <label htmlFor={expressionId} className="text-xs font-medium">表达式</label>
      <Input id={expressionId} value={draft.expression} className="font-mono" maxLength={120} spellCheck={false} disabled={disabled}
        onChange={event => onChange({ ...draft, expression: event.target.value })} />
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {description && <span className="text-muted-foreground">{description}</span>}
        <span><span className="mr-2 text-muted-foreground">下次采集</span>
          <time dateTime={nextRunAt}>{dateLabel(nextRunAt, saved.mode === "cron" ? saved.timeZone : undefined)}</time>
        </span>
      </div>
      <Button variant="outline" size="sm" className="ml-auto" disabled={disabled || !dirty} onClick={() => onSave(draft)}>保存规则</Button>
    </div>
  </section>;
}

function RunHistory({ runs }: { runs: CollectionRun[] }) {
  return <section className="space-y-3 border-t px-5 py-4">
    <h3 className="text-base font-medium">运行日志</h3>
    {runs.length ? <Table containerClassName="max-h-64 overflow-auto">
      <TableHeader className="sticky top-0 bg-muted"><TableRow>
        <TableHead scope="col" className="text-left text-foreground">开始时间</TableHead>
        <TableHead scope="col" className="text-left text-foreground">触发方式</TableHead>
        <TableHead scope="col" className="text-left text-foreground">结果</TableHead>
        <TableHead scope="col" className="text-right text-foreground">耗时</TableHead>
      </TableRow></TableHeader>
      <TableBody>{runs.map((run, index) => <TableRow key={run.startedAt + ":" + index}>
        <TableCell className="text-left"><time dateTime={run.startedAt}>{dateLabel(run.startedAt)}</time></TableCell>
        <TableCell className="text-left">{run.trigger === "scheduled" ? "定时" : run.trigger === "manual" ? "手动" : "—"}</TableCell>
        <TableCell className={run.status === "success" ? "text-left" : "text-left text-destructive"}>
          {run.status === "success" ? "成功" : run.error ? `失败 · ${runErrors[run.error] || run.error}` : "失败"}
        </TableCell>
        <TableCell className="text-right">{run.durationMs < 1000 ? `${run.durationMs} ms` : `${Number((run.durationMs / 1000).toFixed(1))} s`}</TableCell>
      </TableRow>)}</TableBody>
    </Table> : <p className="text-xs text-muted-foreground">暂无采集日志</p>}
  </section>;
}

export function DataUpdate({ call, dashboardId, disabled, liveReload, reader = false }: {
  call: ToolCall; dashboardId: string; disabled?: boolean; liveReload?: () => Promise<unknown>;
  reader?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<Schedule>(defaultRule);
  const request = useRef(0);
  async function load(resetDraft = false) {
    const seq = ++request.current;
    const result = await call("workspace_collection_status", { dashboardId });
    if (seq !== request.current) return;
    setInfo(result);
    if (resetDraft) setDraft(savedRule(result));
  }
  function toggle(next: boolean) {
    setOpen(next);
    if (next) {
      setError("");
      setInfo(null);
      void load(true).catch(e => setError(String(e.message || e)));
    } else { request.current++; }
  }
  const published = info?.state === "published";
  const ready = (published || reader) && !!info?.collector;
  async function run(schedule?: Schedule) {
    if (busy) return;
    setBusy(true);
    setError("");
    let saved = false;
    let failure = "";
    try {
      if (reader) await call("workspace_reader_collect", { dashboardId });
      else if (ready) {
        const args = { targetWorkspace: info!.targetWorkspace, dashboardId: info!.dashboardId };
        if (schedule) {
          const rule = info!.schedule === undefined && schedule.mode === "interval"
            ? { intervalSeconds: schedule.enabled ? schedule.intervalSeconds : 0 } : { schedule };
          await call("workspace_schedule", { ...args, ...rule });
          saved = true;
        } else await call("workspace_collect", args);
      } else if (liveReload) await liveReload();
    } catch (e) { failure = e instanceof Error ? e.message : String(e); }
    finally {
      try { await load(saved); }
      catch (e) { failure ||= e instanceof Error ? e.message : String(e); }
      setError(failure);
      setBusy(false);
    }
  }
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild><Button variant="ghost" size="icon" disabled={disabled} aria-label="采集配置" title="采集配置">
      <Settings2 aria-hidden="true" className="size-4" strokeWidth={1.5} />
    </Button></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} aria-label="采集配置"
      className="max-h-[var(--radix-popover-content-available-height)] w-[min(43.5rem,calc(100vw-1.5rem))] gap-0 overflow-auto rounded-lg p-0">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
        <h2 className="mr-auto text-xl font-medium">采集配置</h2>
        {(reader || (info && (ready || liveReload))) && <Button size="sm" disabled={busy || (reader && !info?.canCollect)} onClick={() => void run()}>
          {reader ? (busy ? "正在更新…" : "立即更新") : "立即采集"}
        </Button>}
        <PopoverClose asChild><Button variant="ghost" size="icon-sm" aria-label="关闭采集配置"><X /></Button></PopoverClose>
      </div>
      {error && <p role="alert" className="px-5 pt-3 text-destructive">{error}</p>}
      {!info && !error && <p role="status" className="p-5 text-muted-foreground">正在读取采集配置…</p>}
      {info && <>
        <section className="space-y-3 px-5 py-4">
          <dl className="grid gap-3 sm:grid-cols-3">
            {info.targetWorkspace && <div><dt className="text-xs text-muted-foreground">工作区</dt><dd className="mt-1">{info.targetWorkspace}</dd></div>}
            {info.collector && <div><dt className="text-xs text-muted-foreground">采集脚本</dt><dd className="mt-1 wrap-anywhere font-mono">{info.collector.entry}</dd></div>}
            {(published || info.dataUpdatedAt) && <div><dt className="text-xs text-muted-foreground">更新时间</dt><dd className="mt-1"><time dateTime={info.dataUpdatedAt}>{dateLabel(info.dataUpdatedAt)}</time></dd></div>}
          </dl>
          {reader ? !info.canCollect && <p className="text-muted-foreground">此看板尚未启用采集。</p>
            : !ready && <p className="text-muted-foreground">{!info.collector ? (liveReload ? "当前草稿使用实时数据源。" : "此看板尚未配置采集脚本。") : info.targetWorkspace ? "发布到工作区后可运行此脚本。" : "请先配置默认发布工作区。"}</p>}
        </section>
        {ready && <ScheduleEditor saved={savedRule(info)} draft={reader ? savedRule(info) : draft} onChange={setDraft}
          onSave={value => void run(value)} allowCron={info.schedule !== undefined} disabled={reader || busy} nextRunAt={info.nextRunAt} />}
        {(published || reader) && <RunHistory runs={info.logs || []} />}
      </>}
    </PopoverContent>
  </Popover>;
}
