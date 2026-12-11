import { act, cleanup, render, screen } from "@testing-library/react";
import { CustomSurface } from "./custom-surface";
import { afterEach, describe, it, expect, spyOn, test } from "bun:test";
import * as echarts from "echarts";
import { adaptOption } from "./charts/adaptive";
import type { Config, Document } from "./types";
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
  // @wu-test type=behavior | scope=chartOption tooltipFields | protects=某种预设无法显示配置字段或配置改变系列和转表结果
  it("adds the configured tooltip format to every registered preset", () => {
    for (const preset of Object.values(definitions)) {
      const config = { ...preset, tooltipMode:"replace", tooltipFields:[{ key:"city" }],
        tooltipData:{ A:{ city:"上海" } } };
      const option = chartOption(config);
      expect(option.tooltip.formatter({name:"A"}), preset.code).toContain("city：上海");
      expect(option.series.map((series: Config) => series.type)).toEqual(chartOption(preset).series.map((series: Config) => series.type));
      expect(chartData(config)).toEqual(chartData(preset));
    }
  });

  // @wu-test type=behavior | scope=chart tooltip formatter | protects=追加内容覆盖比较提示、遗漏零值或让文本字段被当成 HTML
  it("preserves comparison content and displays ordered, safe rows for an active point", () => {
    const config = { ...definitions.c07,
      tooltipFields:[{ key:"city", label:"城市" }, { key:"baseline", label:"同期" }, { key:"ratio", label:"份额", metricId:"share" }],
      tooltipData:[{ category:42, values:{ city:"<b>上海</b>", baseline:0, ratio:null } }],
    };
    const document = { manifest:{ components:{}, metrics:{ share:{ aggregation:"ratio" } } } } as unknown as Document;
    const option = chartOption(config, "month", { document, id:"chart" });
    const html = option.tooltip.formatter([
      { name:"42", axisValue:"42", value:12, seriesName:"去年同期" },
      { name:"42", axisValue:"42", value:17, seriesName:"本期" },
    ]);
    expect(html).toContain("去年同期");
    expect(html).toContain(">12<");
    expect(html).toContain(">17<");
    expect(html).toContain("城市：&lt;b&gt;上海&lt;/b&gt;<br>同期：0<br>份额：不可比");
    const pie = chartOption({
      code:"custom-pie", renderer:"echarts",
      echarts:{ tooltip:{ formatter:"{b}: {c}% 营收配比" }, series:[{ type:"pie", data:[{name:"A",value:25}] }] },
      tooltipFields:[{ key:"city" }], tooltipData:{ A:{ city:"<b>上海</b>" } },
    });
    const pieHtml = pie.tooltip.formatter({ name:"A", value:25, $vars:["seriesName","name","value"] });
    expect(pieHtml).toContain("A: 25% 营收配比");
    expect(pieHtml).toContain("city：&lt;b&gt;上海&lt;/b&gt;");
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
    const chart = echarts.init(host, undefined, { renderer: "svg", width: 400, height: 240 });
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

const seriesNames = ["同比（%）", "环比（%）", "去年同期销量（张）", "授权渠道吉祥销量（张）"];
const axisNames = ["净销量（张）", "变动（%）", "航班月"];

function trendOption(dual: boolean) {
  const names = dual ? seriesNames : seriesNames.slice(2);
  const values = [[5, -13, 4, 8], [-10, 7, -4, 9], [80, 88, 105, 98], [84, 90, 103, 111]];
  const config = {
    code: "c03",
    encoding: { orientation: "vertical", topSeries: 4, pinnedSeries: names },
    data: {
      records: ["2026-07", "2026-08", "2026-09", "2026-10"].flatMap((category, month) =>
        names.map((series) => ({ category, series, values: { value: values[seriesNames.indexOf(series)][month] } }))),
    },
    echarts: {
      xAxis: { name: axisNames[2], ...(dual ? {} : { nameLocation: "end" }) },
      yAxis: [
        { name: axisNames[0] },
        ...(dual ? [{ type: "value", name: axisNames[1], min: -15, max: 15, interval: 5, axisLabel: { formatter: "{value}%" } }] : []),
      ],
      ...(dual ? { series: [{ yAxisIndex: 1 }, { yAxisIndex: 1 }, { type: "line" }, { type: "line" }] } : {}),
    },
  };
  const document = {
    manifest: {
      components: { trend: { config, binding: { measures: { value: "amount" } } } },
      metrics: { amount: { aggregation: "avg", decimals: 1 } },
    },
  } as unknown as Document;
  return chartOption(config, "month", { document, id: "trend" });
}

function expectCenteredXName(text: ReturnType<typeof renderText>, height: number) {
  const xName = text(axisNames[2]);
  const first = text("2026-07");
  const last = text("2026-10");
  const tickCenter = (first.x + first.width / 2 + last.x + last.width / 2) / 2;
  expect(xName.x + xName.width / 2).toBeCloseTo(tickCenter);
  expect(xName.y).toBeGreaterThanOrEqual(Math.max(first.y + first.height, last.y + last.height) + 4);
  expect(xName.y + xName.height).toBeLessThanOrEqual(height);
}

function renderText(option: Config, width: number, height = 320) {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    chart.setOption({ ...adaptOption(option, width, height), animation: false });
    chart.renderToSVGString();
    const texts = chart.getZr().storage.getDisplayList().flatMap((element) => {
      if (element.type !== "tspan") return [];
      const bounds = element.getBoundingRect().clone();
      if (element.transform) bounds.applyTransform(element.transform);
      return [{ text: (element as unknown as { style: { text: string } }).style.text, bounds }];
    });
    return (label: string) => {
      const matches = texts.filter(({ text }) => text === label);
      expect(matches).toHaveLength(1);
      return matches[0].bounds;
    };
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
}

// @wu-test type=regression | scope=双轴图表自适应布局 | protects=INS-282 图例压住纵轴名或横轴名覆盖右轴最低刻度
test("renders all legend entries and axis names in separate space on dual-axis cards", () => {
  for (const [width, height] of [[560, 320], [660, 320], [740, 320], [560, 208]]) {
    const option = trendOption(true);
    const seriesData = () => option.series.map(({ name, type, yAxisIndex, data }: Config) => ({ name, type, yAxisIndex, data }));
    const series = structuredClone(seriesData());
    const text = renderText(option, width, height);
    expect(seriesData()).toEqual(series);
    const legendBottom = Math.max(...seriesNames.map((name) => {
      const bounds = text(name);
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      return bounds.y + bounds.height;
    }));
    expect(text(axisNames[0]).y - legendBottom).toBeGreaterThanOrEqual(4);
    expect(text(axisNames[1]).y - legendBottom).toBeGreaterThanOrEqual(4);
    expectCenteredXName(text, height);
    const rightTick = text("-15%");
    expect(text(axisNames[2]).y).toBeGreaterThan(rightTick.y + rightTick.height);
  }
});

// @wu-test type=behavior | scope=单轴图表自适应布局 | protects=旧配置把横轴名放在右端或标题覆盖窄卡片的刻度
test("centers an existing end-aligned x-axis name below the ticks on single-axis cards", () => {
  for (const [width, height] of [[560, 320], [380, 208]]) {
    const text = renderText(trendOption(false), width, height);
    expectCenteredXName(text, height);
    expect(text(axisNames[0]).y).toBeGreaterThanOrEqual(0);
    for (const name of seriesNames.slice(2)) expect(text(name).width).toBeGreaterThan(0);
  }
});

// @wu-test type=behavior | scope=预设图表自适应字号 | protects=坐标刻度和柱端值在窄卡片缩小或在宽画布放大
test("keeps ranking text sizes while adapting bar width to the canvas", () => {
  const config = { code: "c02", data: { categories: ["甲地营业部（驻地示例城市一）"], values: [12] } };
  for (const [width, height, compact, barWidth] of [
    [280, 160, true, 9],
    [1440, 560, true, 18],
    [1440, 640, false, 36],
  ] as const) {
    const option = adaptOption(chartOption(config, "month"), width, height, compact);
    expect(option.yAxis.axisLabel.fontSize).toBe(12);
    expect(option.series[0].label.fontSize).toBe(10);
    expect(option.series[0].barWidth).toBe(barWidth);
  }
});

// @wu-test type=behavior | scope=仪表图自适应字号 | protects=同一仪表数值在卡片和展开视图使用不同字号
test("preserves the gauge value size in both compact and expanded charts", () => {
  const config = { code: "m04", data: { rate: 75 } };
  const compact = adaptOption(chartOption(config), 280, 160, true);
  const expanded = adaptOption(chartOption(config), 1440, 640);
  expect(compact.series[0].detail.fontSize).toBe(28);
  expect(expanded.series[0].detail.fontSize).toBe(28);
});
