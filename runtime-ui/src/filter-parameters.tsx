import { useEffect, useId, useRef, useState } from "react";
import { isValid, parseISO } from "date-fns";
import { Pencil, Save, Search, Trash2 } from "lucide-react";
import { Button } from "./ui";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { Field, FieldLabel } from "./components/ui/field";
import { Input } from "./components/ui/input";
import type { Document, Filter, ToolCall } from "./types";

type FilterValue = string | number | boolean | null;

type SavedQuery = { name: string; conditions: unknown; local?: boolean; stale?: boolean };

function parseParameters(parsed: unknown, filters: Filter[], doc: Document) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw Error("已保存的筛选条件格式无效。");

  const definitions = new Map(filters.map((filter) => [filter.id, filter]));
  const updates = new Map<string, FilterValue[]>(filters.map((filter) => [filter.id, []]));
  for (const [id, values] of Object.entries(parsed)) {
    const filter = definitions.get(id);
    if (!filter) throw Error(`此栏没有「${id}」这一项。请重新保存查询。`);
    if (!Array.isArray(values)) throw Error(`「${filter.label}」的格式不对。请重新保存查询。`);

    const types = filter.componentIds.map((componentId) => {
      const component = doc.manifest.components[componentId];
      const datasetId = component.datasetId ?? component.binding?.datasetId;
      return doc.manifest.datasets[datasetId]?.fields?.[filter.field]?.type;
    });
    if (!values.every((value) =>
      value === null ||
      (["string", "number", "boolean"].includes(typeof value) &&
        (typeof value !== "number" || Number.isFinite(value)) &&
        types.every((type) => !type || (type === "date" ? typeof value === "string" : type === typeof value))),
    )) throw Error(`「${filter.label}」的值格式不对。请重新保存查询。`);

    if (filter.selectionMode === "single" && values.length > 1)
      throw Error(`「${filter.label}」最多选择一项。`);
    if (filter.op === "contains" && (values.length > 1 || values.some((value) => typeof value !== "string" || [...value].length > 1000)))
      throw Error(`「${filter.label}」只接受一项不超过 1000 字符的文本。`);
    if (filter.op === "range" && values.length &&
        (values.length !== 2 || values[0] === null || values[1] === null || values[0] > values[1]))
      throw Error(`「${filter.label}」需要填写完整范围，起始值不得大于结束值。`);
    if (filter.op === "range" && types.includes("date") && values.some((value) => !isValid(parseISO(value))))
      throw Error(`「${filter.label}」的日期无效。请使用年-月-日格式，例如 2026-07-01。`);
    updates.set(id, values);
  }
  for (const filter of filters) {
    if (filter.required && !updates.get(filter.id)?.length)
      throw Error(`「${filter.label}」必须填写。`);
  }
  return updates;
}

export function FilterParameters({
  document: doc,
  filters,
  onApply,
  tableId,
  call,
}: {
  call?: ToolCall;
  tableId?: string;
  document: Document;
  filters: Filter[];
  onApply: (updates: ReadonlyMap<string, FilterValue[]>) => void;
}) {
  const scopeId = doc.publication?.shareId ?? (call ? null : window.location.pathname);
  const prefix = `charts-design:query:${JSON.stringify([doc.id, scopeId, tableId])}:`;
  const [mode, setMode] = useState<"save" | "search" | null>(null);
  const [text, setText] = useState("");
  const [queries, setQueries] = useState<SavedQuery[]>([]);
  const [management, setManagement] = useState<{ action: "rename" | "delete" | "overwrite"; query: SavedQuery }>();
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const scope = { dashboardId: doc.id, ...(tableId ? { tableId } : {}) };
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!status) return;
    const timeout = window.setTimeout(() => setStatus(""), 5000);
    return () => window.clearTimeout(timeout);
  }, [status]);

  async function open(mode: "save" | "search", button: HTMLButtonElement) {
    const current = ++request.current;
    opener.current = button;
    setMode(mode);
    setText("");
    setManagement(undefined);
    setStatus("");
    setError("");
    setBusy(mode === "search");
    if (mode === "search") {
      setQueries([]);
      try {
        const shared = call ? (await call("dashboard_saved_queries", scope)).queries : [];
        if (!Array.isArray(shared)) throw Error("服务端未返回查询历史。");
        if (current !== request.current) return;
        setQueries(shared);
        if (call && doc.savedQueriesEndpoint) return;
        // Older versions saved private queries in this browser.
        // Storage restrictions must not prevent reading server results.
        try {
          const known = new Set(shared.map((query: SavedQuery) => query.name));
          const legacy: SavedQuery[] = [];
          for (const key of Object.keys(window.localStorage)) {
            if (!key.startsWith(prefix)) continue;
            const name = key.slice(prefix.length);
            if (!known.has(name)) legacy.push({ name, conditions: JSON.parse(window.localStorage.getItem(key)!), local: true });
          }
          setQueries([...shared, ...legacy]);
        } catch {
          setError(call ? "已读取共享查询，无法读取此浏览器的旧记录。" : "无法读取此浏览器的查询记录。");
        }
      } catch (error) {
        if (current === request.current) setError((error as Error).message);
      } finally {
        if (current === request.current) setBusy(false);
      }
    }
  }

  async function save() {
    const name = text.trim();
    if (!name || busy) return;
    const current = ++request.current;
    setBusy(true);
    setError("");
    const conditions = Object.fromEntries(filters.filter(f => f.values.length).map(f => [f.id, f.values]));
    try {
      if (call) {
        const result = await call("dashboard_save_query", { ...scope, name, conditions });
        if (result.saved !== true) throw Error("服务端未确认保存，请查看历史后重试。");
      } else {
        const key = prefix + name;
        if (window.localStorage.getItem(key) !== null) throw Error("已有同名查询，请换一个名称。");
        window.localStorage.setItem(key, JSON.stringify(conditions));
      }
      if (current !== request.current) return;
      setStatus(`已保存「${name}」。`);
      setMode(null);
    } catch (error) {
      if (current === request.current) setError((error as Error).message);
    } finally {
      if (current === request.current) setBusy(false);
    }
  }

  async function manage() {
    if (!management || busy) return;
    const current = ++request.current;
    const { action, query } = management;
    const name = newName.trim();
    const conditions = Object.fromEntries(filters.filter(f => f.values.length).map(f => [f.id, f.values]));
    setError("");
    setBusy(true);
    try {
      if (!query.local && call) {
        const result = await call(action, { ...scope, name: query.name,
          ...(action === "rename" ? { newName: name } : action === "overwrite" ? { conditions } : {}) });
        if (result.saved !== true) throw Error("未能确认查询更新。");
      } else {
        const previous = prefix + query.name;
        const stored = window.localStorage.getItem(previous);
        if (stored === null) throw Error("查询已不存在，请刷新历史。");
        if (action === "rename" && name !== query.name) {
          if (window.localStorage.getItem(prefix + name) !== null) throw Error("已有同名查询，请换一个名称。");
          window.localStorage.setItem(prefix + name, stored);
          window.localStorage.removeItem(previous);
        }
        if (action === "overwrite") window.localStorage.setItem(previous, JSON.stringify(conditions));
        if (action === "delete") window.localStorage.removeItem(previous);
      }
      if (current !== request.current) return;
      setQueries(items => action === "delete" ? items.filter(item => item !== query) : items.map(item =>
        item !== query ? item : action === "rename" ? { ...item, name } : { ...item, conditions, stale: false }));
      setManagement(undefined);
    } catch (failure) {
      if (current === request.current) setError((failure as Error).message);
    } finally {
      if (current === request.current) setBusy(false);
    }
  }

  function apply({ name, conditions, stale }: SavedQuery) {
    if (stale) {
      setError(`「${name}」的筛选字段或规则已变更。请使用当前筛选栏重新保存查询。`);
      return;
    }
    let updates;
    try {
      updates = parseParameters(conditions, filters, doc);
    } catch (error) {
      setError((error as Error).message);
      return;
    }
    onApply(updates);
    setStatus(`已应用「${name}」。`);
    setMode(null);
  }

  const matches = queries.filter(query => query.name.toLowerCase().includes(text.trim().toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
  return (
    <>
      <div role="group" aria-label="查询" className="relative flex items-center gap-2 sm:ml-auto">
        <Button variant="outline" onClick={event => open("save", event.currentTarget)}>
          <Save data-icon="inline-start" />保存
        </Button>
        <Button variant="outline" onClick={event => open("search", event.currentTarget)}>
          <Search data-icon="inline-start" />历史
        </Button>
        <div role="status" className="pointer-events-none absolute top-full right-0 z-10 mt-1 w-max max-w-[80vw] break-words bg-popover px-2 py-1 text-xs text-popover-foreground shadow-sm empty:sr-only">{status}</div>
      </div>
      <Dialog open={mode !== null} onOpenChange={open => { if (!open) { request.current++; setMode(null); } }}>
        <DialogContent aria-describedby={undefined} onCloseAutoFocus={event => {
          event.preventDefault();
          opener.current?.focus();
        }}>
          <DialogHeader><DialogTitle>{mode === "save" ? "保存查询" : "已保存的查询"}</DialogTitle></DialogHeader>
          {mode === "save" ? (
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); save(); }}>
              <Field>
                <FieldLabel htmlFor={id}>查询名称</FieldLabel>
                <Input id={id} maxLength={160} value={text} onChange={event => { setText(event.target.value); setError(""); }} />
              </Field>
              <DialogFooter><Button type="submit" disabled={busy || !text.trim()}>保存</Button></DialogFooter>
            </form>
          ) : management ? (
            <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void manage(); }}>
              {management.action === "rename" ? <Field>
                <FieldLabel htmlFor={id}>新查询名称</FieldLabel>
                <Input id={id} maxLength={160} value={newName} onChange={event => setNewName(event.target.value)} />
              </Field> : <p>{management.action === "delete"
                ? `删除「${management.query.name}」？`
                : `用当前筛选覆盖「${management.query.name}」？`}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={() => { setManagement(undefined); setError(""); }}>取消</Button>
                <Button type="submit" disabled={busy || (management.action === "rename" && !newName.trim())}>
                  {management.action === "delete" ? "删除" : management.action === "overwrite" ? "覆盖" : "保存"}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              <Input aria-label="搜索查询名称" placeholder="搜索查询名称" value={text} onChange={event => setText(event.target.value)} />
              <div className="grid max-h-64 gap-1 overflow-auto">
                {matches.map(query => <div key={query.name} className="flex items-center gap-1">
                  <Button variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => apply(query)}>
                    <span className="truncate">{query.name}</span>{query.local && <small>仅本机</small>}
                  </Button>
                  {(query.local || doc.savedQueriesEndpoint) && ([
                    ["rename", "重命名", Pencil], ["overwrite", "用当前筛选覆盖", Save], ["delete", "删除", Trash2],
                  ] as const).map(([action, label, Icon]) =>
                    <Button key={action} size="icon-sm" variant="ghost" title={label} aria-label={`${label}「${query.name}」`}
                      disabled={busy} onClick={() => { setError(""); setNewName(query.name); setManagement({ action, query }); }}>
                      <Icon />
                    </Button>)}
                </div>)}
                {busy && <p role="status" className="text-sm text-muted-foreground">正在读取…</p>}
                {!busy && !matches.length && !error && <p className="text-sm text-muted-foreground">{queries.length ? "没有匹配的查询" : "还没有保存的查询"}</p>}
              </div>
            </>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}
