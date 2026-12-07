import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, mock } from "bun:test";
import { FilterParameters } from "./filter-parameters";
import type { Document, Filter, ToolCall } from "./types";

Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
Object.defineProperty(globalThis, "NodeFilter", { configurable: true, value: window.NodeFilter });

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
  fireEvent.click(screen.getByRole("button", { name: "保存", exact: true }));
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
