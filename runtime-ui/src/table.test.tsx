import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { DataTable } from "./table";

afterEach(cleanup);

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
