import { describe, it, expect } from "bun:test";
import { init } from "echarts";
import definitions from "../fixtures/charts.json";
import { locateChartPoint, pickChartPoint } from "./chart-annotation";
import { chartOption, chartData } from "./chart";

describe("图表组件", () => {
  // @wu-test type=behavior | scope=chartOption | protects=预设返回空配置导致图表空白
  it("为每个预设生成可绘制的数据系列", () => {
    for (const definition of Object.values(definitions)) {
      const series = chartOption(definition).series;
      expect(series.length, definition.code).toBeGreaterThan(0);
      expect(series.every((item: { type: string }) => typeof item.type === "string"), definition.code).toBe(true);
    }
  });
  // @wu-test type=behavior | scope=chartData | protects=图表切换数据表时丢失明细或表头
  it("为预设示例生成明细和表头", () => {
    for (const definition of Object.values(definitions)) {
      const table = chartData(definition);
      expect(table.headers.length, definition.code).toBeGreaterThan(0);
      expect(table.rows.length, definition.code).toBeGreaterThan(0);
    }
  });
  // @wu-test type=behavior | scope=自由ECharts配置 | protects=自定义系列和几何被预设覆盖或显式数据表丢失
  it("保留自定义配置和显式明细", () => {
    const config = {
      code: "custom-radar", renderer: "echarts",
      echarts: { radar: { center: ["30%", "40%"] }, series: [{ type: "radar", data: [{ value: [2, 3] }] }] },
      table: { headers: ["A", "B"], rows: [[2, 3]] },
    };
    const option = chartOption(config);
    expect(option.radar.center).toEqual(["30%", "40%"]);
    expect(option.series).toEqual([{ type: "radar", data: [{ value: [2, 3] }] }]);
    expect(chartData(config)).toEqual({ headers: ["A", "B"], rows: [[2, 3]] });
    expect(() => chartData({ renderer: "html", html: "<p>2</p>" })).toThrow("未声明数据表");
  });

  // @wu-test type=integration | scope=ECharts 批注定位 | protects=柱子重排后批注留在旧位置或指向其他数据项
  it("follows an ECharts bar by its data identity after reordering", () => {
    const host = document.createElement("div");
    host.dataset.annotationChart = "";
    host.getBoundingClientRect = () => new window.DOMRect(20, 30, 400, 240);
    document.body.append(host);
    const chart = init(host, undefined, { renderer: "svg", width: 400, height: 240 });
    const west = { name: "West", value: 30 };
    const east = { id: "east", value: 50 };
    const draw = (categories: string[], data: (typeof east | typeof west)[]) => chart.setOption({
      animation: false,
      grid: { top: 10, bottom: 10, left: 10, right: 10 },
      xAxis: { type: "category", data: categories, show: false },
      yAxis: { type: "value", max: 60, show: false },
      series: [{ type: "bar", id: "revenue", data }],
    });
    try {
      draw(["East", "West"], [east, west]);
      const [x, y] = chart.convertToPixel({ seriesIndex: 0 }, [0, 25]);
      const selected = pickChartPoint(host, x + 20, y + 30)!;
      expect(selected.target).toEqual({ type: "chart-point", series: "id:revenue", item: "id:east" });
      const [westX, westY] = chart.convertToPixel({ seriesIndex: 0 }, [1, 15]);
      expect(pickChartPoint(host, westX + 20, westY + 30)?.target.item).toBe("name:West");
      draw(["West", "East"], [west, { ...east, value: 40 }]);
      const moved = locateChartPoint(host, selected.target)!;
      expect(moved.x).toBeGreaterThan(selected.rect.x);
      expect(moved.height).toBeLessThan(selected.rect.height);
      draw(["West"], [west]);
      expect(locateChartPoint(host, selected.target)).toBeNull();
    } finally {
      chart.dispose();
      host.remove();
    }
  });
});
