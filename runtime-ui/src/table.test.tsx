import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { PivotTable, type PivotResult } from "./pivot";
import { DataTable } from "./table";

afterEach(cleanup);

// @wu-test type=integration | scope=DataTable toolbar placement | protects=opening the table in a dialog duplicates search or leaves it behind outside the dialog
it("places the same search toolbar inline or in the supplied host", () => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const host = document.createElement("div");
  const config = { columns: [{ key: "name" }], rows: [{ name: "华东" }] };
  const state = { page: 2, pageSize: 10, keyword: "华" };
  const onChange = mock(() => {});
  const { container, rerender } = render(<DataTable config={config} state={state} onChange={onChange} />);

  expect(within(container).getByRole("searchbox", { name: "搜索本表" })).toHaveProperty("value", "华");
  rerender(<DataTable config={config} state={state} onChange={onChange} toolbarTarget={host} />);
  expect(within(container).queryByRole("searchbox")).toBeNull();
  const search = within(host).getByRole("searchbox", { name: "搜索本表" });
  expect(search).toHaveProperty("value", "华");
  fireEvent.change(search, { target: { value: "华东" } });
  expect(onChange).toHaveBeenCalledWith({ ...state, page: 1, keyword: "华东" });
});

// @wu-test type=behavior | scope=DataTable | protects=筛选和翻页加载时表头与已显示的数据被重新移除
it("keeps existing table content mounted while state and data update", () => {
  Object.defineProperty(globalThis, "DocumentFragment", { configurable: true, value: window.DocumentFragment });
  Object.defineProperty(globalThis, "HTMLFormElement", { configurable: true, value: window.HTMLFormElement });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const onChange = mock(() => {});
  const config = { columns: [{ key: "name", title: "名称" }], rows: [{ name: "华东" }] };
  const { rerender } = render(<DataTable config={config} state={{ page: 1, pageSize: 10 }} onChange={onChange} />);
  const header = screen.getByText("名称");
  const value = screen.getByText("华东").firstChild;
  rerender(<DataTable config={config} state={{ page: 2, pageSize: 10 }} onChange={onChange} loading />);
  expect(screen.getByText("名称") === header).toBe(true);
  expect(screen.getByText("华东").firstChild === value).toBe(true);
  rerender(<DataTable config={{ ...config, columns: [...config.columns], rows: [{ name: "华南" }] }} state={{ page: 2, pageSize: 10 }} onChange={onChange} />);
  expect(screen.getByText("名称") === header).toBe(true);
  expect(screen.getByText("华南")).toBeTruthy();
  fireEvent.click(header.closest("button")!);
  expect(onChange).toHaveBeenCalled();
});

// @wu-test type=behavior | scope=DataTable.freezeHeader | protects=默认表头未在明细滚动区冻结或显式关闭后仍冻结
it("uses sticky headers by default and accepts an explicit opt-out", () => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const config = { columns: [{ key: "name", title: "名称" }], rows: [{ name: "华东" }] };
  const state = { page: 1, pageSize: 10 };
  const { rerender } = render(<DataTable config={config} state={state} />);
  const header = screen.getByRole("columnheader").closest("thead")!;
  const container = header.closest('[data-slot="table-container"]')!;
  expect(header.classList.contains("sticky")).toBe(true);
  expect(container.classList.contains("overflow-x-auto")).toBe(false);
  expect(container.parentElement?.classList.contains("overflow-auto")).toBe(true);

  rerender(<DataTable config={{ ...config, freezeHeader: false }} state={state} />);
  expect(header.classList.contains("sticky")).toBe(false);
  expect(container.classList.contains("overflow-x-auto")).toBe(true);
});

// @wu-test type=behavior | scope=DataTable column content | protects=长字段绕过列宽限制或渲染时丢失完整值
it("puts long cell text inside the wrapping column content", () => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const value = Array.from({ length: 60 }, (_, index) => 20000000 + index).join(", ");
  render(<DataTable config={{ columns: [{ key: "iata", title: "IATA" }], rows: [{ iata: value }] }}
    state={{ page: 1, pageSize: 10 }} />);
  expect(screen.getByRole("cell", { name: value }).querySelector(".data-table-content")?.textContent).toBe(value);
});

// @wu-test type=behavior | scope=PivotTable | protects=filtering leaves stale merged-cell spans or removes subtotal rows and linked column headers
it("recalculates merged group cells when filtered results change", () => {
  const result: PivotResult = {
    dimensions: [{ id: "route", label: "航线类型" }, { id: "region", label: "分区" }],
    columnGroups: [
      { id: "current", label: "本期", columns: [{ id: "price", label: "票价" }, { id: "delta", label: "票价对比" }] },
      { id: "baseline", label: "对比期", columns: [{ id: "old", label: "票价" }] },
    ],
    rows: [
      { id: "europe", kind: "detail", path: ["国际航线", "欧洲"], values: [100, 60, 40], display: ["100 元", "+60 元", "40 元"] },
      { id: "australia", kind: "detail", path: ["国际航线", "澳洲"], values: [300, 160, 140], display: ["300 元", "+160 元", "140 元"] },
      { id: "subtotal", kind: "subtotal", path: ["国际航线"], values: [260, 160, 100], display: ["260 元", "+160 元", "100 元"] },
      { id: "total", kind: "total", path: [], values: [260, 160, 100], display: ["260 元", "+160 元", "100 元"] },
    ],
  };
  const { rerender } = render(<PivotTable result={result} />);
  expect(screen.getByText("本期").closest("th")?.colSpan).toBe(2);
  expect(screen.getByText("国际航线").closest("th")?.rowSpan).toBe(3);
  expect(screen.getAllByText("260 元")).toHaveLength(2);
  expect(screen.getByRole("rowheader", { name: "总计" }).getAttribute("colspan")).toBe("2");

  rerender(<PivotTable result={{ ...result, rows: result.rows.slice(1) }} />);
  expect(screen.getByText("国际航线").closest("th")?.rowSpan).toBe(2);
  expect(screen.queryByText("欧洲")).toBeNull();
  expect(screen.getByRole("rowheader", { name: "合计" })).toBeTruthy();
});
