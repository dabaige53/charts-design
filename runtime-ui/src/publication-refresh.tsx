import { useId, useRef, useState } from "react";
import { Settings2, X } from "lucide-react";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Input } from "./components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";
import { ChoiceSelect } from "./controls";
import { Button } from "./ui";
import type { ToolCall } from "./types";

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
  startedAt: string | null;
  trigger: "manual" | "scheduled" | null;
  status: "success" | "failed";
  durationMs: number | null;
  error?: string | null;
  errorCode?: string | null;
};
type CollectionStatus = {
  state: "published" | "unpublished";
  canCollect: boolean;
  dashboardId: string;
  targetWorkspace: string | null;
  collector: { entry: string } | null;
  dataUpdatedAt: string | null;
  schedule: Schedule | null;
  nextRunAt: string | null;
  logs: CollectionRun[];
};
const defaultRule: Schedule = { mode: "interval", enabled: false, intervalSeconds: 3600 };
const localTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const timeZones = [...new Set(["UTC", "Asia/Shanghai", localTimeZone, ...Intl.supportedValuesOf("timeZone")])].sort();
const intervals = new Map([[300, "每 5 分钟"], [900, "每 15 分钟"], [1800, "每 30 分钟"],
  [3600, "每 1 小时"], [21600, "每 6 小时"], [86400, "每 24 小时"]]);
const runErrors = new Map([
  ["COLLECTOR_TIMEOUT", "执行超时"],
  ["COLLECTOR_FAILED", "脚本执行失败"],
]);

function cronLabel(expression: string) {
  const match = /^([0-5]?\d)\s+([01]?\d|2[0-3])\s+\*\s+\*\s+(\*|1-5)$/.exec(expression.trim());
  if (!match) return null;
  return `${match[3] === "*" ? "每天" : "周一至周五"} ${match[2].padStart(2, "0")}:${match[1].padStart(2, "0")}`;
}

function ScheduleEditor({ saved, draft, onChange, onSave, disabled, nextRunAt }: {
  saved: Schedule; draft: Schedule;
  onChange: (value: Schedule) => void; onSave: (value: Schedule) => void;
  disabled: boolean; nextRunAt?: string;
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
      <button type="button" role="switch" aria-label="定时采集" aria-checked={saved.enabled} disabled={disabled}
        className="group inline-flex h-5 w-9 items-center rounded-full bg-muted-foreground/40 aria-checked:bg-primary focus-visible:outline-ring disabled:opacity-60"
        onClick={() => onSave({ ...(saved.enabled ? saved : draft), enabled: !saved.enabled })}>
        <span className="ml-0.5 block size-4 rounded-full bg-background transition-transform group-aria-checked:translate-x-4" />
      </button>
    </div>
    <div className="grid gap-3 sm:grid-cols-2">
      <ChoiceSelect label="调度方式" value={draft.mode} disabled={disabled}
        options={[{ value: "interval", label: "按间隔" }, { value: "cron", label: "Cron 表达式" }]}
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
      <TableBody>{runs.map((run, index) => {
        const translatedError = run.errorCode && runErrors.get(run.errorCode);
        const detail = translatedError || run.error || run.errorCode;
        return <TableRow key={run.startedAt + ":" + index}>
          <TableCell className="text-left">{run.startedAt ? <time dateTime={run.startedAt}>{dateLabel(run.startedAt, undefined, "second")}</time> : "暂无"}</TableCell>
          <TableCell className="text-left">{run.trigger === "scheduled" ? "定时" : run.trigger === "manual" ? "手动" : "—"}</TableCell>
          <TableCell className={run.status === "success" ? "text-left" : "whitespace-normal wrap-anywhere text-left text-destructive"}>
            {run.status === "success" ? "成功" : detail ? `失败 · ${detail}` : "失败"}
          </TableCell>
          <TableCell className="text-right">{run.durationMs === null ? "—" : run.durationMs < 1000
            ? `${run.durationMs} ms` : `${Number((run.durationMs / 1000).toFixed(1))} s`}</TableCell>
        </TableRow>;
      })}</TableBody>
    </Table> : <p className="text-xs text-muted-foreground">暂无采集日志</p>}
  </section>;
}

export function DataUpdate({ call, dashboardId, disabled, liveReload, reader = false }: {
  call: ToolCall; dashboardId?: string; disabled?: boolean; liveReload?: () => Promise<unknown>;
  reader?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<CollectionStatus | null>(null);
  const [action, setAction] = useState<"collect" | "refresh" | "schedule" | null>(null);
  const [actionError, setActionError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [draft, setDraft] = useState<Schedule>(defaultRule);
  const request = useRef(0);
  const resetOnLoad = useRef(false);
  const scope = dashboardId ? { dashboardId } : {};
  async function load(resetDraft = false) {
    const seq = ++request.current;
    resetOnLoad.current ||= resetDraft;
    try {
      const result = await call("workspace_collection_status", scope) as CollectionStatus;
      if (seq !== request.current) return;
      setStatusError("");
      setInfo(result);
      if (resetOnLoad.current) setDraft(result.schedule ?? defaultRule);
      resetOnLoad.current = false;
    } catch (e) {
      if (seq === request.current) setStatusError(e instanceof Error ? e.message : String(e));
    }
  }
  function toggle(next: boolean) {
    setOpen(next);
    if (action) return;
    if (next) {
      setActionError("");
      setStatusError("");
      setInfo(null);
      void load(true);
    } else { request.current++; }
  }
  const published = info?.state === "published";
  const canCollect = info?.state === "published" && info.canCollect;
  const canSchedule = !reader && published && !!info.collector;
  const busy = action !== null;
  async function run(kind: NonNullable<typeof action>, work: () => Promise<unknown>) {
    if (busy || disabled) return;
    setAction(kind);
    setActionError("");
    let succeeded = false;
    try {
      await work();
      succeeded = true;
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      await load(succeeded && kind === "schedule");
      setAction(null);
    }
  }
  const target = info ? { targetWorkspace: info.targetWorkspace, dashboardId: info.dashboardId } : {};
  const saved = info?.schedule ?? defaultRule;
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild><Button variant="ghost" size="icon" disabled={disabled} aria-label="采集配置" title="采集配置">
      <Settings2 aria-hidden="true" className="size-4" strokeWidth={1.5} />
    </Button></PopoverTrigger>
    <PopoverContent align="end" collisionPadding={12} aria-label="采集配置"
      className="max-h-[var(--radix-popover-content-available-height)] w-[min(43.5rem,calc(100vw-1.5rem))] gap-0 overflow-auto rounded-lg p-0">
      <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
        <h2 className="mr-auto text-xl font-medium">采集配置</h2>
        {(reader || canCollect) && <Button size="sm" disabled={disabled || busy || !canCollect || !!statusError}
          onClick={() => void run("collect", () => reader ? call("workspace_reader_collect", scope) : call("workspace_collect", target))}>
          {reader ? (action === "collect" ? "正在更新…" : "立即更新") : (action === "collect" ? "正在采集…" : "立即采集")}
        </Button>}
        {!reader && !canCollect && liveReload && (info || statusError) && <Button size="sm" disabled={disabled || busy}
          onClick={() => void run("refresh", liveReload)}>
          {action === "refresh" ? "正在刷新…" : "立即刷新"}
        </Button>}
        <PopoverClose asChild><Button variant="ghost" size="icon-sm" aria-label="关闭采集配置"><X /></Button></PopoverClose>
      </div>
      {actionError && <p role="alert" className="px-5 pt-3 text-destructive">{actionError}</p>}
      {statusError && <div className="flex items-center justify-between gap-3 px-5 py-3">
        <p role="alert" className="text-destructive">{statusError}</p>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void load(!info)}>重新读取</Button>
      </div>}
      {!info && !statusError && <p role="status" className="p-5 text-muted-foreground">正在读取采集配置…</p>}
      {info && <>
        <section className="space-y-3 px-5 py-4">
          {(info.targetWorkspace || info.collector || published || info.dataUpdatedAt) && <dl className="grid gap-3 sm:grid-cols-3">
            {info.targetWorkspace && <div><dt className="text-xs text-muted-foreground">工作区</dt><dd className="mt-1">{info.targetWorkspace}</dd></div>}
            {info.collector && <div><dt className="text-xs text-muted-foreground">采集脚本</dt><dd className="mt-1 wrap-anywhere font-mono">{info.collector.entry}</dd></div>}
            {(published || info.dataUpdatedAt) && <div><dt className="text-xs text-muted-foreground">更新时间</dt><dd className="mt-1"><time dateTime={info.dataUpdatedAt ?? undefined}>{dateLabel(info.dataUpdatedAt ?? undefined)}</time></dd></div>}
          </dl>}
          {!published && <p className="text-muted-foreground">{info.targetWorkspace ? "此看板尚未发布到工作区。" : "此看板尚未发布。请先配置发布工作区。"}</p>}
          {published && !canCollect && <p className="text-muted-foreground">
            {info.collector ? "当前无法运行采集。" : "此看板尚未配置采集脚本。"}
          </p>}
          {!reader && !canCollect && liveReload && <p className="text-muted-foreground">当前页面使用实时数据源。</p>}
        </section>
        {published && (info.schedule || canSchedule) && <ScheduleEditor saved={saved} draft={canSchedule ? draft : saved} onChange={setDraft}
          onSave={value => void run("schedule", () => call("workspace_schedule", {
            ...target, enabled: value.enabled,
            ...(value.mode === "interval" ? { intervalSeconds: value.intervalSeconds }
              : { cron: { expression: value.expression, timeZone: value.timeZone } }),
          }))} disabled={!canSchedule || disabled || busy || !!statusError} nextRunAt={info.nextRunAt ?? undefined} />}
        {published && <RunHistory runs={info.logs} />}
      </>}
    </PopoverContent>
  </Popover>;
}
