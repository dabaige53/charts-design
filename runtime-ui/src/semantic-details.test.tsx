import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { SemanticDetails } from "./semantic-details";
import type { Document } from "./types";

afterEach(cleanup);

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
