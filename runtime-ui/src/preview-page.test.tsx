import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, mock, setSystemTime } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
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

// @wu-test type=integration | scope=PreviewPage 发布读者筛选 | protects=跨时区重开时沿用旧默认值、隐藏项仍可选择或读者无法手动覆盖默认值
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
    first.unmount();

    setSystemTime(new Date("2026-12-08T16:30:00Z"));
    const second = open();
    expect(await screen.findByRole("cell", { name: "2026-12-08" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: "2026-12-06" })).toBeNull();
    second.unmount();

    setSystemTime(new Date("2026-12-09T16:30:00Z"));
    open();
    expect((await screen.findByRole("combobox", { name: /业务日期/ })).textContent).toContain("全部");
    expect(await screen.findByRole("cell", { name: "2026-12-09" })).toBeTruthy();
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
