import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "bun:test";
import { PivotTable, type PivotResult } from "./pivot";

afterEach(cleanup);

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
