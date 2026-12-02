import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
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

// @wu-test type=behavior | scope=DataTable.freezeHeader | protects=开启时表头未跟随明细滚动区冻结或缺省时意外冻结
it("uses the row scroller for sticky headers only when requested", () => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const config = { columns: [{ key: "name", title: "名称" }], rows: [{ name: "华东" }] };
  const state = { page: 1, pageSize: 10 };
  const { rerender } = render(<DataTable config={config} state={state} />);
  const header = screen.getByRole("columnheader").closest("thead")!;
  const container = header.closest('[data-slot="table-container"]')!;
  expect(header.classList.contains("sticky")).toBe(false);
  expect(container.classList.contains("overflow-x-auto")).toBe(true);

  rerender(<DataTable config={{ ...config, freezeHeader: true }} state={state} />);
  expect(header.classList.contains("sticky")).toBe(true);
  expect(container.classList.contains("overflow-x-auto")).toBe(false);
  expect(container.parentElement?.classList.contains("overflow-auto")).toBe(true);
});

it("freezes up to five columns in the visible column order", () => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  const keys = ["a", "b", "c", "d", "e", "f", "g"];
  const config = {
    columns: keys.map((key) => ({ key, title: key.toUpperCase() })),
    rows: [Object.fromEntries(keys.map((key) => [key, key]))],
    freezeHeader: true,
    tableState: { frozenColumns: 5 },
  };
  const state = { page: 1, pageSize: 10, columns: [...keys].reverse(), visible: keys.slice(1) };
  const { rerender } = render(<DataTable config={config} state={state} />);
  const frozen = (role: string) => screen.getAllByRole(role)
    .filter((cell) => cell.classList.contains("sticky"))
    .map((cell) => cell.textContent);
  expect(frozen("columnheader")).toEqual(["G", "F", "E", "D", "C"]);
  expect(frozen("cell")).toEqual(["g", "f", "e", "d", "c"]);
  expect(screen.getByRole("columnheader", { name: "G" }).closest("thead")?.classList.contains("top-0")).toBe(true);

  rerender(<DataTable config={{ ...config, tableState: { frozenColumns: 3 } }} state={state} />);
  expect(frozen("columnheader")).toEqual(["G", "F", "E"]);
  rerender(<DataTable config={{ ...config, tableState: { frozenColumns: 1 } }} state={state} />);
  expect(frozen("columnheader")).toEqual(["G"]);
  rerender(<DataTable config={{ ...config, tableState: { frozenColumns: 0 } }} state={state} />);
  expect(frozen("cell")).toEqual([]);
});
