import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, mock, setSystemTime } from "bun:test";
import { TooltipProvider } from "./components/ui/tooltip";
import { DataUpdate } from "./publication-refresh";
import { WorkspaceCatalog, WorkspacePublish } from "./workspace-center";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { WebAccess } from "./web-access";
import { PreviewPage } from "./preview-page";
import { PublishedPage } from "./published-preview";
import { createVersionReader } from "./cos-client";
import { resolveFilterDefaults } from "./filter-defaults";
import { useDashboardRuntime } from "./runtime";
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
    id: "sales", revision: 1, tableSettingsEndpoint: "table-settings/generation",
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
      componentId: "orders", settings: { columns: ["order", "region", "internal"], visible: ["order"] },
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

describe("fixed published reader", () => {
  const replacements = [
    [globalThis, "IntersectionObserver", VisibleObserver],
    [globalThis, "ResizeObserver", ResizeObserverStub],
    [window, "matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })],
  ] as const;
  const previous = replacements.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  beforeAll(() => replacements.forEach(([target, key, value]) => {
    Object.defineProperty(target, key, { configurable: true, value });
  }));
  afterAll(() => replacements.forEach(([target, key], index) => {
    if (previous[index]) Object.defineProperty(target, key, previous[index]!);
    else Reflect.deleteProperty(target, key);
  }));
  afterEach(cleanup);

  // @wu-test type=integration | scope=useDashboardRuntime 发布版本读取 | protects=紧凑图表记录未展开导致图表收不到类别和数值
  it("expands packed records before merging a reader patch", async () => {
    const doc: Document = { ...dateDashboard, manifest: { ...dateDashboard.manifest, filters: [],
      components: { trend: { kind: "chart", title: "趋势", datasetId: "sales" } },
    } };
    const call = mock(async () => ({
      id: doc.id, revision: doc.revision,
      computed: { components: { trend: { data: { packedRecords: {
        keys: ["revenue"], rows: [["华东", "销售", 42]],
      } } } } },
    }));
    const { result } = renderHook(() => useDashboardRuntime(doc, call));
    act(() => result.current.activate("trend"));
    await waitFor(() => expect(result.current.document.computed?.components.trend.data.records).toEqual([
      { category: "华东", series: "销售", values: { revenue: 42 } },
    ]));
  });

  // @wu-test type=integration | scope=PreviewPage 旧表格的查询和 CSV | protects=只引用组件数据的旧表格无法交互或导出包含未定义及隐藏列
  it("exports the actual visible legacy table columns with its search and row sorting", async () => {
    const componentId = "orders";
    const doc: Document = {
      ...dateDashboard,
      manifest: { ...dateDashboard.manifest, filters: [], components: {
        orders: { kind: "legacy", family: "table", title: "订单" },
      } },
      snapshot: { componentDataRefs: { orders: { version: "current" } } },
      readerTableSettings: { orders: { columns: ["removed", "region"], visible: ["day", "region", "removed"] } },
    };
    const dataCall = mock(async (name: string, args?: Config) => {
      if (name !== "page_view") throw Error(`Unexpected read ${name}`);
      return {
        id: doc.id, revision: doc.revision,
        computed: {
          tables: { orders: { ...args?.tableStates.orders, totalRows: 1 } },
          components: { orders: {
            columns: [{ key: "day", title: "日期" }, { key: "region", title: "地区" }, { key: "internal", title: "备注" }],
            rows: [{ day: "2026-12-07", region: "华东", internal: "隐藏" }],
          } },
        },
      };
    });
    const exportData = mock(async (_args: Config) => new Blob(["地区,日期\r\n华东,2026-12-07"], { type: "text/csv" }));
    const download = mock(async ({ blob }: Parameters<Download>[0]) => { expect(await blob.text()).toContain("华东,2026-12-07"); });
    render(<TooltipProvider><PreviewPage document={doc} dataCall={dataCall} published exportData={exportData} download={download} /></TooltipProvider>);
    await screen.findByRole("cell", { name: "华东" });
    expect(screen.getAllByRole("columnheader").map(header => header.textContent)).toEqual(["地区", "日期"]);
    expect(dataCall).toHaveBeenCalledWith("page_view", expect.objectContaining({ componentIds: [componentId] }));
    fireEvent.click(screen.getByRole("button", { name: "日期" }));
    fireEvent.click(screen.getByRole("button", { name: "日期" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索本表" }), { target: { value: "华东" } });
    fireEvent.click(screen.getByRole("button", { name: "导出 CSV" }));
    expect(exportData).toHaveBeenCalledWith(expect.objectContaining({
      componentId, columns: ["region", "day"], search: "华东", sort: [{ field: "day", direction: "desc" }],
    }));
    await waitFor(() => expect(download).toHaveBeenCalledWith(expect.objectContaining({ name: "orders.csv", mimeType: "text/csv" })));
  });

  // @wu-test type=integration | scope=PublishedPage 版本恢复和页面切换 | protects=旧版本请求只能重复失败、新版本沿用旧默认筛选或切页后保留上页表格状态
  it("reloads a stale generation through the fixed link and resets table state on page changes", async () => {
    const oldUrl = window.location.href;
    const oldTitle = document.title;
    const oldFetch = globalThis.fetch;
    const makePage = (id: string, title: string, generation: string, dayOffset: number) => ({
      ...dateDashboard, id, dashboardId: "board", generation,
      pages: [{ id: "sales", title: "销售" }, { id: "detail", title: "明细" }],
      dataQueryEndpoint: `pages/${id}/read/${generation}`,
      manifest: { ...dateDashboard.manifest, title, filters: dateDashboard.manifest.filters.map(filter => ({
        ...filter, hiddenOptions: [], defaultExpression: `addDays(today(), ${dayOffset})`,
      })) },
    });
    const initial = makePage("sales", "旧版销售", "old", -1);
    const updated = makePage("sales", "新版销售", "new", -2);
    const detail = makePage("detail", "明细", "new", -3);
    const reads: { path: string; args: Config }[] = [];
    let finishDefaults!: (response: Response) => void;
    const newDefaults = new Promise<Response>(resolve => { finishDefaults = resolve; });
    const request = mock(async (target: URL, init?: RequestInit) => {
      const path = target.pathname;
      if (path.endsWith("/sales/page.json")) return Response.json(updated);
      if (path.endsWith("/detail/page.json")) return Response.json(detail);
      const args = JSON.parse(String(init?.body));
      reads.push({ path, args });
      if (path.endsWith("/sales/read/new/page_filter_options")) return newDefaults;
      if (path.endsWith("/page_filter_options")) return Response.json({ values: [args.search], hasMore: false });
      if (path.endsWith("/old/page_view") && args.tableStates.orders.keyword)
        return Response.json({ error: { code: "PUBLICATION_CHANGED" } }, { status: 409 });
      if (path.endsWith("/page_view")) {
        const page = path.includes("/detail/") ? detail : path.includes("/old/") ? initial : updated;
        return Response.json({
          id: page.id, revision: page.revision,
          computed: {
            tables: { orders: { ...args.tableStates.orders, totalRows: 1 } },
            components: { orders: {
              columns: [{ key: "day", title: "日期" }], rows: [{ day: args.filters[0].values[0] }],
            } },
          },
        });
      }
      throw Error(`Unexpected request ${path}`);
    });
    try {
      window.history.replaceState(null, "", "/dashboard/board/key/");
      setSystemTime(new Date("2026-12-10T00:00:00Z"));
      globalThis.fetch = request as unknown as typeof fetch;
      render(<TooltipProvider><PublishedPage initial={initial} /></TooltipProvider>);
      const oldCell = await screen.findByRole("cell", { name: "2026-12-09" });
      const oldSort = screen.getByRole("button", { name: "日期" });
      fireEvent.change(screen.getByRole("searchbox", { name: "搜索本表" }), { target: { value: "触发旧版本请求" } });
      fireEvent.click(await screen.findByRole("button", { name: "加载最新版本" }));
      await screen.findByText("正在应用默认筛选…");
      expect(oldCell.isConnected).toBe(true);
      expect(oldCell.textContent).toBe("2026-12-09");
      fireEvent.click(oldSort);
      await act(async () => { finishDefaults(Response.json({ values: ["2026-12-08"], hasMore: false })); });
      await screen.findByRole("cell", { name: "2026-12-08" });
      expect(reads.find(read => read.path.endsWith("/sales/read/new/page_filter_options"))?.args.search).toBe("2026-12-08");
      expect(reads.filter(read => read.path.endsWith("/old/page_view"))).toHaveLength(2);
      fireEvent.change(screen.getByRole("searchbox", { name: "搜索本表" }), { target: { value: "当前页搜索" } });
      fireEvent.keyDown(screen.getByRole("combobox", { name: "切换页面" }), { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: "明细" }));
      await screen.findByRole("cell", { name: "2026-12-07" });
      expect((screen.getByRole("searchbox", { name: "搜索本表" }) as HTMLInputElement).value).toBe("");
      expect(window.location.search).toBe("?page=detail");
    } finally {
      cleanup();
      setSystemTime();
      window.history.replaceState(null, "", oldUrl);
      document.title = oldTitle;
      globalThis.fetch = oldFetch;
    }
  });

  // @wu-test type=integration | scope=ReportView 和 ComponentView 的发布资源 URL | protects=页内图片和附件走错页面或外链和页内锚点被改写
  it("resolves explicit page asset references in report and text Markdown", async () => {
    const doc: Document = {
      ...dateDashboard,
      pageAssetsEndpoint: "/dashboard/board/key/pages/sales/assets",
      manifest: { ...dateDashboard.manifest, viewMode: "report", filters: [],
        components: { note: { kind: "text", title: "说明", text: "![说明图片](assets/text.png) [外部](https://example.com/assets/file.csv)" } },
        report: { markdown: "![报告图片](assets/report.png) [下载](./assets/data.csv?download=1) [本页](#section)\n\n```chart\n{\"componentId\":\"note\"}\n```" },
      },
    };
    const read = mock(async () => { throw Error("Text and assets need no data query"); });
    render(<TooltipProvider><PreviewPage document={doc} dataCall={read} published /></TooltipProvider>);
    const prefix = "/dashboard/board/key/pages/sales/assets/";
    expect(screen.getByRole("img", { name: "报告图片" }).getAttribute("src")).toBe(prefix + "report.png");
    expect(screen.getByRole("img", { name: "说明图片" }).getAttribute("src")).toBe(prefix + "text.png");
    expect(screen.getByRole("link", { name: "下载" }).getAttribute("href")).toBe(prefix + "data.csv?download=1");
    expect(screen.getByRole("link", { name: "外部" }).getAttribute("href")).toBe("https://example.com/assets/file.csv");
    expect(screen.getByRole("link", { name: "本页" }).getAttribute("href")).toBe("#section");
    expect(read).not.toHaveBeenCalled();
  });
});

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
    expect(control.textContent).toBe("业务日期");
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

// @wu-test type=integration | scope=PreviewPage 发布读者筛选 | protects=跨时区重开时沿用旧默认值、隐藏项仍可选择或重置把动态日期当作固定默认值
it("applies yesterday in dashboard time, orders visible choices and allows a reader override", async () => {
  const observer = Object.getOwnPropertyDescriptor(globalThis, "IntersectionObserver");
  const resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  const matchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  Object.defineProperty(globalThis, "IntersectionObserver", { configurable: true, value: VisibleObserver });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: ResizeObserverStub });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const open = (document = dateDashboard) => render(<TooltipProvider><PreviewPage document={document} dataCall={createVersionReader(document, "").call} published /></TooltipProvider>);
  const withoutFixedDefault: Document = { ...dateDashboard, manifest: { ...dateDashboard.manifest,
    filters: dateDashboard.manifest.filters.map(filter => ({ ...filter, values: [] })),
  } };
  try {
    setSystemTime(new Date("2026-12-07T16:30:00Z"));
    const first = open();
    expect(await screen.findByRole("cell", { name: "2026-12-07" })).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: /业务日期/ }));
    await screen.findByRole("option", { name: "2026-12-08" });
    expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["2026-12-08", "2026-12-07", "2026-12-06"]);
    fireEvent.click(screen.getByRole("option", { name: "2026-12-08" }));
    expect(await screen.findByRole("cell", { name: "2026-12-08" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: "2026-12-07" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "恢复默认筛选" }));
    expect(await screen.findByRole("cell", { name: "2026-12-06" })).toBeTruthy();
    first.unmount();

    setSystemTime(new Date("2026-12-08T16:30:00Z"));
    const second = open(withoutFixedDefault);
    expect(await screen.findByRole("cell", { name: "2026-12-08" })).toBeTruthy();
    expect(screen.queryByRole("cell", { name: "2026-12-06" })).toBeNull();
    expect(screen.queryByRole("button", { name: "恢复默认筛选" })).toBeNull();
    second.unmount();

    setSystemTime(new Date("2026-12-09T16:30:00Z"));
    open(withoutFixedDefault);
    expect((await screen.findByRole("combobox", { name: /业务日期/ })).textContent).toBe("业务日期");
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
    id: "overview", dashboardId: "sales", revision: 1,
    manifest: { title: "原版本", components: {}, metrics: {}, datasets: {}, layout: {}, filters: [] },
    snapshot: { datasets: {}, updatedAt: "2026-12-01T00:00:00Z" },
  };
  let collected = false;
  const call = mock(async (name: string, _args?: Config) => {
    if (name === "workspace_collection_status") return {
      state: "published", canCollect: true, dashboardId: "sales", targetWorkspace: "east",
      dataUpdatedAt: "2026-12-01T00:00:00Z", collector: { entry: "collect.sh" },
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
    expect(call).toHaveBeenCalledWith("workspace_collection_status", { dashboardId: "sales" });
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
      { url: "/api/v1/p/test/tools/page_preview", restored: false },
      { url: "/api/v1/p/test/tools/page_preview", restored: true },
    ]);
  });

  // @wu-test type=integration | scope=空项目工作区目录入口 | protects=新项目没有看板时无法查看跨工作区目录
  it("opens the workspace catalog when the current project has no dashboards", async () => {
    for (const key of webGlobals)
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: window[key] });
    window.__chartsBoot = { mode: "web", projectRoot: "empty", apiBase: "/api/tools/", idleTimeout: null };
    document.body.innerHTML = '<div id="root"></div>';
    const fetchMock = mock(async (url: RequestInfo | URL) => {
      if (String(url).endsWith("page_list")) return Response.json({ pages: [] });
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
    id: "overview", revision: 3,
    manifest: { title: "总览页", components: {}, datasets: {} },
  } as Document;
  const checklist = {
    targetWorkspace: "A",
    previewToken: "token",
    dashboard: {
      dashboardId: "sales-overview",
      title: "销售总览",
      defaultPage: "overview",
      pageOrder: ["overview", "detail"],
      product: "经营分析",
      pages: [
        { pageId: "overview", title: "总览页", revision: 3, files: ["sql/monthly-sales.sql"], publicAnnotations: 1, datasets: ["sales"] },
        { pageId: "detail", title: "明细页", revision: 2, files: [], publicAnnotations: 0, datasets: ["sales"] },
      ],
      collector: { entry: "collector/collect.py", interpreter: "python3", intervalSeconds: 3600 },
      collectorFiles: ["collector/collect.py"],
    },
  };
  const targets = {
    defaultWorkspace: "A",
    workspaces: [{ name: "A", url: "https://a.example.com" }, { name: "B", url: "https://b.example.com" }],
  };
  const catalog = {
    dashboards: [{ dashboardId: "old", title: "已发布看板", product: "经营分析", updatedAt: "2026-12-02T05:24:00Z",
      viewUrl: "https://b.example.com/dashboard/old/abc/" }],
    unavailable: [],
  };

  // @wu-test type=integration | scope=WorkspacePublish 整张Dashboard发布 | protects=未二次确认直接发布或发布参数未携带previewToken与targetWorkspace
  it("checks the selected workspace and publishes the entire Dashboard after confirmation", async () => {
    const call = mock(async (name: string) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_preview") return checklist;
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_publish") {
        return { viewUrl: "https://a.example.com/dashboard/sales-overview/fixedkey/", directory: "/srv/a-published" };
      }
      throw Error(`Unexpected tool ${name}`);
    });
    render(<Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>发布到工作区</DialogTitle>
        <WorkspacePublish document={doc} call={call} />
      </DialogContent>
    </Dialog>);
    await screen.findByText("销售总览");
    expect(screen.getByText("总览页")).toBeTruthy();
    expect(screen.getByText("明细页")).toBeTruthy();
    expect(screen.getByText("sql/monthly-sales.sql")).toBeTruthy();
    expect(screen.getByText("collector/collect.py")).toBeTruthy();
    expect(call.mock.calls.some(([name]) => name === "workspace_publish")).toBe(false);
    const publishButtons = screen.getAllByRole("button", { name: "发布到工作区" });
    fireEvent.click(publishButtons[0]);
    const confirmDialog = within(await screen.findByRole("dialog", { name: "确认发布整张 Dashboard" }));
    fireEvent.click(confirmDialog.getByRole("button", { name: "确认发布" }));
    await screen.findByText("https://a.example.com/dashboard/sales-overview/fixedkey/");
    expect(call).toHaveBeenCalledWith("workspace_publish", {
      previewToken: "token", targetWorkspace: "A",
    });
  });

  // @wu-test type=boundary | scope=WorkspacePublish 链接安全校验 | protects=服务端返回非法协议链接时渲染为可点击外链
  it("reports a missing receipt link when workspace_publish omits a valid URL", async () => {
    const call = mock(async (name: string) => {
      if (name === "workspace_targets") return targets;
      if (name === "workspace_preview") return checklist;
      if (name === "workspace_catalog") return catalog;
      if (name === "workspace_publish") return { viewUrl: "javascript:alert(1)" };
      throw Error(`Unexpected tool ${name}`);
    });
    render(<WorkspacePublish document={doc} call={call} />);
    await screen.findByText("销售总览");
    const trigger = screen.getByRole("button", { name: "发布到工作区" }) as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(false));
    fireEvent.click(trigger);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "确认发布整张 Dashboard" })).getByRole("button", { name: "确认发布" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("发布成功，但服务未返回有效的预览链接。");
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

  // @wu-test type=integration | scope=项目编辑页数据更新 | protects=打开菜单触发采集、误更新其他看板、关闭规则时丢失已保存的间隔
  it("opens the editor collection menu and updates the resolved publication", async () => {
    let schedule = { mode: "interval", enabled: true, intervalSeconds: 3600 };
    const target = { targetWorkspace: "east", dashboardId: "board-published" };
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_collection_status") return { ...target, state: "published", canCollect: true,
        collector: { entry: "scripts/sales.sh" }, schedule, dataUpdatedAt: null, nextRunAt: null, logs: [] };
      if (name === "workspace_schedule") schedule = { mode: "interval", enabled: args!.enabled, intervalSeconds: args!.intervalSeconds };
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
    await waitFor(() => expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, enabled: true, intervalSeconds: 900 }));
    await waitFor(() => expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"));
    expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, enabled: false, intervalSeconds: 900 });
    fireEvent.click(screen.getByRole("button", { name: "关闭采集配置" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "采集配置" })).toBeNull());
  });

  // @wu-test type=integration | scope=采集配置 Cron 规则 | protects=保存时丢失表达式或时区、用设备时区显示下次采集或日志无法区分失败原因
  it("saves the Cron rule and displays the next run in its configured time zone", async () => {
    const cron = { expression: "0 9 * * 1-5", timeZone: "Asia/Shanghai" };
    const target = { targetWorkspace: "east", dashboardId: "board-published" };
    let schedule: Config = { mode: "interval", enabled: true, intervalSeconds: 3600 };
    const call = mock(async (name: string, args?: Config) => {
      if (name === "workspace_collection_status") return {
        ...target, state: "published", canCollect: true, collector: { entry: "collect.sh" }, schedule, dataUpdatedAt: null,
        nextRunAt: schedule.mode === "cron" ? "2026-12-03T01:00:00+00:00" : null,
        logs: [{ startedAt: "2026-12-01T01:00:00Z", trigger: "scheduled", status: "failed", durationMs: 30000, errorCode: "COLLECTOR_TIMEOUT" }],
      };
      if (name === "workspace_schedule") { schedule = { mode: "cron", enabled: args!.enabled, ...args!.cron }; return { schedule }; }
      throw Error(`Unexpected tool ${name}`);
    });
    render(<DataUpdate call={call} dashboardId="sales" />);
    fireEvent.click(screen.getByRole("button", { name: "采集配置" }));
    const mode = await screen.findByRole("combobox", { name: "调度方式" });
    fireEvent.keyDown(mode, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Cron 表达式" }));
    fireEvent.change(screen.getByLabelText("表达式"), { target: { value: cron.expression } });
    fireEvent.keyDown(screen.getByRole("combobox", { name: "时区" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: cron.timeZone }));
    fireEvent.click(screen.getByRole("button", { name: "保存规则" }));
    expect(await screen.findByText("2026-12-03 09:00")).toBeTruthy();
    expect(call).toHaveBeenCalledWith("workspace_schedule", { ...target, enabled: true, cron });
    expect(screen.getByRole("cell", { name: "失败 · 执行超时" })).toBeTruthy();
  });
});
