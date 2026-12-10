import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { extractSelectedCategory, useDashboardRuntime } from "./runtime";
import { useVisibleVersionCheck } from "./resource-refresh";
import type { Config, Document } from "./types";

afterEach(cleanup);

function document(): Document {
  return {
    id: "runtime-interaction",
    revision: 1,
    manifest: {
      title: "Runtime interaction",
      components: {
        source: { kind: "legacy", family: "chart", title: "区域收入", binding: { datasetId: "sales" } },
        total: { kind: "legacy", family: "kpi", title: "收入", binding: { datasetId: "sales" } },
        details: { kind: "table", title: "明细", datasetId: "sales" },
      },
      filters: [{ id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: ["total", "details"] }],
      layout: {}, metrics: {}, datasets: {},
    },
    snapshot: { datasets: {} },
    computed: { components: { total: { value: 11 } }, tables: {} },
  };
}

function patch(id: string | string[], value = 100): Config {
  const ids = typeof id === "string" ? [id] : id;
  return { id: "runtime-interaction", revision: 1, computed: { components: Object.fromEntries(ids.map((id) => [id, { value }])) } };
}

// @wu-test type=integration | scope=useDashboardRuntime.setFilter | protects=局部筛选重新查询未关联图表或清空已显示数值
it("updates only filter consumers and retains the displayed value while waiting", async () => {
  let complete: ((result: Config) => void) | undefined;
  const call = mock(async (_name: string, args: Config = {}) => {
    if (args.filters[0].values.length) return new Promise<Config>((resolve) => { complete = resolve; });
    return patch(args.componentIds);
  });
  const initial = document();
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("source"); result.current.activate("total"); });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  call.mockClear();
  act(() => result.current.setFilter("region", ["华东"]));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  expect(call.mock.calls[0][1]!.componentIds).toEqual(["total"]);
  expect(result.current.document.computed?.components.total.value).toBe(100);
  await act(async () => { complete!(patch("total", 200)); });
  expect(result.current.document.computed?.components.total.value).toBe(200);
});

// @wu-test type=integration | scope=useDashboardRuntime.setFilters | protects=首屏组件逐个查询，筛选应用时条件拆开或受影响表格未回到首页
it("loads newly visible components together and batches all affected components when applying filters", async () => {
  const call = mock(async (_name: string, args: Config = {}) => patch(args.componentIds));
  const initial = document();
  initial.manifest.filters.push({
    id: "keyword", label: "关键词", field: "region", op: "contains", values: ["旧条件"], componentIds: ["details"],
  });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => {
    result.current.setTable("details", { page: 3, pageSize: 10 });
    result.current.activate("source");
    result.current.activate("total");
    result.current.activate("details");
  });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  expect(call.mock.calls.map(([, args]) => args!.componentIds)).toEqual([["source", "total", "details"]]);
  call.mockClear();

  act(() => result.current.setFilters(new Map([["region", ["华东"]], ["keyword", []]])));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  const queries = call.mock.calls.map(([, args]) => args!);
  expect(queries).toHaveLength(1);
  expect(queries[0].componentIds.toSorted()).toEqual(["details", "total"]);
  expect(queries[0].filters.map((filter: { values: unknown[] }) => filter.values)).toEqual([["华东"], []]);
  expect(queries[0].tableStates.details.page).toBe(1);
  expect(result.current.document.manifest.filters.map((filter) => filter.values)).toEqual([[], ["旧条件"]]);
});

// @wu-test type=integration | scope=useDashboardRuntime.resetFilters | protects=重置清空已保存默认值、按旧条件查询候选，或找不到默认值时清空当前选择
it("restores saved defaults and resolves an available choice within the reset scope", async () => {
  const initial = document();
  initial.manifest.filters.push({
    id: "period", label: "期间", field: "period", op: "in", values: ["本月"], componentIds: ["details"],
  }, {
    id: "customer", label: "客户", field: "customer", op: "in", scope: "table", values: [], componentIds: ["details"],
  });
  const call = mock(async (_name: string, args: Config = {}) =>
    ({ values: args.filterId === "region" ? ["华东"] : [] }));
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => result.current.setFilters(new Map([
    ["region", ["华南"]], ["period", ["上月"]], ["customer", ["代理 A"]],
  ])));
  await act(async () => result.current.resetFilters(["period", "region"]));
  expect(call).toHaveBeenCalledWith("dashboard_filter_options", expect.objectContaining({
    filterId: "region", limit: 1, filters: [
      expect.objectContaining({ id: "period", values: ["本月"] }),
      expect.objectContaining({ id: "customer", values: ["代理 A"] }),
    ],
  }));
  expect(result.current.view.filters.map(filter => filter.values)).toEqual([["华东"], ["本月"], ["代理 A"]]);
  await act(async () => {
    await expect(result.current.resetFilters(["customer"])).rejects.toThrow("没有可用的默认筛选值");
  });
  expect(result.current.view.filters.map(filter => filter.values)).toEqual([["华东"], ["本月"], ["代理 A"]]);
});

// @wu-test type=integration | scope=useDashboardRuntime.request | protects=新筛选结果被旧批次覆盖，或旧批次中仍有效的组件结果丢失
it("keeps only the still-current components from an older batch", async () => {
  const responses: ((result: Config) => void)[] = [];
  const call = mock(() => new Promise<Config>((resolve) => { responses.push(resolve); }));
  const initial = document();
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("source"); result.current.activate("total"); });
  await waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  act(() => result.current.setFilter("region", ["华东"]));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  await act(async () => { responses[1](patch("total", 200)); });
  await act(async () => { responses[0](patch(["source", "total"], 100)); });
  expect(result.current.document.computed?.components.total.value).toBe(200);
  expect(result.current.document.computed?.components.source.value).toBe(100);
  expect(result.current.loading).toEqual([]);
});

// @wu-test type=integration | scope=useDashboardRuntime.setTable | protects=表格翻页导致全部指标和图表重复查询
it("queries only the table when its page changes", async () => {
  const call = mock(async (_name: string, args: Config = {}) => patch(args.componentIds));
  const initial = document();
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("source"); result.current.activate("total"); result.current.activate("details"); });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  call.mockClear();
  act(() => result.current.setTable("details", { page: 2, pageSize: 10 }));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]!.componentIds).toEqual(["details"]);
  expect(call.mock.calls[0][1]!.tableStates.details.page).toBe(2);
});

// @wu-test type=integration | scope=useDashboardRuntime.link | protects=柱图联动把来源图本身过滤成单根柱子或刷新无关组件
it("preserves the source chart when applying linkage to other components", async () => {
  const call = mock(async (_name: string, args: Config = {}) => patch(args.componentIds));
  const initial = document();
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("source"); result.current.activate("total"); result.current.activate("details"); });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  call.mockClear();
  act(() => result.current.link({
    id: "runtime-linkage", label: "区域收入", field: "region", op: "in", values: ["华东"], componentIds: ["total", "details"],
  }, "source"));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  expect(call.mock.calls.map(([, args]) => args!.componentIds.toSorted())).toEqual([["details", "total"]]);
  expect(result.current.view.linkageSource).toBe("source");
  expect(result.current.document.computed?.components.source.value).toBe(100);
});

// @wu-test type=integration | scope=useDashboardRuntime 实时 SQL 刷新 | protects=同版本刷新复用旧值或丢失联动条件及表格页码
it("reloads live data at the same revision with the active linkage and table state", async () => {
  const initial = document();
  initial.manifest.components.source.binding.categoryField = "region";
  initial.manifest.datasets.sales = { mode: "live", fields: { region: { type: "string" } } };
  let value = 100;
  const call = mock(async (name: string, args: Config = {}) => name === "dashboard_refresh"
    ? { document: initial }
    : patch(args.componentIds, value));
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("total"); result.current.activate("details"); });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  act(() => result.current.link({
    id: "runtime-linkage", label: "区域收入", field: "region", op: "in",
    values: ["华东"], componentIds: ["total", "details"],
  }, "source"));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  act(() => result.current.setTable("details", { page: 2, pageSize: 10 }));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  call.mockClear();
  value = 200;

  await act(async () => result.current.reload());

  expect(call.mock.calls[0][0]).toBe("dashboard_refresh");
  await waitFor(() => expect(result.current.document.computed?.components.total.value).toBe(200));
  const reads = call.mock.calls.filter(([name]) => name === "dashboard_view");
  expect(reads).toHaveLength(1);
  for (const [, args] of reads) {
    expect(args?.expectedRevision).toBe(initial.revision);
    expect(args?.filters.at(-1)).toMatchObject({ id: "runtime-linkage", values: ["华东"] });
    expect(args?.tableStates.details.page).toBe(2);
  }
  expect(result.current.view.linkageSource).toBe("source");
});

// @wu-test type=boundary | scope=useDashboardRuntime 文档权限 | protects=实时刷新响应缺少权限字段导致仅编辑者重新看到发布入口
it("retains publication availability when refreshing the same document", async () => {
  const initial = document();
  initial.publicationAvailable = false;
  initial.manifest.datasets.sales = { mode: "live" };
  const refreshed = { ...initial, publicationAvailable: undefined };
  const call = mock(async () => ({ document: refreshed }));
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  await act(async () => result.current.reload());
  expect(result.current.document.publicationAvailable).toBe(false);
  act(() => result.current.accept({ ...refreshed, publicationAvailable: true }));
  expect(result.current.document.publicationAvailable).toBe(true);
  act(() => result.current.accept({ ...refreshed, id: "another" }));
  expect(result.current.document.publicationAvailable).toBeUndefined();
});

// @wu-test type=integration | scope=作者工作区保存 | protects=一次保存拆成多次修改往返，或省略检查点和版本校验
it("submits the author edit once and then reads its saved document", async () => {
  const initial = { ...document(), progressive: true };
  const saved = { ...initial, revision: 2 };
  const call = mock(async (name: string) => name === "dashboard_submit"
    ? { ok: true, revision: 2 }
    : { document: saved });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  const operations = [{ op: "set_title", value: "Updated" }];

  await act(async () => { expect(await result.current.save(operations)).toBe(true); });

  expect(call.mock.calls.map(([name]) => name)).toEqual(["dashboard_submit", "dashboard_get"]);
  expect(call).toHaveBeenNthCalledWith(1, "dashboard_submit", {
    dashboardId: initial.id, expectedRevision: 1, operations,
  });
  expect(result.current.document.revision).toBe(2);
});

// @wu-test type=boundary | scope=保存检查失败 | protects=检查失败后丢失已写入草稿或重试仍携带过期修订号
it.each(["receipt", "mcp"])("keeps the failed draft revision for repair after %s validation errors", async (transport) => {
  const initial = { ...document(), progressive: true };
  let revision = 1, fail = true;
  const submissions: number[] = [];
  const call = mock(async (name: string, args: Config = {}) => {
    if (name === "dashboard_submit") {
      submissions.push(args.expectedRevision);
      revision++;
      if (fail && transport === "mcp") throw Object.assign(Error("Draft checks failed"), { code: "DOCTOR_FAILED" });
      return { ok: !fail, revision };
    }
    return { document: { ...initial, revision } };
  });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));

  await act(async () => { expect(await result.current.save([])).toBe(false); });
  expect(result.current.document.revision).toBe(2);
  expect(result.current.error).toContain("未通过检查");
  fail = false;
  await act(async () => { expect(await result.current.save([])).toBe(true); });
  expect(submissions).toEqual([1, 2]);
  expect(result.current.document.revision).toBe(3);
});

// @wu-test type=boundary | scope=保存期间版本切换 | protects=迟到的保存读取覆盖新打开的修订
it.each(["success", "error"])("does not replace a newer document or retain recovery after a late save %s", async (outcome) => {
  const initial = { ...document(), progressive: true };
  let complete: ((value: Config) => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  let reads = 0;
  const call = mock(async (name: string, args: Config = {}) => name === "dashboard_submit"
    ? { ok: true, revision: args.expectedRevision + 1 }
    : reads++ === 0
      ? new Promise<Config>((resolve, fail) => { complete = resolve; reject = fail; })
      : { document: { ...initial, revision: 4 } });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  let saving: Promise<boolean>;
  act(() => { saving = result.current.save([]); });
  await waitFor(() => expect(complete).toBeDefined());
  act(() => result.current.accept({ ...initial, revision: 3 }));
  await act(async () => {
    if (outcome === "error") reject!(Error("Late read failure"));
    else complete!({ document: { ...initial, revision: 2 } });
    expect(await saving).toBe(false);
  });
  expect(result.current.document.revision).toBe(3);
  expect(result.current.error).toBe("");
  await act(async () => { expect(await result.current.save([{ op: "set_title", value: "Fresh edit" }])).toBe(true); });
  const submits = call.mock.calls.filter(([name]) => name === "dashboard_submit");
  expect(submits.map(([, args]) => args?.expectedRevision)).toEqual([1, 3]);
  expect(result.current.document.revision).toBe(4);
  expect(result.current.saveRecoveryEpoch).toBe(0);
});

// @wu-test type=boundary | scope=已写入保存的回读恢复 | protects=回读失败后重放已提交修改，或抬高修订号覆盖另一作者的更新
it.each(["saved", "receipt", "mcp"])("reconciles a lost document read after %s before allowing fresh edits", async (outcome) => {
  const initial = { ...document(), progressive: true };
  let remote = initial, readFails = true;
  const submitted: Config[] = [];
  const call = mock(async (name: string, args: Config = {}) => {
    if (name === "dashboard_submit") {
      submitted.push(args);
      remote = { ...remote, revision: remote.revision + 1 };
      if (outcome === "mcp") throw Object.assign(Error("Draft checks failed"), { code: "DOCTOR_FAILED" });
      return { ok: outcome === "saved", revision: remote.revision };
    }
    if (readFails) { readFails = false; throw Error("Temporary read failure"); }
    return { document: remote };
  });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  const original = [{ op: "set_title", value: "Original edit" }];
  await act(async () => { expect(await result.current.save(original)).toBe(false); });
  expect(result.current.document.revision).toBe(1);
  expect(result.current.error).toContain("只重新读取最新草稿");

  remote = { ...remote, revision: 3, manifest: { ...remote.manifest, title: "Concurrent author" } };
  const retry = [{ op: "set_title", value: "Stale retry" }];
  await act(async () => { expect(await result.current.save(retry)).toBe(false); });
  expect(submitted).toHaveLength(1);
  expect(call.mock.calls.map(([name]) => name)).toEqual(["dashboard_submit", "dashboard_get", "dashboard_get"]);
  expect(result.current.document.revision).toBe(3);
  expect(result.current.document.manifest.title).toBe("Concurrent author");
  expect(result.current.saveRecoveryEpoch).toBe(1);
  expect(result.current.error).toContain("核对内容后重新进入编辑");

  // Only a later explicit edit may submit against the freshly reviewed version.
  const fresh = [{ op: "set_title", value: "Reviewed edit" }];
  await act(async () => { await result.current.save(fresh); });
  expect(submitted).toHaveLength(2);
  expect(submitted[1]).toMatchObject({ expectedRevision: 3, operations: fresh });
});

// @wu-test type=boundary | scope=保存明确拒绝 | protects=普通版本冲突或无效操作被当作已持久化保存并清空当前编辑
it.each(["REVISION_CONFLICT", "INVALID_OPERATION"])("preserves the normal editor retry path after %s", async (code) => {
  const initial = { ...document(), progressive: true };
  const call = mock(async () => { throw Object.assign(Error("Explicit rejection"), { code }); });
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  await act(async () => { await result.current.save([]); });
  await act(async () => { await result.current.save([]); });
  expect(call.mock.calls).toHaveLength(2);
  expect(result.current.document).toBe(initial);
  expect(result.current.saveRecoveryEpoch).toBe(0);
  expect(result.current.error).toBe("Error: Explicit rejection");
});

// @wu-test type=integration | scope=useDashboardRuntime.selectPoint | protects=散点、热力、流程图和时间粒度图表点击联动提取错误或清除后残留高亮状态
it("extracts linkage values across chart shapes, converts time-grain clicks to date ranges and clears linkage state", async () => {
  expect(extractSelectedCategory({ config: { code: "r01" } }, { componentType: "series", value: [12, 34, "京沪线"], name: "" })).toBe("京沪线");
  expect(extractSelectedCategory({ config: { code: "r02" } }, { componentType: "series", value: [1, 2, 3, "金卡"], name: "" })).toBe("金卡");
  expect(extractSelectedCategory({ config: { code: "r03" } }, { componentType: "series", value: [0, 1, 0.5], data: { record: { category: "华东" } } })).toBe("华东");
  expect(extractSelectedCategory({ config: { code: "f02" } }, { componentType: "series", dataType: "edge", name: "A > B" })).toBeUndefined();

  const call = mock(async (_name: string, args: Config = {}) => patch(args.componentIds));
  const initial = document();
  initial.manifest.datasets.sales = { fields: { region: { type: "string" }, date: { type: "date" } } };
  initial.manifest.components.source = {
    kind: "legacy", family: "chart", title: "月度趋势",
    config: { code: "t06" },
    binding: { datasetId: "sales", categoryField: "date", timeGrain: true },
  };
  const { result } = renderHook(() => useDashboardRuntime(initial, call));
  act(() => { result.current.activate("source"); result.current.activate("total"); result.current.activate("details"); });
  await waitFor(() => expect(result.current.loading).toEqual([]));
  call.mockClear();

  act(() => result.current.selectPoint("source", { componentType: "series", name: "2026-02" }));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  expect(result.current.view.linkageSource).toBe("source");
  expect(result.current.view.linkageValue).toBe("2026-02");
  expect(result.current.view.filters.at(-1)).toMatchObject({
    id: "runtime-linkage", op: "range", field: "date", values: ["2026-02-01", "2026-02-28"],
  });

  // Clearing the linkage chip clears linkageSource and linkageValue
  act(() => result.current.setFilter("runtime-linkage", []));
  await waitFor(() => expect(result.current.loading).toEqual([]));
  expect(result.current.view.linkageSource).toBeUndefined();
  expect(result.current.view.linkageValue).toBeUndefined();
});

// @wu-test type=integration | scope=在线页面版本检查 | protects=页面空闲时持续发送请求或切回页面后未刷新版本
it("checks only when returning to the visible page", async () => {
  const call = mock(async () => ({ dashboardRevision: 2 }));
  const reload = mock(async () => {});
  const setError = mock(() => {});
  renderHook(() => useVisibleVersionCheck({ call, dashboardId: "board", revision: 1, blocked: false, staticMode: false, reload, setError }));
  expect(call).not.toHaveBeenCalled();
  await act(async () => { globalThis.document.dispatchEvent(new Event("visibilitychange")); });
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  expect(call).toHaveBeenCalledTimes(1);
});

// @wu-test type=boundary | scope=在线页面未保存编辑 | protects=切回页面时新版本自动覆盖未保存的编辑
it("warns instead of reloading while editing", async () => {
  const call = mock(async () => ({ dashboardRevision: 2 }));
  const reload = mock(async () => {});
  const setError = mock(() => {});
  renderHook(() => useVisibleVersionCheck({ call, dashboardId: "board", revision: 1, blocked: true, staticMode: false, reload, setError }));
  await act(async () => { globalThis.document.dispatchEvent(new Event("visibilitychange")); });
  expect(reload).not.toHaveBeenCalled();
  expect(setError).toHaveBeenCalledWith("看板已更新，请完成当前操作后重新加载。");
});
