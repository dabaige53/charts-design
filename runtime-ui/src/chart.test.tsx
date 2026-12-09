import { act, cleanup, render, screen } from "@testing-library/react";
import { CustomSurface } from "./custom-surface";
import { afterEach, describe, it, expect } from "bun:test";
import { init } from "echarts";
import definitions from "../fixtures/charts.json";
import { locateChartPoint, pickChartPoint } from "./chart-annotation";
import { applyChartSelection, chartOption, chartData, palette } from "./chart";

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

  // @wu-test type=behavior | scope=applyChartSelection | protects=散点、折线、饼图、漏斗、树图、热力图和关系图在联动选中时缺少高亮和置灰，或破坏散点提示格式化
  it("applies highlight and dimming across scatter, bar, line, pie, funnel, treemap, heatmap and graph series", () => {
    const r02Opt = chartOption(definitions.r02);
    const r02Selected = applyChartSelection(r02Opt, "白金卡高端商旅");
    const r02Data = r02Selected.series[0].data;
    expect(r02Data[0].name).toBe("白金卡高端商旅");
    expect(r02Data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(r02Data[0].z).toBe(10);
    expect(r02Data[1].itemStyle.color).toBe(palette.rule);
    expect(r02Data[1].itemStyle.opacity).toBeLessThan(0.5);
    expect(r02Selected.series[0].label.formatter({ data: r02Data[0], value: r02Data[0].value })).toBe("白金卡高端商旅");
    expect(r02Selected.tooltip.formatter({ data: r02Data[0], value: r02Data[0].value })).toContain("白金卡高端商旅");

    const r01Opt = chartOption(definitions.r01);
    const r01Selected = applyChartSelection(r01Opt, r01Opt.series[0].data[0][2]);
    expect(r01Selected.series[0].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(r01Selected.series[0].data[1].itemStyle.color).toBe(palette.rule);
    expect(r01Selected.tooltip.formatter({ data: r01Selected.series[0].data[0], value: r01Selected.series[0].data[0].value }))
      .toContain(r01Opt.series[0].data[0][2]);

    const multiScatter = applyChartSelection({
      xAxis: { type: "value" },
      yAxis: { type: "value" },
      series: [
        { type: "scatter", name: "A", data: [{ value: [1, 2, 10, "华东"], record: { category: "华东" } }] },
        { type: "scatter", name: "B", data: [{ value: [3, 4, 10, "华南"], record: { category: "华南" } }] },
      ],
    }, "华东");
    expect(multiScatter.series[0].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(multiScatter.series[1].data[0].itemStyle.color).toBe(palette.rule);

    const c05Selected = applyChartSelection(chartOption(definitions.c05), definitions.c05.data.categories[0]);
    expect(c05Selected.series[0].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(c05Selected.series[0].data[1].itemStyle.color).toBe(palette.rule);
    expect(c05Selected.series[1].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(c05Selected.series[1].data[1].itemStyle.color).toBe(palette.rule);

    const t06Selected = applyChartSelection(chartOption(definitions.t06), definitions.t06.data.month.categories[0]);
    expect(t06Selected.series[0].data[1].itemStyle.color).toBe(palette.rule);
    expect(t06Selected.series[1].lineStyle.opacity).toBeLessThan(0.6);
    expect(t06Selected.series[1].data[0].symbolSize).toBe(10);
    expect(t06Selected.series[1].data[1].itemStyle.color).toBe(palette.rule);

    for (const code of ["k01", "k05", "f01", "k03"] as const) {
      const opt = chartOption(definitions[code]);
      const firstName = opt.series[0].data[0].name;
      const styled = applyChartSelection(opt, firstName);
      expect(styled.series[0].data[0].itemStyle.opacity, code).toBe(1);
      expect(styled.series[0].data[1].itemStyle.color, code).toBe(palette.rule);
    }

    const heatmap = applyChartSelection({
      xAxis: { type: "category", data: ["S1", "S2"] },
      yAxis: { type: "category", data: ["华东", "华南"] },
      series: [{
        type: "heatmap",
        data: [
          { value: [0, 0, 0.8], record: { category: "华东" } },
          { value: [0, 1, 0.2], record: { category: "华南" } },
        ],
      }],
    }, "华东");
    expect(heatmap.series[0].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(heatmap.series[0].data[1].itemStyle.opacity).toBeLessThan(0.5);

    const graph = applyChartSelection({
      series: [{
        type: "graph",
        data: [{ name: "A" }, { name: "B" }, { name: "C" }],
        links: [{ source: "A", target: "B" }, { source: "B", target: "C" }],
      }],
    }, "A");
    expect(graph.series[0].data[0].itemStyle.borderColor).toBe(palette.primaryStrong);
    expect(graph.series[0].data[1].itemStyle.opacity).toBeLessThan(0.5);
    expect(graph.series[0].links[0].lineStyle).toBeUndefined();
    expect(graph.series[0].links[1].lineStyle.opacity).toBeLessThan(0.5);

    const waterfall = applyChartSelection({
      xAxis: { type: "category", data: ["期初", "增长"] },
      yAxis: { type: "value" },
      series: [{ type: "bar", itemStyle: { color: "transparent" }, data: [0, 10] }],
    }, "期初");
    expect(waterfall.series[0].data[1].itemStyle).toBeUndefined();
  });
});

afterEach(cleanup);

// @wu-test type=boundary | scope=CustomSurface | protects=自定义脚本获得宿主同源权限或数据文本被执行为脚本
it("隔离作者脚本并将数据作为 JSON 传入", () => {
  render(<CustomSurface title="自定义图表" config={{
    html: "<div id='chart'></div>",
    data: { label: "</script><script>parent.injected=true</script>" },
  }} />);
  const frame = screen.getByTitle("自定义图表") as HTMLIFrameElement;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.srcdoc).toContain('window.chartData={"label":"\\u003c/script>\\u003cscript>parent.injected=true\\u003c/script>"}');
  expect(frame.srcdoc).toContain("<div id='chart'></div>");
});

// @wu-test type=boundary | scope=CustomSurface错误消息 | protects=其他窗口伪造组件错误或组件真实错误未展示
it("只接受所属 iframe 的运行错误", () => {
  render(<CustomSurface title="自定义图表" config={{ html: "<p>值</p>" }} />);
  const frame = screen.getByTitle("自定义图表") as HTMLIFrameElement;
  act(() => window.dispatchEvent(new MessageEvent("message", {
    source: window, data: { type: "charts:custom-error", message: "伪造错误" },
  })));
  expect(screen.queryByText("伪造错误")).toBeNull();
  act(() => window.dispatchEvent(new MessageEvent("message", {
    source: frame.contentWindow, data: { type: "charts:custom-error", message: "计算失败" },
  })));
  expect(screen.getByText("自定义组件运行失败")).toBeTruthy();
});
