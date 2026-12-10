import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestQueue } from "../../runtime-ui/shared/request-queue.mjs";
import { applyFilterAccess, restrictFilterValues } from "./filter-access";
import { resolveResetValues } from "./filter-defaults";
import { hasLiveData } from "./types";
import type {
  Config,
  Document,
  Filter,
  Position,
  TableState,
  ToolCall,
} from "./types";

type View = {
  filters: Filter[];
  tables: Record<string, TableState>;
  grains: Record<string, string>;
  linkageSource?: string;
  linkageValue?: string | number | boolean;
};

const isScalar = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

export function extractSelectedCategory(component: Config, point: Config): string | number | boolean | undefined {
  if (!point || (point.componentType && point.componentType !== "series") || point.dataType === "edge")
    return undefined;
  const recordCategory = point.data?.record?.category;
  if (isScalar(recordCategory) && recordCategory !== "") return recordCategory;
  const code = component.config?.code;
  if (code === "r02" && Array.isArray(point.value) && isScalar(point.value[3]) && point.value[3] !== "")
    return point.value[3];
  if (code === "r01" && Array.isArray(point.value) && isScalar(point.value[2]) && point.value[2] !== "")
    return point.value[2];
  if (isScalar(point.name) && point.name !== "") return point.name;
  if (
    Array.isArray(point.value) &&
    point.value.length >= 3 &&
    typeof point.value[point.value.length - 1] === "string" &&
    point.value[point.value.length - 1] !== ""
  ) {
    return point.value[point.value.length - 1];
  }
  return undefined;
}

function timeGrainDateRange(raw: unknown): [string, string] | undefined {
  if (typeof raw !== "string") return undefined;
  const monthMatch = raw.match(/^(\d{4})-(\d{2})$/);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const month = Number(monthMatch[2]);
    if (month >= 1 && month <= 12) {
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return [
        `${monthMatch[1]}-${monthMatch[2]}-01`,
        `${monthMatch[1]}-${monthMatch[2]}-${String(lastDay).padStart(2, "0")}`,
      ];
    }
  }
  const quarterMatch = raw.match(/^(\d{4})\s*Q([1-4])$/);
  if (quarterMatch) {
    const year = Number(quarterMatch[1]);
    const quarter = Number(quarterMatch[2]);
    const startMonth = (quarter - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    const lastDay = new Date(Date.UTC(year, endMonth, 0)).getUTCDate();
    return [
      `${quarterMatch[1]}-${String(startMonth).padStart(2, "0")}-01`,
      `${quarterMatch[1]}-${String(endMonth).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
    ];
  }
  return undefined;
}

export function linkageConsumers(document: Document, sourceId: string, field: string) {
  const { components, datasets } = document.manifest;
  const source = components[sourceId];
  const datasetId = source?.binding?.datasetId;
  const type = datasets[datasetId]?.fields?.[field]?.type;
  if (!type || source.binding.categoryField !== field) return [];
  return Object.entries(components).filter(([id, target]) => {
    const targetDataset = target.datasetId || target.binding?.datasetId;
    return id !== sourceId && target.kind !== "statistical" && target.kind !== "text" &&
      (target.kind !== "legacy" || !!target.binding) &&
      (targetDataset === datasetId || (!!source.linkGroup && target.linkGroup === source.linkGroup)) &&
      datasets[targetDataset]?.fields?.[field]?.type === type;
  }).map(([id]) => id);
}
function mergeView(document: Document, patch: Config, currentIds?: ReadonlySet<string>): Document {
  const componentEntries = (values: Config | undefined) => currentIds
    ? Object.fromEntries(Object.entries(values ?? {}).filter(([id]) => currentIds.has(id)))
    : values;
  return {
    ...document,
    statisticalArtifacts: {
      ...document.statisticalArtifacts,
      ...componentEntries(patch.statisticalArtifacts),
    },
    computed: {
      ...document.computed,
      ...patch.computed,
      ...Object.fromEntries(
        ["components", "tables", "grouped", "filterUnavailable", "filterOptions", "filterPages"].map(
          (key) => [
            key,
            {
              ...document.computed?.[
                key as keyof NonNullable<Document["computed"]>
              ],
              ...(key === "filterOptions" || key === "filterPages"
                ? patch.computed?.[key]
                : componentEntries(patch.computed?.[key])),
            },
          ],
        ),
      ),
    },
  };
}

export function useDashboardRuntime(initial: Document, call: ToolCall, usePreparedView = false) {
  const [document, setDocument] = useState(() => applyFilterAccess(initial)),
    [view, setView] = useState<View>({
      filters: document.manifest.filters,
      tables: {},
      grains: {},
    });
  const [loading, setLoading] = useState<string[]>([]),
    [error, setError] = useState(""),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [saving, setSaving] = useState(false),
    [saveRecoveryEpoch, setSaveRecoveryEpoch] = useState(0),
    [dataEpoch, setDataEpoch] = useState(0);
  const current = useRef(document),
    reader = useRef(view),
    generation = useRef(0),
    active = useRef(new Set<string>()),
    loaded = useRef(new Set<string>());
  const pending = useRef(new Map<string, number>()),
    versions = useRef(new Map<string, number>()),
    live = useRef(true);
  const pendingSave = useRef<{
    dashboardId: string;
    outcome: "saved" | "failed";
    revision?: number;
  } | null>(null);
  const queue = useRef(createRequestQueue(4));
  const queued = useRef(new Set<string>());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = useCallback(
    () => {
      flushTimer.current = null;
      const keys = [...queued.current];
      queued.current.clear();
      if (!keys.length || !live.current) return;
      const token = generation.current,
        doc = current.current,
        values = reader.current;
      const requested = new Map(keys.map((id) => [id, versions.current.get(id) ?? token]));
      const isCurrent = (id: string) =>
        live.current &&
        versions.current.get(id) === requested.get(id) &&
        current.current.id === doc.id &&
        current.current.revision === doc.revision;
      keys.forEach((id) => {
        versions.current.set(id, requested.get(id)!);
        pending.current.set(id, requested.get(id)!);
      });
      const run = async (ids: string[]) => {
        let sent: string[] = [];
        try {
          const patch = await queue.current(() => {
            sent = ids.filter(isCurrent);
            if (!sent.length) return Promise.resolve(null);
            const tableStates = { ...values.tables };
            for (const id of sent) {
              const component = doc.manifest.components[id];
              if (component.kind === "table" && !tableStates[id]) {
                const pageSize = component.config?.tableState?.pageSize ?? component.presentation?.tableState?.pageSize ?? 10;
                tableStates[id] = { page: 1, pageSize };
              }
            }
            return call("dashboard_view", {
              dashboardId: doc.id,
              expectedRevision: doc.revision,
              ...(doc.dataVersion ? { dataVersion: doc.dataVersion } : {}),
              filterSequence: token,
              filters: values.filters,
              tableStates,
              granularities: values.grains,
              responseMode: "patch",
              componentIds: sent,
              compactRecords: true,
            });
          });
          const applicable = sent.filter(isCurrent);
          if (!patch || !applicable.length) return;
          if (patch.id !== doc.id || patch.revision !== doc.revision)
            throw Error("查看结果与当前看板版本不一致，请刷新。");
          let tables: View["tables"] | undefined;
          for (const id of applicable) {
            loaded.current.add(id);
            const table = patch.computed?.tables?.[id];
            if (table) {
              tables ??= { ...reader.current.tables };
              tables[id] = { ...tables[id], ...table };
            }
          }
          if (tables) {
            reader.current = { ...reader.current, tables };
            setView(reader.current);
          }
          const scope = applicable.length === sent.length ? undefined : new Set(applicable);
          setDocument((previous) => mergeView(previous, patch, scope));
        } catch (e) {
          const applicable = sent.filter(isCurrent);
          if (sent.length > 1) {
            // Retry individually so a failing component does not hide its neighbors.
            await Promise.all(applicable.map((id) => run([id])));
          } else if (applicable.length) {
            const message = e instanceof Error ? e.message : String(e);
            setErrors((previous) => ({ ...previous, [applicable[0]]: message }));
          }
        } finally {
          const finished = ids.filter((id) => pending.current.get(id) === requested.get(id));
          finished.forEach((id) => pending.current.delete(id));
          if (live.current && finished.length)
            setLoading((list) => list.filter((id) => !finished.includes(id)));
        }
      };
      void run(keys);
    },
    [call],
  );
  const request = useCallback((ids: string[]) => {
    const keys = [...new Set(ids)].filter((id) => {
      const component = current.current.manifest.components[id];
      return component && component.kind !== "text" &&
        (component.kind !== "legacy" || component.binding) &&
        !loaded.current.has(id) && !pending.current.has(id) && !queued.current.has(id);
    });
    if (!keys.length) return;
    keys.forEach((id) => queued.current.add(id));
    setLoading((list) => [...new Set([...list, ...keys])]);
    setErrors((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => !keys.includes(id))),
    );
    flushTimer.current ??= setTimeout(flush, 0);
  }, [flush]);
  const invalidate = useCallback(
    (next: View, ids?: string[]) => {
      generation.current++;
      const affected = new Set(ids ?? Object.keys(current.current.manifest.components));
      affected.forEach((id) => {
        versions.current.set(id, generation.current);
        pending.current.delete(id);
        loaded.current.delete(id);
        queued.current.delete(id);
      });
      setLoading((list) => list.filter((id) => !affected.has(id)));
      setError("");
      reader.current = next;
      setView(next);
      void request([...affected].filter((id) => active.current.has(id)));
    },
    [request],
  );
  const accept = useCallback(
    (doc: Document, preserveView = false) => {
      doc = applyFilterAccess(doc);
      if (doc.id === current.current.id && doc.publicationAvailable === undefined &&
          current.current.publicationAvailable !== undefined) {
        doc = { ...doc, publicationAvailable: current.current.publicationAvailable };
      }
      generation.current++;
      queued.current.clear();
      pending.current.clear();
      versions.current.clear();
      loaded.current.clear();
      if (!preserveView && (usePreparedView || doc.storageFormat === "cos-v1")) {
        for (const id of [
          ...Object.keys(doc.computed?.components || {}),
          ...Object.keys(doc.computed?.grouped || {}),
          ...(usePreparedView ? Object.keys(doc.computed?.filterUnavailable || {}) : []),
        ]) loaded.current.add(id);
      }
      setLoading([]);
      setError("");
      setErrors({});
      const sameDashboard = current.current.id === doc.id;
      if (preserveView && hasLiveData(doc)) setDataEpoch((epoch) => epoch + 1);
      current.current = doc;
      setDocument((previous) =>
        preserveView && previous.id === doc.id && previous.dataVersion === doc.dataVersion
          ? { ...doc, computed: previous.computed, statisticalArtifacts: previous.statisticalArtifacts }
          : doc,
      );
      const previous = reader.current;
      const next: View = preserveView && sameDashboard
        ? {
            filters: doc.manifest.filters.map((filter) => {
              const values = previous.filters.find(
                (old) => old.id === filter.id && old.field === filter.field && old.op === filter.op,
              )?.values ?? filter.values;
              return { ...filter, values: restrictFilterValues(doc.id, filter, values) };
            }),
            tables: Object.fromEntries(
              Object.entries(previous.tables).filter(
                ([id]) => !!doc.manifest.components[id],
              ),
            ),
            grains: Object.fromEntries(
              Object.entries(previous.grains).filter(
                ([id]) => !!doc.manifest.components[id],
              ),
            ),
          }
        : { filters: doc.manifest.filters, tables: {}, grains: {} };
      if (preserveView && sameDashboard && previous.linkageSource) {
        const link = previous.filters.find((filter) => filter.id === "runtime-linkage");
        if (link) {
          const componentIds = linkageConsumers(doc, previous.linkageSource, link.field);
          if (componentIds.length) {
            next.filters = [...next.filters, { ...link, componentIds }];
            next.linkageSource = previous.linkageSource;
            next.linkageValue = previous.linkageValue;
          }
        }
      }
      reader.current = next;
      setView(next);
      active.current = new Set(
        sameDashboard ? [...active.current].filter((id) => !!doc.manifest.components[id]) : [],
      );
      void request([...active.current]);
    },
    [request, usePreparedView],
  );
  useEffect(() => {
    live.current = true;
    accept(initial);
    return () => {
      live.current = false;
      generation.current++;
      if (flushTimer.current !== null) clearTimeout(flushTimer.current);
      flushTimer.current = null;
      queued.current.clear();
      versions.current.clear();
      pending.current.clear();
    };
  }, [initial, accept]);
  const activate = useCallback(
    (id: string) => {
      active.current.add(id);
      if (!loaded.current.has(id)) void request([id]);
    },
    [request],
  );
  const setFilters = (updates: ReadonlyMap<string, any[]>) => {
    const targets = new Set<string>();
    let changed = false;
    const filters = reader.current.filters.map((filter) => {
      const update = updates.get(filter.id);
      const values = update && restrictFilterValues(current.current.id, filter, update);
      if (!values || (filter.values.length === values.length && filter.values.every((value, index) => value === values[index]))) return filter;
      changed = true;
      filter.componentIds.forEach((id) => targets.add(id));
      return { ...filter, values };
    });
    if (!changed) return;
    const clearedLinkage = updates.has("runtime-linkage") && (updates.get("runtime-linkage")?.length ?? 0) === 0;
    invalidate({
      ...reader.current,
      ...(clearedLinkage ? { linkageSource: undefined, linkageValue: undefined } : {}),
      filters,
      tables: Object.fromEntries(
        Object.entries(reader.current.tables).map(([key, state]) => [
          key,
          targets.has(key) ? { ...state, page: 1 } : state,
        ]),
      ),
    }, [...targets]);
  };
  const setFilter = (id: string, values: any[]) => setFilters(new Map([[id, values]]));
  const setTable = (id: string, state: TableState) => {
    const before = reader.current.tables[id];
    const next = {
      ...reader.current,
      tables: { ...reader.current.tables, [id]: state },
    };
    if (
      before &&
      before.keyword === state.keyword &&
      before.page === state.page &&
      before.pageSize === state.pageSize &&
      before.sortCol === state.sortCol &&
      before.sortDir === state.sortDir
    ) {
      reader.current = next;
      setView(next);
      return;
    }
    invalidate(next, [id]);
  };
  const setGrain = (id: string, grain: string) =>
    invalidate({
      ...reader.current,
      grains: { ...reader.current.grains, [id]: grain },
    }, [id]);
  const resetFilters = async (ids: readonly string[]) => {
    const doc = current.current;
    const filters = reader.current.filters;
    const updates = await resolveResetValues(doc, filters, ids, call);
    if (live.current && current.current === doc && reader.current.filters === filters) setFilters(updates);
  };
  const link = (filter: Filter, sourceId: string, selectedValue?: string | number | boolean) => {
    const previous = reader.current.filters.find((item) => item.id === "runtime-linkage");
    const targets = [...new Set([...(previous?.componentIds ?? []), ...filter.componentIds])];
    invalidate({
      ...reader.current,
      linkageSource: filter.values.length ? sourceId : undefined,
      linkageValue: filter.values.length ? (selectedValue ?? filter.values[0]) : undefined,
      filters: [
        ...reader.current.filters.filter((f) => f.id !== "runtime-linkage"),
        filter,
      ],
      tables: {},
    }, targets);
  };
  const selectPoint = (id: string, point: Config) => {
    const doc = current.current;
    const c = doc.manifest.components[id],
      binding = c.binding;
    if (!binding?.categoryField || !binding.datasetId) return;
    const raw = extractSelectedCategory(c, point);
    if (raw == null) return;
    const type = doc.manifest.datasets[binding.datasetId]?.fields[binding.categoryField]?.type;
    const consumers = linkageConsumers(doc, id, binding.categoryField);
    if (!consumers.length) return;
    const old = reader.current.filters.find((f) => f.id === "runtime-linkage");
    const range = binding.timeGrain && type === "date" ? timeGrainDateRange(raw) : undefined;
    if (range) {
      const same = reader.current.linkageSource === id &&
        (String(reader.current.linkageValue) === String(raw) ||
          (old?.op === "range" && old.values[0] === range[0] && old.values[1] === range[1]));
      link({
        id: "runtime-linkage",
        label: c.title,
        field: binding.categoryField,
        op: "range",
        values: same ? [] : range,
        componentIds: consumers,
      }, id, String(raw));
      return;
    }
    const value = type === "number" ? Number(raw) : type === "boolean" ? String(raw) === "true" : raw;
    if (type === "number" && !Number.isFinite(value)) return;
    const same = reader.current.linkageSource === id &&
      (reader.current.linkageValue === value || (old?.op === "in" && old.values[0] === value));
    link({
      id: "runtime-linkage",
      label: c.title,
      field: binding.categoryField,
      op: "in",
      values: same ? [] : [value],
      componentIds: consumers,
    }, id, value);
  };
  const reload = async () => {
    const doc = current.current;
    try {
      setError("");
      const result = await call(hasLiveData(doc) ? "dashboard_refresh" : "dashboard_preview", {
        dashboardId: doc.id,
      });
      if (live.current && current.current === doc) accept(result.document, true);
    } catch (e) {
      if (live.current && current.current === doc) setError(String(e));
    }
  };
  const save = async (operations: Config[]) => {
    setSaving(true);
    setError("");
    const doc = current.current;
    const isCurrent = () => live.current && current.current.id === doc.id && current.current.revision === doc.revision;
    let attempt: NonNullable<typeof pendingSave.current> | undefined;
    try {
      if (doc.progressive) {
        if (pendingSave.current?.dashboardId === doc.id) {
          attempt = pendingSave.current;
          // A retry first recovers a confirmed write whose document read failed.
          // Never replay operations
          // from an older editor against a newly read concurrent revision.
          const result = await call("dashboard_get", { dashboardId: doc.id, dataMode: "local" });
          if (!isCurrent()) return false;
          pendingSave.current = null;
          accept(result.document, true);
          setSaveRecoveryEpoch((epoch) => epoch + 1);
          setError(`已同步最新草稿（版本 ${result.document.revision}）。请核对内容后重新进入编辑。`);
          return false;
        }
        let failed = false;
        let submittedRevision: number | undefined;
        try {
          const submitted = await call("dashboard_submit", {
            dashboardId: doc.id,
            expectedRevision: doc.revision,
            operations,
          });
          failed = !submitted.ok;
          submittedRevision = submitted.revision;
        } catch (e) {
          // MCP reports failed checks as an error; HTTP returns the receipt.
          // Both have already persisted the draft and need its new revision.
          if ((e as { code?: string } | null)?.code !== "DOCTOR_FAILED") throw e;
          failed = true;
        }
        if (!isCurrent()) return false;
        attempt = { dashboardId: doc.id, outcome: failed ? "failed" : "saved", revision: submittedRevision };
        pendingSave.current = attempt;
        const result = await call("dashboard_get", {
          dashboardId: doc.id,
          dataMode: "local",
        });
        if (!isCurrent()) return false;
        pendingSave.current = null;
        accept(result.document, true);
        if (failed) {
          setError("保存的草稿未通过检查，尚未生成检查点。请查看指标定义与数据绑定。");
          return false;
        }
        return true;
      } else {
        current.current = (
          await call("dashboard_patch", {
            dashboardId: doc.id,
            expectedRevision: doc.revision,
            operations,
          })
        ).document;
      }
      const result = await call("dashboard_get", {
        dashboardId: doc.id,
        dataMode: "local",
      });
      accept(result.document, true);
      return true;
    } catch (e) {
      if (live.current && current.current.id === doc.id && (!doc.progressive || current.current.revision === doc.revision)) {
        const recovery = pendingSave.current;
        if (doc.progressive && recovery?.dashboardId === doc.id) {
          const status = recovery.outcome === "saved" ? `提交已保存${recovery.revision ? `（版本 ${recovery.revision}）` : ""}，页面暂未同步。`
            : "草稿已写入但未通过检查，页面暂未同步。";
          setError(`${status}再次点击保存将只重新读取最新草稿并结束当前编辑，请核对后继续。${String(e)}`);
        } else setError(String(e));
      }
      return false;
    } finally {
      if (attempt && pendingSave.current === attempt && !isCurrent()) pendingSave.current = null;
      setSaving(false);
    }
  };
  const setAnnotations = useCallback((annotations: Config[]) => {
    current.current = {
      ...current.current,
      manifest: { ...current.current.manifest, annotations },
    };
    setDocument((previous) => ({
      ...previous,
      manifest: { ...previous.manifest, annotations },
    }));
  }, []);
  return {
    document,
    view,
    loading,
    error,
    errors,
    saving,
    saveRecoveryEpoch,
    dataEpoch,
    activate,
    setFilter,
    setFilters,
    setTable,
    setGrain,
    resetFilters,
    link,
    selectPoint,
    reload,
    save,
    accept,
    setError,
    setAnnotations,
    loaded,
    retry: (id: string) => request([id]),
  };
}

export function layoutOperations(
  title: string,
  layouts: Record<string, Position[]>,
) {
  return [
    { op: "set_title", value: title },
    ...Object.entries(layouts).map(([breakpoint, value]) => ({
      op: "set_layout",
      breakpoint,
      value,
    })),
  ];
}
