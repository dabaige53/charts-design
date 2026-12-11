import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, mock, test } from "bun:test";
import { DashboardApp } from "./dashboard";
import { ComponentView } from "./component-view";
import { DashboardGrid } from "./grid";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportView } from "./report";
import { SemanticDetails } from "./semantic-details";
import { TooltipProvider } from "./components/ui/tooltip";
import { FilterParameters } from "./filter-parameters";
import { FilterBar } from "./dashboard-filters";
import type { Config, Document, Filter, ToolCall } from "./types";

afterEach(cleanup);

// @wu-test type=behavior | scope=FilterBar | protects=筛选栏失去吸顶或无固定默认值时仍能重置并激活未配置的筛选项
it("pins page filters and keeps reset, save and history in the first action row", () => {
  const filters: Filter[] = [
    { id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: ["detail"] },
    { id: "period", label: "期间", field: "period", op: "in", values: ["本月"], componentIds: ["detail"] },
  ];
  const document: Document = {
    id: "sales", revision: 1,
    manifest: { title: "销量", components: {}, datasets: {}, filters, layout: {}, metrics: {} },
    snapshot: { datasets: {} },
  };
  const props = { document, filters, call: mock(async () => ({})), onChange: mock(), onApply: mock() };
  const { rerender } = render(<FilterBar {...props} />);
  const bar = screen.getByRole("region", { name: "看板筛选" });
  const actions = within(bar).getByRole("group", { name: "筛选操作" });
  expect(bar.classList.contains("sticky")).toBe(true);
  expect(bar.classList.contains("top-0")).toBe(true);
  expect(actions.classList.contains("row-start-1")).toBe(true);
  expect(actions.classList.contains("flex-nowrap")).toBe(true);
  for (const name of ["恢复默认筛选", "保存", "历史"]) {
    expect(within(actions).getByRole("button", { name })).toBeTruthy();
  }
  const reset = within(actions).getByRole("button", { name: "恢复默认筛选" });
  expect(reset.textContent).toBe("恢复默认");
  fireEvent.click(reset);
  expect(props.onApply).toHaveBeenCalledWith(new Map([["region", []], ["period", ["本月"]]]));
  expect(props.call).not.toHaveBeenCalled();

  rerender(<FilterBar {...props} filters={filters.slice(0, 1)} tableId="detail" />);
  expect(bar.classList.contains("sticky")).toBe(false);
  expect(within(actions).queryByRole("button", { name: "恢复默认筛选" })).toBeNull();
});

// @wu-test type=boundary | scope=DashboardApp 发布权限和入口 | protects=仅编辑者看到发布入口、合并面板无法打开或缺少清单时允许确认
it("opens the combined publication dialog only when permitted", async () => {
  const initial: Document = {
    id: "paper", revision: 1, publicationAvailable: false,
    manifest: {
      title: "报告", viewMode: "report", report: { markdown: "# 报告" },
      components: {}, datasets: {}, filters: [], layout: {}, metrics: {},
    },
    snapshot: { datasets: {} },
  };
  const call = mock(async name => {
    if (name === "workspace_targets") return { workspaces: [] };
    return {};
  });
  const page = (document: Document) => <TooltipProvider><DashboardApp key={String(document.publicationAvailable)}
    initial={document} call={call} browserAnnotationUrl="https://example.com/preview" /></TooltipProvider>;
  const view = render(page(initial));
  expect(screen.getByRole("button", { name: "预览" })).toBeTruthy();
  for (const name of ["发布与工作区目录", "采集配置"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  for (const available of [undefined, true]) {
    view.rerender(page({ ...initial, publicationAvailable: available }));
    for (const name of ["发布与工作区目录", "采集配置"])
      expect(screen.getByRole("button", { name })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "发布与工作区目录" }));
  expect(await screen.findByRole("dialog", { name: "发布到工作区" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "工作区目录" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "同步清单" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "确认发布" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "发布到工作区" })).toBeNull());
});

// @wu-test type=behavior | scope=看板组件筛选空态 | protects=清空必选筛选或条件无匹配时继续显示旧值
it("renders a hyphen in the affected card for missing and unmatched filters", () => {
  const doc: Document = {
    id: "screen", revision: 1,
    manifest: {
      title: "收入", layout: {}, datasets: {}, metrics: {},
      components: { income: { kind: "kpi", title: "收入" } },
      filters: [{id: "region", label: "区域", field: "region", op: "in", required: true, values: [], componentIds: ["income"]}],
    },
    snapshot: { datasets: {} },
    computed: { tables: {}, components: { income: { value: "上一笔金额" } } },
  };
  const component = (document: Document, error?: string) => <TooltipProvider><ComponentView document={document} id="income" error={error} /></TooltipProvider>;
  const { rerender } = render(component(doc));
  expect(screen.getByText("-", { exact: true })).toBeTruthy();
  expect(screen.queryByText("上一笔金额")).toBeNull();
  doc.manifest.filters[0].values = ["无匹配区域"];
  doc.computed!.filterUnavailable = { income: true };
  rerender(component(doc));
  expect(screen.getByRole("status").textContent).toContain("筛选无结果");
  expect(screen.queryByText("上一笔金额")).toBeNull();
  rerender(component(doc, "暂时无法连接"));
  expect(screen.getByText("-", { exact: true })).toBeTruthy();
  expect(screen.getByText("暂时无法连接")).toBeTruthy();
});

// @wu-test type=behavior | scope=看板网格 | protects=表格行数变化改写保存高度并移动下方图表
it("keeps saved card heights when table content changes", async () => {
  const doc: Document = {
    id: "grid", revision: 1,
    manifest: {
      title: "收入", filters: [], datasets: {}, metrics: {},
      components: { rows: { kind: "table", title: "明细" }, chart: { kind: "legacy", family: "chart", title: "趋势" } },
      layout: { desktop: [{ id: "rows", x: 0, y: 0, w: 12, h: 7 }, { id: "chart", x: 0, y: 7, w: 12, h: 8 }] },
    },
    snapshot: { datasets: {} },
  };
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  try {
    const grid = (rowCount: number) => <DashboardGrid document={doc} editing={false} onLayoutChange={() => {}}>{(id) => id === "rows"
      ? <div data-slot="card" style={{ padding: 0, rowGap: 0 }}><header data-slot="card-header" /><table><tbody>{Array.from({ length: rowCount }, (_, index) => <tr key={index}><td>{index}</td></tr>)}</tbody></table><footer /></div>
      : <div>趋势</div>}
    </DashboardGrid>;
    const { container, rerender } = render(grid(1));
    rerender(grid(10));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(container.querySelector('[data-widget="rows"]')?.getAttribute("gs-h")).toBe("7");
    expect(container.querySelector('[data-widget="chart"]')?.getAttribute("gs-y")).toBe("7");
  } finally {
    cleanup();
    globalThis.ResizeObserver = original;
  }
});

// @wu-test type=integration | scope=图表操作菜单 | protects=查看 SQL 显示错误数据集的语句或把参数值当作 SQL 展示
it("shows the SQL bound to the chart from its action menu", async () => {
  const initial: Document = {
    id: "sql", revision: 1,
    manifest: {
      title: "收入",
      components: { region: { kind: "legacy", family: "chart", title: "区域收入",
        datasetId: "sales", config: { code: "c01", data: {} } } },
      filters: [], layout: {}, metrics: {},
      datasets: { sales: { mode: "live", sourceId: "selected" } },
      sources: {
        unrelated: { query: { sql: "SELECT * FROM other" } },
        selected: { query: { sql: "SELECT * FROM sales WHERE region = :region", parameters: { region: "华东" } } },
      },
    },
    snapshot: { datasets: {} },
  };
  const descriptors = ["ResizeObserver", "NodeFilter", "HTMLInputElement"]
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} disconnect() {}
  } });
  for (const key of ["NodeFilter", "HTMLInputElement"] as const)
    Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  try {
    render(<TooltipProvider><ComponentView document={initial} id="region" loading /></TooltipProvider>);
    fireEvent.keyDown(screen.getByRole("button", { name: "更多图表操作" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "查看 SQL" }));
    await screen.findByRole("dialog", { name: "查看 SQL" });
    expect(screen.getByText("SELECT * FROM sales WHERE region = :region")).toBeTruthy();
    expect(screen.queryByText("SELECT * FROM other")).toBeNull();
    expect(screen.queryByText("华东")).toBeNull();
  } finally {
    cleanup();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// @wu-test type=integration | scope=独立论文报告预览页 | protects=报告页携带看板筛选、导航、编辑和批注入口
it("renders an academic report without dashboard controls", () => {
  const initial: Document = {
    id: "paper", revision: 1,
    manifest: {
      title: "收入研究", viewMode: "report", report: { markdown: "# 收入研究\n\n研究结论" },
      components: {}, datasets: {}, metrics: {}, layout: {},
      filters: [{ id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: [] }],
    },
    snapshot: { datasets: {} },
  };
  const call = mock(async () => ({}));
  render(<DashboardApp initial={initial} call={call} readOnly />);
  expect(screen.getByRole("main").classList.contains("analytical-report-page")).toBe(true);
  expect(screen.getAllByRole("heading", { name: "收入研究" })).toHaveLength(1);
  expect(screen.getByText("研究结论")).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

// @wu-test type=integration | scope=DashboardApp 编辑页筛选与工具栏 | protects=候选请求遗漏生效条件、重复搜索、刷新后读取旧数据或工具栏保留 HTML 导出
it("pins filter loading to the displayed revision and omits HTML export", async () => {
  const descriptors = ["ResizeObserver", "IntersectionObserver", "NodeFilter", "location", "sessionStorage", "HTMLInputElement"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const Observer = class {
    observe() {} unobserve() {} disconnect() {}
  };
  for (const key of ["ResizeObserver", "IntersectionObserver"])
    Object.defineProperty(globalThis, key, { configurable: true, value: Observer });
  for (const key of ["NodeFilter", "location", "sessionStorage", "HTMLInputElement"] as const)
    Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  try {
    const initial: Document = {
      id: "reading", revision: 2, dataVersion: "data-two",
      manifest: { title: "读取一致性", viewMode: "dashboard",
        components: { detail: { kind: "table", title: "明细", datasetId: "sales" } },
        datasets: { sales: { fields: { region: { type: "string" }, period: { type: "string" } } } }, metrics: {}, layout: {},
        filters: [
          { id: "region", label: "区域", field: "region", op: "in", values: [], componentIds: ["detail"] },
          { id: "period", label: "期间", field: "period", op: "in", values: ["本月"], componentIds: ["detail"] },
        ] },
      snapshot: { datasets: {} },
    };
    const call = mock(async (name: string, _args: Config = {}) => {
      if (name === "dashboard_list") return { dashboards: [{ id: initial.id }] };
      if (name === "dashboard_filter_options") return { values: ["华东"], hasMore: false, totalValues: 1 };
      if (name === "runtime_info") return { dashboardRevision: 3 };
      if (name === "dashboard_preview") return { document: { ...initial, revision: 3, dataVersion: "data-three" } };
      return {};
    });
    const filterVersions = () => call.mock.calls.filter(([name]) => name === "dashboard_filter_options")
      .map(([, args]) => [args?.expectedRevision, args?.dataVersion]);
    render(<TooltipProvider><DashboardApp initial={initial} call={call} /></TooltipProvider>);
    expect(screen.queryByRole("button", { name: "导出 HTML" })).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "区域" }));
    expect(filterVersions()).toEqual([[2, "data-two"]]);
    expect(call.mock.calls.find(([name]) => name === "dashboard_filter_options")?.[1]?.filters).toEqual([initial.manifest.filters[1]]);
    await screen.findByRole("option", { name: "华东" });
    const search = screen.getByPlaceholderText("搜索选项");
    const searches = () => call.mock.calls
      .filter(([name, args]) => name === "dashboard_filter_options" && args?.search)
      .map(([, args]) => args?.search);
    fireEvent.change(search, { target: { value: "华" } });
    fireEvent.change(search, { target: { value: "华东" } });
    expect(searches()).toEqual([]);
    await waitFor(() => expect(searches()).toEqual(["华东"]));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "区域" }), { key: "Escape" });
    fireEvent(document, new window.Event("visibilitychange"));
    await waitFor(() => expect(call.mock.calls.some(([name]) => name === "dashboard_preview")).toBe(true));
    // If the picker remained open it reloads itself; otherwise open it again.
    const picker = screen.getByRole("combobox", { name: "区域" });
    if (picker.getAttribute("aria-expanded") !== "true") fireEvent.click(picker);
    await waitFor(() => expect(filterVersions()).toContainEqual([3, "data-three"]));
  } finally {
    cleanup();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// @wu-test type=boundary | scope=作者保存回读恢复 | protects=恢复新草稿后仍保留旧布局编辑器并在下一次点击覆盖新版本
it("leaves the stale layout editor after reconciling a failed save read", async () => {
  const descriptors = ["ResizeObserver", "NodeFilter", "location", "sessionStorage", "HTMLInputElement"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class {
    observe() {} unobserve() {} disconnect() {}
  } });
  for (const key of ["NodeFilter", "location", "sessionStorage", "HTMLInputElement"] as const)
    Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  try {
    const initial: Document = {
      id: "save-recovery", revision: 1, progressive: true,
      manifest: { title: "初始标题", components: {}, datasets: {}, metrics: {}, layout: {}, filters: [] },
      snapshot: { datasets: {} },
    };
    let remote = initial, failRead = false;
    const submissions: Config[] = [];
    const call = mock(async (name: string, args: Config = {}) => {
      if (name === "dashboard_list") return { dashboards: [{ id: initial.id }] };
      if (name === "dashboard_submit") {
        submissions.push(args);
        remote = { ...remote, revision: remote.revision + 1 };
        failRead = submissions.length === 1;
        return { ok: true, revision: remote.revision };
      }
      if (name === "dashboard_get") {
        if (failRead) { failRead = false; throw Error("Temporary read failure"); }
        return { document: remote };
      }
      return {};
    });
    render(<TooltipProvider><DashboardApp initial={initial} call={call}
      annotationAccess={{ endpoint: "", canRead: false, canAnnotate: false, canManageAnnotations: false, scope: "test" }} /></TooltipProvider>);
    fireEvent.click(screen.getByRole("button", { name: "编辑布局" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "看板标题" }), { target: { value: "本次标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存布局" }));
    await screen.findByText(/只重新读取最新草稿并结束当前编辑/);
    remote = { ...remote, revision: 3, manifest: { ...remote.manifest, title: "另一作者的标题" } };
    fireEvent.click(screen.getByRole("button", { name: "保存布局" }));
    await screen.findByRole("button", { name: "编辑布局" });
    expect(screen.queryByRole("textbox", { name: "看板标题" })).toBeNull();
    expect(screen.getByRole("heading", { name: "另一作者的标题" })).toBeTruthy();
    expect(submissions).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "编辑布局" }));
    expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "看板标题" })).value).toBe("另一作者的标题");
  } finally {
    cleanup();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// @wu-test type=behavior | scope=SemanticDetails 说明面板 | protects=已绑定的来源名称或查询语句出现在业务说明或章节导航
it("omits source records and SQL from component details", () => {
  const sql = "SELECT amount FROM sales";
  const doc: Document = { id: "board", revision: 1, manifest: {
    title: "销售", components: {}, filters: [], layout: {}, metrics: {},
    datasets: { sales: { sourceId: "warehouse", fields: {} } },
    sources: { warehouse: { name: "销售数仓", query: { sql } } },
  }, snapshot: { datasets: {} } };
  const { container } = render(<SemanticDetails value={{}} component={{ datasetId: "sales", subtitle: "按付款月份汇总" }}
    document={doc} componentId="sales" filters={[]} />);
  expect(screen.getByText("按付款月份汇总")).toBeTruthy();
  expect(container.textContent).not.toContain("数据来源");
  expect(container.textContent).not.toContain("销售数仓");
  expect(container.textContent).not.toContain(sql);
});

// @wu-test type=behavior | scope=SemanticDetails KPI 对比 | protects=同一指标的基期重复显示且不同定义被错误隐藏
it("shows one definition for matching comparison baselines and retains distinct definitions", () => {
  const base = { datasetId: "data", label: "中转量", definition: "中转总量", unit: "条", aggregation: "sum" };
  const document: Document = { id: "board", revision: 1, manifest: {
    title: "Board", components: {}, filters: [], layout: {}, datasets: { data: { fields: {} } },
    metrics: { current: { ...base, field: "current" }, prior: { ...base, field: "prior" },
      other: { ...base, field: "other", definition: "不同的统计范围" } },
  }, snapshot: { datasets: {} } };
  const component = { kind: "kpi", family: "kpi", datasetId: "data", measures: ["current", "prior", "other"],
    binding: { measures: { value: "current", yoy: "prior", mom: "other" }, comparisons: {
      yoy: { current: "value", baseline: "yoy" }, mom: { current: "value", baseline: "mom" },
    } } };
  const { container } = render(<SemanticDetails value={{}} component={component} document={document} componentId="kpi" filters={[]} />);
  expect(container.querySelectorAll(".semantic-metric")).toHaveLength(2);
  expect(screen.getByText("中转总量")).toBeTruthy();
  expect(screen.getByText("不同的统计范围")).toBeTruthy();
  expect(container.querySelectorAll(".semantic-metric-unit")).toHaveLength(2);
});

// @wu-test type=behavior | scope=论文报告渲染 | protects=丢失论文摘要样式、图注编号或标题与图注的批注标识
test("renders academic report metadata and plot using dedicated presentation", () => {
  const document = {
    manifest: {
      viewMode: "report",
      components: { trend: { kind: "legacy", family: "chart", title: "收入趋势", config: { code: "t01" } } },
      report: { markdown: [
        "# 航线研究", "*2026 年第三季度*", "**摘要**　季度收入呈增长。", "**关键词：** 航线经营",
        "## 收入变化", "详见[图](#fig-trend)。", '```chart\n{"componentId":"trend"}\n```',
      ].join("\n\n") },
    },
  } as unknown as Document;
  const html = renderToStaticMarkup(<ReportView document={document} component={() => <canvas />} />);
  expect(html).toContain('<article class="prose-report">');
  expect(html).toContain('<h1 data-annotation-key="page-title">航线研究</h1>');
  expect(html).toContain('<p class="report-subtitle"><em>');
  expect(html).toContain('<p class="report-abstract"><strong>摘要</strong>');
  expect(html).toContain('<p class="report-keywords"><strong>关键词：</strong>');
  expect(html).toContain('<h2>1. 收入变化</h2>');
  expect(html).toContain('href="#fig-trend">图 1</a>');
  expect(html).toContain('data-report-monochrome="true"');
  expect(html).toContain('<figcaption data-annotation-key="report-figure-caption:trend">图 1　收入趋势</figcaption>');
});

// @wu-test type=behavior | scope=筛选式报告渲染 | protects=宽表挤进论文窄栏或表级筛选脱离所属表
test("renders subsection text and table filters in the wide report", () => {
  const document = { manifest: { viewMode: "filtered-report", components: {
    a: { kind: "table", title: "A" }, b: { kind: "table", title: "B" },
  }, report: { markdown: '# 标题\n\n### 甲小节\n\n文字一\n\n```chart\n{"componentId":"a"}\n```\n\n### 乙小节\n\n文字二\n\n```chart\n{"componentId":"b","caption":"乙表"}\n```' } } } as unknown as Document;
  const html = renderToStaticMarkup(<ReportView document={document} component={(id) => <div>表格{id}</div>} tableFilters={(id) => <div>筛选{id}</div>} />);
  expect(html).toContain('class="prose-report prose-report-filtered"');
  expect(html).not.toContain("表 1");
  expect(html).toContain("表 2　乙表");
  expect(html).not.toContain("h-[420px]");
  expect(html.indexOf("<h3>甲小节</h3>")).toBeLessThan(html.indexOf("文字一"));
  expect(html.indexOf("文字一")).toBeLessThan(html.indexOf("筛选a"));
  expect(html.indexOf("筛选a")).toBeLessThan(html.indexOf("表格a"));
  expect(html.indexOf("表格a")).toBeLessThan(html.indexOf("文字二"));
  expect(html.indexOf("文字二")).toBeLessThan(html.indexOf("筛选b"));
});

describe("查询参数", () => {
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

  const filters: Filter[] = [
    { id: "region", label: "区域", field: "region", op: "in", values: ["华东"], componentIds: ["sales"] },
    { id: "amount", label: "金额", field: "amount", op: "range", values: [0, 200], componentIds: ["sales"] },
    { id: "keyword", label: "关键词", field: "region", op: "contains", values: [], componentIds: ["sales"] },
  ];
  const doc: Document = {
    id: "sales", revision: 1,
    manifest: {
      title: "销售",
      components: { sales: { kind: "table", title: "销售", datasetId: "sales" } },
      datasets: { sales: { fields: { region: { type: "string" }, amount: { type: "number" } } } },
      filters, layout: {}, metrics: {},
    },
    snapshot: { datasets: {} },
  };
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  const shared = new Map<string, { name: string; conditions: unknown }[]>();
  afterEach(() => shared.clear());
  const call: ToolCall = async (name, args = {}) => {
    const scope = JSON.stringify([args.dashboardId, args.tableId]);
    if (name === "dashboard_saved_queries") return { queries: shared.get(scope) ?? [] };
    if (name !== "dashboard_save_query") throw Error(name);
    shared.set(scope, [...(shared.get(scope) ?? []), { name: args.name, conditions: args.conditions }]);
    return { saved: true };
  };

  async function save(name: string) {
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.change(screen.getByLabelText("查询名称"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText(`已保存「${name}」。`);
  }

  async function search() {
    fireEvent.click(screen.getByRole("button", { name: "历史" }));
    await waitFor(() => expect(screen.queryByText("正在读取…")).toBeNull());
  }

  // @wu-test type=behavior | scope=FilterParameters 读者查询历史 | protects=个人筛选无法持久化、恢复、重命名、覆盖或删除
  it("restores a reader's browser query after remount without a shared service", async () => {
    const onApply = mock();
    const view = render(<FilterParameters document={doc} filters={filters} onApply={onApply} />);
    await save("华东");
    view.unmount();
    render(<FilterParameters document={doc} filters={filters.map(filter => ({ ...filter, values: [] }))} onApply={onApply} />);
    await search();
    fireEvent.click(screen.getByRole("button", { name: "华东 仅本机" }));
    expect(onApply).toHaveBeenCalledWith(new Map(filters.map(filter => [filter.id, filter.values])));
    await search();
    fireEvent.click(screen.getByRole("button", { name: "重命名「华东」" }));
    fireEvent.change(screen.getByLabelText("新查询名称"), { target: { value: "复用条件" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    fireEvent.click(await screen.findByRole("button", { name: "用当前筛选覆盖「复用条件」" }));
    fireEvent.click(screen.getByRole("button", { name: "覆盖" }));
    fireEvent.click(await screen.findByRole("button", { name: "复用条件 仅本机" }));
    expect(onApply).toHaveBeenLastCalledWith(new Map(filters.map(filter => [filter.id, []])));
    await search();
    fireEvent.click(screen.getByRole("button", { name: "删除「复用条件」" }));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(await screen.findByText("还没有保存的查询")).toBeTruthy();
  });

  // @wu-test type=behavior | scope=FilterParameters 保存与搜索 | protects=重新打开后找不到命名查询，或恢复时残留旧条件
  it("finds a saved query by partial name after remount and restores its selection", async () => {
    const onApply = mock();
    const view = render(<FilterParameters call={call} document={doc} filters={filters} onApply={onApply} />);
    await save("季度 Sales");
    await save("年度汇总");
    view.unmount();
    window.localStorage.clear();
    render(<FilterParameters call={call} document={doc} filters={filters.map(f => ({ ...f, values: f.id === "keyword" ? ["旧条件"] : [] }))} onApply={onApply} />);
    await search();
    fireEvent.change(screen.getByLabelText("搜索查询名称"), { target: { value: "sal" } });
    expect(screen.queryByRole("button", { name: "年度汇总" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "季度 Sales" }));
    expect(onApply).toHaveBeenCalledWith(new Map<string, (number | string)[]>([
      ["region", ["华东"]], ["amount", [0, 200]], ["keyword", []],
    ]));
  });

  // @wu-test type=boundary | scope=FilterParameters 查询范围 | protects=另一张表显示本表保存的查询
  it("keeps saved queries separate for each table", async () => {
    const view = render(<FilterParameters call={call} tableId="sales" document={doc} filters={filters} onApply={mock()} />);
    await save("销售");
    view.rerender(<FilterParameters call={call} tableId="cost" document={doc} filters={filters} onApply={mock()} />);
    await search();
    expect(screen.getByText("还没有保存的查询")).toBeTruthy();
  });

  // @wu-test type=boundary | scope=FilterParameters 条件校验 | protects=筛选项删除后仍部分应用过期查询
  it("rejects an incompatible saved query without changing the selection", async () => {
    const onApply = mock();
    const view = render(<FilterParameters call={call} document={doc} filters={filters} onApply={onApply} />);
    await save("历史查询");
    view.rerender(<FilterParameters call={call} document={doc} filters={filters.slice(1)} onApply={onApply} />);
    await search();
    fireEvent.click(screen.getByRole("button", { name: "历史查询" }));
    expect(screen.getByRole("alert").textContent).toContain("region");
    expect(onApply).not.toHaveBeenCalled();
  });
});
