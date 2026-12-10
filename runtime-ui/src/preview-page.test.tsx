import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, mock, setSystemTime } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { DataUpdate } from "./publication-refresh";
import { WorkspaceCatalog, WorkspacePublish } from "./workspace-center";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { WebAccess } from "./web-access";
import { PreviewPage } from "./preview-page";
import { createVersionReader } from "./cos-client";
import { resolveFilterDefaults } from "./filter-defaults";
import type { Config, Document } from "./types";
import type { Download } from "./host";

class VisibleObserver {
  constructor(private notify: IntersectionObserverCallback) {}
  observe() { this.notify([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
  unobserve() {}
  disconnect() {}
}

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// @wu-test type=integration | scope=PreviewPage 发布预览 | protects=表格及明细导出丢失后续页、遗留旧筛选，或读者无法保存发布页列配置
it("downloads chart data and all matching table pages using the latest filters", async () => {
  const doc: Document = {
    id: "sales", revision: 1, readerTableSettingsEndpoint: "table-settings/generation",
    manifest: {
      title: "门店看板",
      metrics: {}, layout: {},
      components: {
        trend: { kind: "legacy", family: "chart", title: "销售趋势", config: {
          renderer: "html", html: "<p>趋势</p>", table: { headers: ["数值"], rows: [[42]] },
        } },
        orders: { kind: "table", title: "订单", datasetId: "sales",
          presentation: { tableState: { columns: ["order", "region", "internal"], visible: ["order", "region"] } } },
      },
      datasets: { sales: { fields: {
        region: { label: "地区", type: "string" },
        order: { label: "订单号", type: "number" },
        internal: { label: "备注", type: "string" },
      } } },
      filters: [{ id: "region", label: "地区", field: "region", op: "contains", alwaysVisible: true,
        values: [], componentIds: ["orders"] }],
    },
    snapshot: { datasets: { sales: [
      ...Array.from({ length: 10001 }, (_, order) => ({ region: "华东", order, internal: "未显示" })),
      { region: "华南", order: 10001 },
    ] } },
  };
  const replacements = [
    [globalThis, "IntersectionObserver", VisibleObserver],
    [globalThis, "ResizeObserver", ResizeObserverStub],
    [globalThis, "NodeFilter", window.NodeFilter],
    [globalThis, "HTMLInputElement", window.HTMLInputElement],
    [window, "matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })],
  ] as const;
  const previous = replacements.map(([target, key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    return { target, key, descriptor };
  });
  const fetchFromServer = globalThis.fetch;
  const request = mock(async () => { throw Error("预览应使用包内数据"); });
  const downloads: { name: string; text: string }[] = [];
  const download: Download = async ({ name, blob }) => { downloads.push({ name, text: await blob.text() }); };
  const tableSettingsCall = mock(async (_path: string, _settings?: Config) => ({ saved: true }));
  globalThis.fetch = request as unknown as typeof fetch;
  try {
    render(<TooltipProvider><PreviewPage document={doc} dataCall={createVersionReader(doc, "").call} published download={download} tableSettingsCall={tableSettingsCall} /></TooltipProvider>);
    expect(screen.getByRole("button", { name: "页面全屏" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "采集配置" })).toBeNull();
    expect(screen.getByRole("button", { name: "业务口径" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放大图表" }));
    const dialog = within(await screen.findByRole("dialog", { name: /销售趋势/ }));
    fireEvent.click(dialog.getByRole("button", { name: "显示数据表" }));
    expect(await dialog.findByRole("cell", { name: "42" })).toBeTruthy();
    fireEvent.keyDown(dialog.getByRole("button", { name: "更多图表操作" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "导出 CSV" }));
    await waitFor(() => expect(downloads[0]).toEqual({ name: "trend.csv", text: '"数值"\r\n"42"' }));
    fireEvent.click(dialog.getByRole("button", { name: "还原图表" }));
    await screen.findByRole("button", { name: "订单号" });
    fireEvent.click(screen.getByRole("button", { name: "订单号" }));
    fireEvent.click(screen.getByRole("button", { name: "订单号" }));
    fireEvent.change(screen.getByRole("textbox", { name: "地区" }), { target: { value: "华东" } });
    fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    const lines = downloads[1].text.split("\r\n");
    expect(downloads[1].name).toBe("orders.csv");
    expect(lines).toHaveLength(10002);
    expect(lines[0]).toBe('"订单号","地区"');
    expect(lines[1]).toBe('"10000","华东"');
    expect(lines.at(-1)).toBe('"0","华东"');
    expect(downloads[1].text).not.toContain("华南");
    fireEvent.change(screen.getByRole("textbox", { name: "地区" }), { target: { value: "华南" } });
    fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(downloads[2]?.text).toBe('"订单号","地区"\r\n"10001","华南"'));
    expect(screen.queryByRole("button", { name: "编辑布局" })).toBeNull();
    expect(screen.queryByRole("button", { name: "保存列配置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "导出 HTML" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "自定义列配置" }));
    const settings = within(await screen.findByRole("dialog", { name: "自定义列配置" }));
    fireEvent.click(settings.getByRole("checkbox", { name: "地区" }));
    fireEvent.click(settings.getByRole("button", { name: "保存列配置" }));
    expect(tableSettingsCall).toHaveBeenCalledWith("table-settings/generation", {
      componentId: "orders", columns: ["order", "region", "internal"], visible: ["order"],
    });
    fireEvent.keyDown(settings.getByRole("button", { name: "保存列配置" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "自定义列配置" })).toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "地区" }), { target: { value: "华东" } });
    fireEvent.click(screen.getByRole("button", { name: "订单 指标定义与语义" }));
    const details = within(await screen.findByRole("dialog", { name: "订单" }));
    await details.findByRole("cell", { name: "0" });
    fireEvent.click(details.getByRole("button", { name: "下一页" }));
    expect(await details.findByRole("cell", { name: "10" })).toBeTruthy();
    fireEvent.click(details.getByRole("button", { name: "导出 CSV" }));
    await waitFor(() => expect(downloads[3]?.name).toBe("orders-details.csv"));
    const detailLines = downloads[3].text.split("\r\n");
    expect(detailLines).toHaveLength(10002);
    expect(detailLines.at(-1)).toContain('"10000"');
    expect(downloads[3].text).not.toContain("华南");
    expect(request).not.toHaveBeenCalled();
  } finally {
    cleanup();
    globalThis.fetch = fetchFromServer;
    for (const { target, key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  }
});

const dateDashboard: Document = {
  id: "sales", revision: 1,
  manifest: {
    title: "门店看板", metrics: {}, layout: {}, meta: { timeZone: "Asia/Shanghai" },
    components: { orders: { kind: "table", title: "订单", datasetId: "sales" } },
    datasets: { sales: { fields: { day: { label: "日期", type: "date" } } } },
    filters: [
      { id: "day", label: "业务日期", field: "day", op: "in", selectionMode: "single",
        values: ["2026-12-06"], componentIds: ["orders"], hiddenOptions: ["2026-12-09"],
        optionOrder: ["2026-12-08", "2026-12-07"], defaultExpression: "addDays(today(), -1)" },
    ],
  },
  snapshot: { datasets: { sales: ["06", "07", "08", "09"].map(day => ({ day: `2026-12-${day}` })) } },
};

// @wu-test type=integration | scope=PreviewPage 筛选选项权限 | protects=未启用时丢失原选项或启用后显示其他用户的选项与默认值
it("uses host-supplied options only when filter access is enabled", async () => {
  const previous = window.__chartsFilterAccess;
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: ResizeObserverStub });
  const doc = { ...dateDashboard, manifest: { ...dateDashboard.manifest, components: {} } };
  const read = mock(async () => ({ values: ["2026-12-06", "2026-12-07", "2026-12-08"], hasMore: false }));
  const open = () => render(<TooltipProvider><PreviewPage document={doc} dataCall={read} /></TooltipProvider>);
  const picker = () => screen.findByRole("combobox", { name: /业务日期/ });
  try {
    setSystemTime(new Date("2026-12-07T16:30:00Z"));
    window.__chartsFilterAccess = { allowedValues: { sales: { day: [] } } };
    const unrestricted = open();
    fireEvent.click(await picker());
    expect(await screen.findByRole("option", { name: "2026-12-06" })).toBeTruthy();
    expect(read).toHaveBeenCalled();
    unrestricted.unmount();
    read.mockClear();

    window.__chartsFilterAccess = {
      enabled: true, allowedValues: { sales: { day: ["2026-12-08", "2026-12-09", "2026-12-08"] } },
    };
    const restricted = open();
    const control = await picker();
    expect(control.textContent).toContain("未筛选");
    fireEvent.click(control);
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["2026-12-08"]);
    fireEvent.change(screen.getByPlaceholderText("搜索选项"), { target: { value: "2026-12-07" } });
    expect(screen.queryByRole("option")).toBeNull();
    expect(read).not.toHaveBeenCalled();
    restricted.unmount();

    window.__chartsFilterAccess = { enabled: true, allowedValues: { sales: { day: [] } } };
    open();
    expect(await picker()).toHaveProperty("disabled", true);
  } finally {
    cleanup();
    setSystemTime();
    window.__chartsFilterAccess = previous;
    if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  }
});

// @wu-test type=integration | scope=PreviewPage 发布读者筛选 | protects=跨时区重开时沿用旧默认值、隐藏项仍可选择或重置后丢失动态日期
it("applies yesterday in dashboard time, orders visible choices and allows a reader override", async () => {
  const observer = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const matchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: VisibleObserver });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: ResizeObserverStub });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const open = () => render(<TooltipProvider><PreviewPage document={dateDashboard} dataCall={createVersionReader(dateDashboard, "").call} published /></TooltipProvider>);
  try {
    setSystemTime(new Date("2026-12-07T16:30:00Z"));
    const first = open();
    expect(await screen.findByRole("cell", { name: "2026-12-07" })).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: /业务日期/ }));
    await screen.findByRole("option", { name: "2026-12-08" });
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["2026-12-08", "2026-12-07", "2026-12-06"]);
    fireEvent.click(screen.getByRole("option", { name: "2026-12-06" }));
    expect(await screen.findByRole("cell", { name: "2026-12-06" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: "2026-12-07" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "恢复默认筛选" }));
    expect(await screen.findByRole("cell", { name: "2026-12-07" })).toBeTruthy();
    first.unmount();

    setSystemTime(new Date("2026-12-08T16:30:00Z"));
    const second = open();
    expect(await screen.findByRole("cell", { name: "2026-12-08" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: "2026-12-06" })).toBeNull();
    second.unmount();

    setSystemTime(new Date("2026-12-09T16:30:00Z"));
    open();
    expect((await screen.findByRole("combobox", { name: /业务日期/ })).textContent).toContain("未筛选");
    expect(await screen.findByRole("cell", { name: "2026-12-09" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "恢复默认筛选" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: /业务日期/ }).textContent).toContain("2026-12-08"));
    await waitFor(() => expect(Boolean(screen.queryByRole("cell", { name: "2026-12-09" }))).toBe(false));
    expect(screen.getByRole("cell", { name: "2026-12-08" })).toBeTruthy();
  } finally {
    cleanup();
    setSystemTime();
    if (observer) Object.defineProperty(globalThis, "IntersectionObserver", observer);
    else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
    if (matchMedia) Object.defineProperty(window, "matchMedia", matchMedia);
    else Reflect.deleteProperty(window, "matchMedia");
  }
});

// @wu-test type=boundary | scope=日期默认表达式 | protects=无效结果覆盖页面查询，或跨周、季度和闰年月末的日期边界计算错误
it("clears invalid date defaults and evaluates a valid date range", async () => {
  const entry = dateDashboard.manifest.filters[0];
  const doc = { ...dateDashboard, manifest: { ...dateDashboard.manifest, filters: [
    { ...entry, defaultExpression: "today()" },
    { ...entry, id: "invalid", defaultExpression: "unknown()" },
    { ...entry, id: "range", op: "range" as const, defaultExpression: "dateRange(startOfMonth(today()), today())" },
    { ...entry, id: "reversed", op: "range" as const, defaultExpression: "dateRange(today(), startOfMonth(today()))" },
  ] } };
  const read = createVersionReader(doc, "").call;
  const result = await resolveFilterDefaults(doc, read, new Date("2026-12-09T16:30:00Z"));
  expect(result.manifest.filters.map(filter => filter.values)).toEqual([[], [], ["2026-12-01", "2026-12-10"], []]);
  const periods = { ...doc, manifest: { ...doc.manifest, filters: [
    { ...entry, id: "week", op: "range" as const, defaultExpression: 'dateRange(startOf(add(today(), -1, "week"), "week"), endOf(add(today(), -1, "week"), "week"))' },
    { ...entry, id: "quarter", op: "range" as const, defaultExpression: 'dateRange(startOf(today(), "quarter"), endOf(today(), "quarter"))' },
    { ...entry, id: "year", op: "range" as const, defaultExpression: 'dateRange(startOf(today(), "year"), endOf(today(), "year"))' },
    { ...entry, id: "month", op: "range" as const, defaultExpression: 'dateRange(add(today(), -1, "month"), today())' },
  ] } };
  const resolved = await resolveFilterDefaults(periods, read, new Date("2024-03-31T12:00:00Z"));
  expect(resolved.manifest.filters.map(filter => filter.values)).toEqual([
    ["2024-03-18", "2024-03-24"], ["2024-01-01", "2024-03-31"],
    ["2024-01-01", "2024-12-31"], ["2024-02-29", "2024-03-31"],
  ]);
});

// @wu-test type=integration | scope=PreviewPage 发布链接的采集配置 | protects=读者看不到定时规则、可以修改规则或采集后不刷新日志
it("shows the published schedule read-only and lets readers collect", async () => {
  const doc: Document = {
    id: "sales", revision: 1,
    manifest: { title: "原版本", components: {}, metrics: {}, datasets: {}, layout: {}, filters: [] },
    snapshot: { datasets: {}, updatedAt: "2026-12-01T00:00:00Z" },
  };
  let collected = false;
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return {
      canCollect: true, collector: { entry: "collect.sh" },
      schedule: { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" },
      nextRunAt: "2026-12-03T01:00:00Z", logs: [{
      startedAt: "2026-12-01T00:00:00Z", durationMs: collected ? 50 : 42, status: "success", trigger: "manual",
    }] };
    if (name === "workspace_reader_collect") {
      collected = true;
      return { ok: true };
    }
    throw Error(`Unexpected request ${name}`);
  });
  const fullscreen = mock(() => {});
  try {
    render(<TooltipProvider><PreviewPage document={doc} dataCall={createVersionReader(doc, "").call} published collectionCall={call} onFullscreen={fullscreen} /></TooltipProvider>);
    expect(screen.getByText(/^更新时间/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "页面全屏" }));
    expect(fullscreen).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    expect(await screen.findByRole("cell", { name: "42 ms" })).toBeTruthy();
    const panel = within(screen.getByRole("dialog", { name: "采集配置" }));
    const toggle = panel.getByRole<HTMLButtonElement>("switch", { name: "定时采集" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.disabled).toBe(true);
    const expression = panel.getByRole<HTMLInputElement>("textbox", { name: "表达式" });
    expect(expression.value).toBe("0 9 * * 1-5");
    expect(expression.disabled).toBe(true);
    expect(panel.getByRole<HTMLButtonElement>("combobox", { name: "时区" }).disabled).toBe(true);
    expect(panel.getByRole<HTMLButtonElement>("button", { name: "保存规则" }).disabled).toBe(true);
    const update = panel.getByRole<HTMLButtonElement>("button", { name: "立即更新" });
    expect(update.disabled).toBe(false);
    fireEvent.click(update);
    expect(await screen.findByRole("cell", { name: "50 ms" })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_reader_collect", { dashboardId: "sales" });
  } finally {
    cleanup();
  }
});

describe("web access", () => {
  const originalFetch = globalThis.fetch;
  const originalBoot = window.__chartsBoot;
  const webGlobals = ["location", "history", "sessionStorage", "NodeFilter", "HTMLInputElement"] as const;
  const originalGlobals = webGlobals.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  let applicationRoot: { unmount: () => void } | undefined;
  afterEach(() => {
    act(() => applicationRoot?.unmount());
    applicationRoot = undefined;
    cleanup();
    document.body.innerHTML = "";
    globalThis.fetch = originalFetch;
    window.__chartsBoot = originalBoot;
    window.sessionStorage.clear();
    webGlobals.forEach((key, index) => {
      const descriptor = originalGlobals[index];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  });

  // @wu-test type=integration | scope=预取的只读网页 | protects=已取得的数据文件未初始化浏览器查询，筛选候选项仍发服务器请求
  it("installs the browser reader before displaying a preloaded saved preview", async () => {
    for (const key of webGlobals)
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
    const previousWorker = Object.getOwnPropertyDescriptor(globalThis, "Worker");
    const previousResize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const previousPreload = window.__chartsInitialPreview;
    try {
      window.__chartsBoot = { mode: "web", projectRoot: "test", dashboardId: "preloaded", apiBase: "/api/v1/p/test/tools/", idleTimeout: null, readOnly: true };
      document.body.innerHTML = '<div id="root"></div>';
      const dashboard: Document = {
        id: "preloaded", revision: 1, storageFormat: "cos-v1", staticFiles: { sales: ["rows.parquet"] },
        browserSinglePage: true,
        manifest: { title: "已预取的看板", viewMode: "dashboard", components: {}, layout: {}, metrics: {},
          datasets: { sales: { fields: { region: { type: "string" } } } },
          filters: [{ id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: [] }] },
        snapshot: { datasets: {} },
      };
      window.__chartsInitialPreview = Promise.resolve({ document: dashboard, projectRoot: "test" });
      const requests = mock(async () => { throw Error("筛选请求应由浏览器处理"); });
      globalThis.fetch = requests as unknown as typeof fetch;
      Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
        observe() {} unobserve() {} disconnect() {}
      } });
      Object.defineProperty(globalThis, "Worker", { configurable: true, value: class {
        onmessage?: (event: MessageEvent) => void;
        postMessage({ id, type }: { id: number; type: string }) {
          const result = type === "query" ? { values: ["华东"], hasMore: false, totalValues: 1 } : {};
          queueMicrotask(() => this.onmessage?.(new MessageEvent("message", { data: { id, result } })));
        }
        terminate() {}
      } });
      const entry = "./main.tsx?preloaded-preview";
      await act(async () => { applicationRoot = (await import(entry)).applicationRoot; });
      fireEvent.click(await screen.findByRole("combobox", { name: "区域" }));
      await screen.findByRole("option", { name: "华东" });
      expect(requests).not.toHaveBeenCalled();
    } finally {
      window.__chartsInitialPreview = previousPreload;
      for (const [key, descriptor] of [["Worker", previousWorker], ["ResizeObserver", previousResize]] as const) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  });

  // @wu-test type=integration | scope=在线访问令牌恢复 | protects=跳转丢失令牌后无法恢复报告或用已知看板 ID 仍查询看板列表
  it("retries report loading with the pasted token after unauthorized", async () => {
    for (const key of webGlobals)
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
    window.__chartsBoot = { mode: "web", projectRoot: "test", dashboardId: "board", apiBase: "/api/v1/p/test/tools/", idleTimeout: null, readOnly: true };
    document.body.innerHTML = '<div id="root"></div>';
    const dashboard: Document = {
      id: "board", revision: 1,
      manifest: { title: "已恢复的报告", viewMode: "report", report: { markdown: "# 已恢复的报告" },
        components: {}, filters: [], layout: {}, metrics: {}, datasets: {} },
      snapshot: { datasets: {} },
    };
    const fetchMock = mock(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("Authorization");
      if (authorization !== "Bearer restored-token")
        return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED" } }), { status: 401 });
      return Response.json({ document: dashboard, projectRoot: "test" });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await act(async () => { applicationRoot = (await import("./main")).applicationRoot; });
    const input = await screen.findByLabelText("完整在线访问链接");
    fireEvent.change(input, { target: { value: `${window.location.origin}${window.location.pathname}#token=restored-token` } });
    fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
    await screen.findByRole("heading", { name: "已恢复的报告" });
    const requests = fetchMock.mock.calls.map(([url, init]) => ({
      url: String(url),
      restored: new Headers(init?.headers).get("Authorization") === "Bearer restored-token",
    }));
    expect(requests).toEqual([
      { url: "/api/v1/p/test/tools/dashboard_preview", restored: false },
      { url: "/api/v1/p/test/tools/dashboard_preview", restored: true },
    ]);
  });

  // @wu-test type=integration | scope=空项目工作区目录入口 | protects=新项目没有看板时无法查看跨工作区目录
  it("opens the workspace catalog when the current project has no dashboards", async () => {
    for (const key of webGlobals)
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
    window.__chartsBoot = { mode: "web", projectRoot: "empty", apiBase: "/api/tools/", idleTimeout: null };
    document.body.innerHTML = '<div id="root"></div>';
    const fetchMock = mock(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("dashboard_list")) return Response.json({ dashboards: [] });
      if (String(url).endsWith("workspace_catalog")) return Response.json({ dashboards: [], unavailable: [] });
      throw Error(`Unexpected request ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const entry = "./main.tsx?empty-workspace";
    await act(async () => { applicationRoot = (await import(entry)).applicationRoot; });
    fireEvent.click(await screen.findByRole("button", { name: "工作区目录" }));
    await screen.findByText("暂无已发布页面");
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("workspace_catalog"))).toBe(true);
  });

  // @wu-test type=boundary | scope=在线访问链接恢复 | protects=令牌丢失后无法恢复或错误页面的令牌被提交
  it("accepts a complete link for this page and rejects a different page", () => {
    const onAccess = mock(() => {});
    render(<WebAccess onAccess={onAccess} />);
    const input = screen.getByLabelText("完整在线访问链接");
    const wrong = new URL("/edit/another/page#token=test-token", window.location.href);
    fireEvent.change(input, { target: { value: wrong.href } });
    fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
    expect(onAccess).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();
    const link = new URL(window.location.href);
    link.hash = "token=test-token";
    fireEvent.change(input, { target: { value: link.href } });
    fireEvent.click(screen.getByRole("button", { name: "打开看板" }));
    expect(onAccess).toHaveBeenCalledWith("test-token");
    expect((input as HTMLInputElement).value).toBe("");
  });
});

describe("工作区发布和查看", () => {
  const keys = ["CustomEvent", "NodeFilter"] as const;
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  beforeAll(() => {
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  });
  afterAll(() => {
    keys.forEach((key, index) => {
      if (previous[index]) Object.defineProperty(globalThis, key, previous[index]!);
      else Reflect.deleteProperty(globalThis, key);
    });
  });
  afterEach(cleanup);

  const doc = {
    id: "board", revision: 3,
    manifest: { title: "当前草稿", components: {}, datasets: {} },
  } as Document;
  const checklist = {
    previewToken: "token",
    summary: {
      title: "当前草稿", componentCount: 3,
      datasets: [{ id: "sales", rowCount: 6, fieldCount: 8 }],
      files: ["publication/board/collect.sh"],
      collector: { entry: "collect.sh", interpreter: "sh" },
    },
  };
  const targets = {
    defaultWorkspace: "A",
    workspaces: [{ name: "A", url: "https://a.example.com" }, { name: "B", url: "https://b.example.com" }],
  };
  const catalog = {
    dashboards: [{ dashboardId: "old", title: "已发布看板", product: "经营分析", updatedAt: "2026-12-02T05:24:00Z",
      viewUrl: "https://b.example.com/view/old/abc/" }],
    unavailable: [],
    workspace: { canManage: true, directory: "/srv/b-published", file: "current.sqlite3" },
  };

  // @wu-test type=integration | scope=WorkspacePublish 二次确认、发布回执及目录 | protects=首次点击便发布、回执缺少链接和文件夹或发布后目录时间滞后
  it("checks the selected workspace and requires a second confirmation before publishing", async () => {
    let resolveCatalog!: (result: Config) => void;
    const previousCatalog = new Promise<Config>(resolve => { resolveCatalog = resolve; });
    let contentUpdatedAt = "2026-12-02T05:24:13Z";
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_preview") return checklist;
      if (name === "workspace_catalog") return args?.targetWorkspace === "A" ? previousCatalog : {
        ...catalog, dashboards: [{ ...catalog.dashboards[0], contentUpdatedAt }],
      };
      if (name === "workspace_publish") {
        contentUpdatedAt = "2026-12-02T05:24:27Z";
        return { viewUrl: "https://b.example.com/view/board/123/", directory: "/srv/b-published/actual" };
      }
      throw Error(`Unexpected tool ${name}`);
    });
    render(<Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>发布到工作区</DialogTitle>
        <WorkspacePublish document={doc} call={call} />
      </DialogContent>
    </Dialog>);
    const picker = screen.getByRole("combobox", { name: "目标工作区" });
    await waitFor(() => expect(picker.textContent).toContain("https://a.example.com"));
    expect((screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(picker, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: /^B/ }));
    await screen.findByText("/srv/b-published");
    await act(async () => { resolveCatalog({ ...catalog, workspace: { ...catalog.workspace, directory: "/srv/a-published" } }); });
    expect(screen.queryByText("/srv/a-published")).toBeNull();
    for (const value of ["current.sqlite3", "publication/board/collect.sh", "当前草稿", "sales", "6 行 · 8 个字段", "sh", "已发布看板"]) {
      expect(screen.getByText(value)).toBeTruthy();
    }
    expect(screen.getByRole("cell", { name: "https://b.example.com/view/old/abc/" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: /:\d{2}:13$/ })).toBeTruthy();
    expect(picker.textContent).toContain("https://b.example.com");
    expect(screen.queryByRole("button", { name: "查看页面" })).toBeNull();
    expect(screen.queryByRole("button", { name: "预览当前内容" })).toBeNull();
    expect(call).toHaveBeenCalledWith("workspace_preview", { dashboardId: "board", expectedRevision: 3, summaryOnly: true });
    expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
    const confirmation = within(await screen.findByRole("dialog", { name: "确认发布" }));
    expect(confirmation.getByText("/srv/b-published")).toBeTruthy();
    expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
    fireEvent.click(confirmation.getByRole("button", { name: "取消" }));
    expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认发布" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "确认发布" })).getByRole("button", { name: "确认发布" }));
    const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
    expect(receipt.getByRole("link", { name: "https://b.example.com/view/board/123/" })).toBeTruthy();
    expect(receipt.getByText("/srv/b-published/actual")).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_publish", {
      dashboardId: "board", expectedRevision: 3, previewToken: "token", targetWorkspace: "B",
    });
    fireEvent.click(receipt.getByRole("button", { name: "完成" }));
    expect(await screen.findByRole("cell", { name: /:\d{2}:27$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "发布回执" }));
    expect(await screen.findByRole("dialog", { name: "发布成功" })).toBeTruthy();
  });

  // @wu-test type=integration | scope=WorkspacePublish 批量确认 | protects=选择变化后沿用旧令牌、未确认就写入或回执缺少某张看板的链接
  it("previews the selected group once and shows each link after one confirmation", async () => {
    const sales = { dashboardId: "sales", expectedRevision: 5, title: "销售" };
    const costs = { dashboardId: "costs", expectedRevision: 2, title: "成本" };
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_preview") {
        if (!args?.dashboards) return { ...checklist, groupMembers: [sales, costs] };
        return {
          previewToken: args.dashboards.length === 2 ? "pair-token" : "group-token",
          dashboards: args.dashboards.map((item: Config) => ({
            dashboardId: item.dashboardId,
            summary: { ...checklist.summary, title: [sales, costs].find(peer => peer.dashboardId === item.dashboardId)?.title ?? checklist.summary.title },
          })),
        };
      }
      if (name === "workspace_publish") return {
        dashboards: ["sales", "board", "costs"].map(id => ({ sourceDashboardId: id, viewUrl: `https://b.example.com/view/${id}/signed/` })),
      };
      throw Error(`Unexpected tool ${name}`);
    });
    render(<WorkspacePublish document={doc} call={call} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "销售" }));
    const confirm = screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "预览所选看板" }));
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name: "成本" }));
    expect(confirm.disabled).toBe(true);
    const dashboards = [
      { dashboardId: "board", expectedRevision: 3 }, { dashboardId: "sales", expectedRevision: 5 }, { dashboardId: "costs", expectedRevision: 2 },
    ];
    fireEvent.click(screen.getByRole("button", { name: "预览所选看板" }));
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(call).toHaveBeenCalledWith("workspace_preview", { dashboards, summaryOnly: true });
    fireEvent.click(confirm);
    const dialog = within(await screen.findByRole("dialog", { name: "确认发布" }));
    expect(dialog.getByText("当前草稿、销售、成本")).toBeTruthy();
    expect(call.mock.calls.filter(([name]) => name === "workspace_publish")).toHaveLength(0);
    fireEvent.click(dialog.getByRole("button", { name: "确认发布" }));
    const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
    expect(receipt.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
      ["board", "sales", "costs"].map(id => `https://b.example.com/view/${id}/signed/`),
    );
    expect(call.mock.calls.filter(([name]) => name === "workspace_publish")).toEqual([
      ["workspace_publish", { dashboards, previewToken: "group-token", targetWorkspace: "A" }],
    ]);
  });

  // @wu-test type=integration | scope=WorkspacePublish 云端整组发布 | protects=云端发布漏掉同组页面或向作者显示逐页链接
  it("publishes the entire dashboard to one link for a cloud target", async () => {
    const viewUrl = "https://charts.example.com/dashboard/group/key/";
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_targets") return {
        defaultWorkspace: "cloud",
        workspaces: [{ name: "cloud", url: "https://charts.example.com", wholeDashboard: true }],
      };
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_preview") return args?.wholeDashboard ? {
        previewToken: "whole-dashboard-token",
        dashboards: [
          { dashboardId: "board", summary: checklist.summary },
          { dashboardId: "sales", summary: { ...checklist.summary, title: "销售" } },
        ],
      } : checklist;
      if (name === "workspace_publish") return { viewUrl, dashboards: [{ viewUrl: "https://charts.example.com/view/sales/key/" }] };
      throw Error(`Unexpected tool ${name}`);
    });
    render(<WorkspacePublish document={doc} call={call} />);
    await screen.findByText("销售");
    expect(screen.queryByRole("checkbox")).toBeNull();
    const confirm = screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    const dialog = within(await screen.findByRole("dialog", { name: "确认发布" }));
    expect(dialog.getByText("当前草稿、销售")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "确认发布" }));
    const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
    expect(receipt.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual([viewUrl]);
    expect(receipt.getByRole("button", { name: "复制链接" })).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_publish", {
      dashboardId: "board", expectedRevision: 3, targetWorkspace: "cloud",
      wholeDashboard: true, previewToken: "whole-dashboard-token",
    });
  });

  // @wu-test type=integration | scope=WorkspacePublish 发布回执 | protects=发布成功但链接缺失时显示无效链接或允许重复确认
  it("reports a missing link after a completed publication", async () => {
    const call = mock(async (name: string) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_preview") return checklist;
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_publish") return {};
      throw Error(`Unexpected tool ${name}`);
    });
    render(<WorkspacePublish document={doc} call={call} />);
    await screen.findByText("/srv/b-published");
    const confirm = screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    fireEvent.click(confirm);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "确认发布" })).getByRole("button", { name: "确认发布" }));
    const receipt = within(await screen.findByRole("dialog", { name: "发布成功" }));
    expect(receipt.getByRole("alert").textContent).toContain("发布成功，但服务未返回有效的预览链接。");
    expect(receipt.queryByRole("link")).toBeNull();
    expect(receipt.queryByRole("button", { name: "确认发布" })).toBeNull();
  });

  // @wu-test type=integration | scope=WorkspacePublish 工作区发布 | protects=切换草稿后旧清单返回并允许发布过期内容
  it("discards a pending checklist when the draft changes", async () => {
    let resolveOld!: (result: Config) => void;
    const pending = new Promise<Config>(resolve => { resolveOld = resolve; });
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_preview") return args?.expectedRevision === 3 ? pending : checklist;
      throw Error(`Unexpected tool ${name}`);
    });
    const view = render(<WorkspacePublish key={3} document={doc} call={call} />);
    await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_preview", { dashboardId: "board", expectedRevision: 3, summaryOnly: true }));
    view.rerender(<WorkspacePublish key={4} document={{ ...doc, revision: 4 }} call={call} />);
    await screen.findByText("当前草稿");
    await act(async () => {
      resolveOld({ ...checklist, previewToken: "old", summary: { ...checklist.summary, title: "旧草稿" } });
    });
    expect(screen.queryByText("旧草稿")).toBeNull();
    expect(screen.getByText("当前草稿")).toBeTruthy();
    expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
  });

  // @wu-test type=integration | scope=WorkspaceCatalog 预览 | protects=目录提供采集写入入口或遗漏跨产品分组
  it("embeds published pages with no management controls", async () => {
    const call = mock(async (name: string, _args?: Config) => {
      if (name === "workspace_catalog") return {
        dashboards: [
          { dashboardId: "read", title: "只读页面", product: "dashboard", targetWorkspace: "A", viewUrl: "https://example.com/read", updatedAt: "today", canManage: false, preview: ["收入"] },
          { dashboardId: "manage", title: "管理页面", product: "dashboard", targetWorkspace: "B", viewUrl: "https://example.com/manage", updatedAt: "today", canManage: true, preview: [] },
        ], unavailable: ["C"],
      };
      throw Error(`Unexpected tool ${name}`);
    });
    render(<WorkspaceCatalog call={call} />);
    await screen.findByText("只读页面");
    expect(screen.getByText("无法读取工作区 C")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "管理" })).toBeNull();
    expect(screen.getByRole("heading", { name: "A" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "B" })).toBeTruthy();
    expect(screen.getAllByRole("heading", { name: "dashboard" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "查看页面" })[0]);
    const frame = screen.getByTitle("只读页面只读页面");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
    expect(screen.queryByRole("button", { name: "更新数据" })).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTitle("只读页面只读页面")).toBeNull());

  });

  // @wu-test type=boundary | scope=WorkspaceCatalog 同源链接 | protects=同源页面在带同源权限的沙箱中获得编辑器访问能力
  it("opens a same-origin page through its link without embedding it", async () => {
    const call = mock(async () => ({
      dashboards: [{ dashboardId: "one", title: "本地页面", product: "dashboard", targetWorkspace: "A",
        viewUrl: new URL("/view", window.location.href).href, updatedAt: "today", canManage: false, preview: [] }],
      unavailable: [],
    }));
    render(<WorkspaceCatalog call={call} />);
    fireEvent.click(await screen.findByRole("button", { name: "查看页面" }));
    expect(screen.getByRole("link", { name: new URL("/view", window.location.href).href })).toBeTruthy();
    expect(screen.queryByTitle("本地页面只读页面")).toBeNull();
  });

  // @wu-test type=integration | scope=项目编辑页数据更新 | protects=打开菜单触发采集、误更新其他看板或旧发布服务的间隔无法保存和关闭
  it("opens the editor collection menu and updates the resolved publication", async () => {
    let seconds = 3600;
    const target = { targetWorkspace: "east", dashboardId: "board-published" };
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_collection_status") return { ...target, state: "published", collector: { entry: "scripts/sales.sh" }, intervalSeconds: seconds, logs: [] };
      if (name === "workspace_schedule") seconds = args!.intervalSeconds;
      return {};
    });
    render(<DataUpdate call={call} dashboardId="sales" />);
    expect(call).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    await screen.findByText("scripts/sales.sh");
    expect(screen.getByRole("heading", { name: "运行日志" })).toBeTruthy();
    expect(screen.getByText("暂无采集日志").closest("details")).toBeNull();
    expect(call).toHaveBeenCalledWith("workspace_collection_status", { dashboardId: "sales" });
    expect(call.mock.calls.some(([name]) => name === "workspace_collect")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "立即采集" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_collect", target));
    const interval = screen.getByRole("combobox", { name: "采集间隔" }) as HTMLButtonElement;
    await waitFor(() => expect(interval.disabled).toBe(false));
    fireEvent.keyDown(interval, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "每 15 分钟" }));
    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
    await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, intervalSeconds: 900 }));
    await waitFor(() => expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"));
    expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, intervalSeconds: 0 });
    fireEvent.click(screen.getByRole("button", { name: "关闭采集配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "采集配置" })).toBeNull());
  });

  // @wu-test type=integration | scope=采集配置 Cron 规则 | protects=保存时丢失表达式或时区、用设备时区显示下次采集或日志无法区分失败原因
  it("saves the Cron rule and displays the next run in its configured time zone", async () => {
    const savedCron = { mode: "cron", enabled: true, expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" };
    const target = { targetWorkspace: "east", dashboardId: "board-published" };
    let schedule: Config = { mode: "interval", enabled: true, intervalSeconds: 3600 };
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_collection_status") return {
        ...target, state: "published", collector: { entry: "collect.sh" }, schedule,
        nextRunAt: schedule.mode === "cron" ? "2026-12-03T01:00:00+00:00" : undefined,
        logs: [{ startedAt: "2026-12-01T01:00:00Z", trigger: "scheduled", status: "failed", durationMs: 30000, error: "COLLECTOR_TIMEOUT" }],
      };
      if (name === "workspace_schedule") { schedule = args!.schedule; return { schedule }; }
      throw Error(`Unexpected tool ${name}`);
    });
    render(<DataUpdate call={call} dashboardId="sales" />);
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    const mode = await screen.findByRole("combobox", { name: "调度方式" });
    fireEvent.keyDown(mode, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Cron 表达式" }));
    fireEvent.change(screen.getByLabelText("表达式"), { target: { value: savedCron.expression } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "时区" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: savedCron.timeZone }));
    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
    expect(await screen.findByText("2026-12-03 09:00")).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, schedule: savedCron });
    expect(screen.getByRole("cell", { name: "失败 · 执行超时" })).toBeTruthy();
  });
});
