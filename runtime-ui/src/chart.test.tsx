import { act, cleanup, render, screen } from "@testing-library/react";
import { CustomSurface } from "./custom-surface";
import { afterEach, describe, it, expect, spyOn, test } from "bun:test";
import * as echarts from "echarts";
import { adaptOption } from "./charts/adaptive";
import type { Config, Document } from "./types";
import { chartPalette, lineTone } from "./charts/palettes";
import definitions from "../fixtures/charts.json";
import { locateChartPoint, pickChartPoint } from "./chart-annotation";
import { updateChart, applyChartSelection, chartOption, chartData, palette } from "./chart";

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

// @wu-test type=regression | scope=t01 趋势折线图 | protects=默认恢复平滑曲线或面积填充，或忽略显式样式
it("趋势折线默认直线连接且不填充，允许显式覆盖", () => {
  const config = { code: "t01", data: { months: ["1月", "2月", "3月"], rpk: [10, 30, 20] } };
  expect(chartOption(config).series[0]).toMatchObject({
    type: "line", smooth: false, areaStyle: null, data: config.data.rpk,
  });
  const style = { smooth: true, areaStyle: { opacity: 0.2 } };
  expect(chartOption({ ...config, echarts: { series: [style] } }).series[0]).toMatchObject(style);
});


// @wu-test type=regression | scope=直角坐标系预设单位 | protects=计量单位未归入数值轴标题、重复拼接或提示框和导出丢失单位
it("keeps measurement units in axis titles, tooltips and detail rows", () => {
  const data = { categories: ["甲"], values: [1517], clusters: ["甲"], budget: [1400], actual: [1517], months: ["11月"], rpk: [1517] };
  for (const code of ["c01", "c02", "c03", "t01"]) {
    const config = { code, data, presentation: { units: ["客段"], seriesLabels: ["销量"], axisLabels: { x: code === "c02" ? "销量" : "日期", y: code === "c02" ? "航线" : "销量" } } };
    const option = chartOption(config);
    const axis = code === "c02" ? option.xAxis : option.yAxis;
    expect(axis.name).toBe("销量（客段）");
    expect(axis.axisLabel.formatter(2000)).toBe("2000");
    const item = { value: 1517, name: "甲" };
    if (code !== "t01")
      expect(option.series.at(-1).label.formatter(item)).toBe("1517");
    expect(option.tooltip.formatter([item])).toContain("客段");
    if (code === "c01" || code === "c02")
      expect(chartData(config).rows[0][1]).toBe("1517 客段");
  }
  for (const unit of ["万客段", "千", "日", "%", "元/客段"]) {
    const option = chartOption({ code: "c01", data, presentation: { units: [unit] } });
    expect(option.yAxis.axisLabel.formatter(2)).toBe("2");
    expect(option.yAxis.name).toBe(`数值（${unit}）`);
  }
});

// @wu-test type=regression | scope=计量单位与展示格式 | protects=已带单位的标题重复追加括号、横纵轴错用单位、覆盖自定义短后缀
it("deduplicates existing units and respects independent axis and label formats", () => {
  for (const title of ["收入（万元）", "收入 (万元)"]) {
    const option = chartOption({
      code: "c01", data: { categories: ["一月"], values: [2] },
      presentation: { axisLabels: { x: "月份", y: title }, units: ["万元"] },
      echarts: { yAxis: { axisLabel: { formatter: "{value}万" } }, series: [{ label: { formatter: "{c}" } }] },
    });
    expect(option.xAxis.name).toBe("月份");
    expect(option.yAxis.name).toBe(title);
    expect(option.yAxis.axisLabel.formatter).toBe("{value}万");
    expect(option.series[0].label.formatter).toBe("{c}");
  }
  const scatter = chartOption({
    code: "r02", data: { clusters: [[1, 2, 3, "甲"]] },
    presentation: { axisLabels: { x: "里程", y: "单价" }, units: ["公里", "元/人"] },
  });
  expect(scatter.xAxis.name).toBe("里程（公里）");
  expect(scatter.yAxis.name).toBe("单价（元/人）");
});

// @wu-test type=regression | scope=动态分组柱状图单位 | protects=横向图把单位加到类别轴或渲染刻度时清空原指标单位
it("labels the dynamic value axis without changing the metric", () => {
  for (const orientation of ["horizontal", "vertical"]) {
    const config = { code: "c03", encoding: { orientation },
      data: { records: [{ category: "甲", series: "本期", values: { value: 125 } }] } };
    const metric = { label: "重量", unit: "千克", aggregation: "sum" };
    const document = { manifest: {
      components: { a: { config, binding: { measures: { value: "weight" } } } },
      metrics: { weight: metric },
    } } as unknown as import("./types").Document;
    const option = chartOption(config, "month", { document, id: "a" });
    const axis = orientation === "horizontal" ? option.xAxis : option.yAxis;
    expect(axis.name).toBe("重量（千克）");
    expect(axis.axisLabel.formatter(125)).toBe("125");
    expect(metric.unit).toBe("千克");
  }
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
    const fitted = adaptOption(option, width, height);
    chart.setOption({ ...fitted, animation: false });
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

// @wu-test type=regression | scope=小卡片雷达图 | protects=顶部维度与图例重叠或底部维度超出画布
test("radar indicator names clear the legend and fit the compact canvas", () => {
  const indicators = Array.from({ length: 14 }, (_, i) => ({ name: "指标" + i }));
  const seriesLabels = ["当期实测", "行业基准"];
  const seriesData = seriesLabels.map((name, i) => ({ name, value: indicators.map(() => 80 + i) }));
  const text = renderText(chartOption({
    code: "r05", data: { indicators, seriesData },
    presentation: { seriesLabels, domains: { value: [0, 100] } },
  }), 288, 160);
  const legend = text("当期实测");
  expect(text("指标0").y).toBeGreaterThan(legend.y + legend.height);
  const bottom = text("指标7");
  expect(bottom.y + bottom.height).toBeLessThanOrEqual(160);
});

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

// @wu-test type=behavior | scope=预设图表自适应字号 | protects=刻度超出 11–15 px或条形厚度上限随画布比例改变
test("scales ranking text within role limits independently of bar width", () => {
  const config = { code: "c02", data: { categories: ["甲地营业部（驻地示例城市一）"], values: [12] } };
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const [width, height, compact, tick, value] of [
      [280, 160, true, 11, 10],
      [640, 304, true, 13, 11],
      [1440, 560, true, 15, 14],
      [1440, 640, false, 15, 14],
    ] as const) {
      const option = adaptOption(chartOption(config, "month"), width, height, compact);
      expect(option.yAxis.axisLabel.fontSize).toBe(tick);
      expect(option.series[0].label.fontSize).toBe(value);
      expect(option.series[0].barMaxWidth).toBe(32);
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=behavior | scope=仪表图自适应字号 | protects=仪表数值随容器缩放时低于下限或超出上限
test("bounds gauge detail sizes in compact and expanded charts", () => {
  const config = { code: "m04", data: { rate: 75 } };
  const compact = adaptOption(chartOption(config), 280, 160, true);
  const expanded = adaptOption(chartOption(config), 1440, 640);
  expect(compact.series[0].detail.fontSize).toBe(24);
  expect(expanded.series[0].detail.fontSize).toBe(36);
});

function rankingOption(echarts: Config = {}) {
  const categories = Array.from({ length: 20 }, (_, i) => "AAA=" + String(i + 1).padStart(3, "0"));
  const values = categories.map((_, i) => 6000 - i * 250);
  return chartOption({
    code: "c02", data: { categories, values }, echarts,
    presentation: { units: ["客段"], axisLabels: { x: "企业销量", y: "融合航线" } },
  });
}

// @wu-test type=regression | scope=c02 排名图实际渲染 | protects=小卡片刻度缩至 11 px 后未按预估高度分配首屏、条形重叠或末项不可见
test("fits ranking bars and labels to the canvas and keeps the last category reachable", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const source = rankingOption();
  try {
    for (const [width, height, count] of [[836, 304, 13], [836, 260, 11], [360, 304, 14], [836, 384, 17], [1440, 640, 20]]) {
      const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
      try {
        const option = adaptOption(source, width, height, width < 1400);
        chart.setOption(option);
        const model = (chart as any).getModel();
        const rect = model.getComponent("grid").coordinateSystem.getRect();
        const bars = model.getSeriesByIndex(0).getData();
        expect(rect.height).toBeGreaterThan(height * 0.6);
        expect(bars.count()).toBe(count);
        expect(rect.height / count - bars.getItemLayout(0).height).toBeGreaterThan(4);
        const svg = chart.renderToSVGString();
        expect(svg.match(/客段/g)).toHaveLength(1);
        expect(svg).toContain("企业销量（客段）");
        expect(svg.match(/text-anchor="start"[^>]*>\d+<\/text>/g)).toHaveLength(count);
        // Dense rows may skip ticks without reducing the number of bars.
        const ticks = svg.match(/AAA=/g)?.length ?? 0;
        expect(ticks).toBeGreaterThanOrEqual(Math.ceil(count / 2));
        expect(ticks).toBeLessThanOrEqual(count);
        if (count < 20) {
          chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 20 - count, endValue: 19 });
          expect(model.getSeriesByIndex(0).getData().getRawIndex(count - 1)).toBe(19);
        } else {
          expect(option.dataZoom).toHaveLength(0);
        }
      } finally {
        chart.dispose();
      }
    }
    expect(source.yAxis.data).toHaveLength(20);
    expect(source.grid.bottom).toBeUndefined();
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=behavior | scope=柱图边距和缩放配置 | protects=自适应覆盖显式边距、缩放范围或动态分组的可见数量
test("respects authored grid sides, zoom windows and dynamic category counts", () => {
  const source = rankingOption({
    grid: { right: 96, bottom: 48 },
    dataZoom: [{ endValue: 5 }, { endValue: 5 }],
    series: [{ label: { show: false } }],
  });
  const fitted = adaptOption(source, 360, 260, true);
  expect(fitted.grid.right).toBe(96);
  expect(fitted.grid.bottom).toBe(48);
  expect(fitted.dataZoom[1].endValue).toBe(5);
  const config = {
    code: "c03", encoding: { orientation: "horizontal", visibleCount: 2 },
    data: { records: ["甲", "乙", "丙"].map(category => ({ category, series: "销量", values: { value: 1 } })) },
  };
  const document = { manifest: {
    components: { sales: { config, binding: { measures: { value: "amount" } } } },
    metrics: { amount: { aggregation: "sum" } },
  } } as unknown as Document;
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const option = adaptOption(chartOption(config, "month", { document, id: "sales" }), 836, 304, true);
    expect(option.dataZoom[0].endValue).toBe(1);
    expect(option.grid.right).toBeGreaterThanOrEqual(20);
    expect(option.grid.bottom).toBe(4);
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=小卡片分组柱状图数值轴 | protects=三个分类可完整展示时仍出现滑条或六位数刻度丢失端点
test("retains readable value bounds on a short grouped chart and restores density on resize", () => {
  const source = chartOption({
    code: "c03",
    data: {
      clusters: ["2026-11-01", "2026-11-02", "2026-11-03"],
      budget: [81000, 95000, 97000],
      actual: [88560, 100142, 110000],
    },
    presentation: {
      axisLabels: { x: "航班日", y: "销量" },
      seriesLabels: ["同期", "本期"], units: ["客段", "客段"],
    },
  });
  const text = renderText(source, 288, 160);
  const low = text("0"), high = text("120000");
  expect(low.y - (high.y + high.height)).toBeGreaterThan(4);
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const small = adaptOption(source, 288, 160, true);
    const large = adaptOption(source, 836, 304, true);
    expect(small.dataZoom).toHaveLength(0);
    expect(small.yAxis.splitNumber).toBeLessThan(large.yAxis.splitNumber);
    expect(small.yAxis.axisLabel.fontSize).toBeLessThan(large.yAxis.axisLabel.fontSize);
    expect(large.yAxis.axisLabel.showMaxLabel).toBeUndefined();
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=behavior | scope=自适应文字下限与指定轴间隔 | protects=刻度超出 11–15 px、双轴刻度大于图例和轴标题或指定间隔被改写
test("clamps preset text sizes without breaking the hierarchy or changing explicit intervals", () => {
  const option = adaptOption({
    grid: { top: 4, bottom: 4, left: 4, right: 4 },
    xAxis: { type: "category", axisLabel: { fontSize: 7 }, nameTextStyle: { fontSize: 8 } },
    yAxis: { type: "value", interval: 5, axisLabel: { fontSize: 16 } },
    legend: { textStyle: { fontSize: 8 }, type: "scroll" },
    series: [{ type: "bar", label: { show: true, fontSize: 9 } }],
  }, 288, 160, true);
  expect(option.xAxis.axisLabel.fontSize).toBe(11);
  expect(option.xAxis.nameTextStyle.fontSize).toBe(15);
  expect(option.yAxis.axisLabel.fontSize).toBe(15);
  expect(option.yAxis.axisLabel.hideOverlap).toBe(true);
  expect(option.yAxis.interval).toBe(5);
  expect(option.yAxis.splitNumber).toBeUndefined();
  expect(option.legend.textStyle.fontSize).toBe(15);
  expect(option.series[0].label.fontSize).toBe(10);
});

// @wu-test type=regression | scope=统一图表字号和配置覆盖 | protects=标线、提示框和图例分页文字超出各自字号范围或改写原始配置
test("uses one type scale for chart labels, annotations and legends while respecting overrides", () => {
  const source = {
    tooltip: {},
    legend: { type: "scroll", textStyle: { fontSize: 80 } },
    series: [{ type: "line", label: { fontSize: 12 }, markLine: { data: [{ label: {} }] } }],
  };
  for (const [w, h, label, legend, tooltip] of [[1440, 160, 10, 12, 12], [640, 304, 11, 13, 13], [1600, 900, 14, 15, 15]]) {
    const option = adaptOption(source, w, h);
    expect(option.series[0].label.fontSize).toBe(12);
    expect(option.series[0].markLine.data[0].label.fontSize).toBe(label);
    expect(option.legend.pageTextStyle.fontSize).toBe(legend);
    expect(option.legend.textStyle.fontSize).toBe(15);
    expect(option.tooltip.textStyle.fontSize).toBe(tooltip);
  }
  expect(source.series[0].markLine.data[0].label).toEqual({});
});

// @wu-test type=regression | scope=图内字号顺序 | protects=多轴、手动字号或缺少图例时数值大于刻度、图例大于轴标题
test("orders labels, ticks, legends and axis titles across sizes and overrides", () => {
  for (const [width, height] of [[288, 160], [640, 304], [1600, 900]]) {
    for (const legend of [undefined, { type: "scroll", textStyle: { fontSize: 16 } }]) {
      const fitted = adaptOption({
        xAxis: { type: "category", axisLabel: { fontSize: 12 } },
        yAxis: [{ type: "value", axisLabel: { fontSize: 15 } }, { type: "value" }],
        legend,
        series: [{ type: "bar", label: { fontSize: 14 }, data: [{ value: 1, label: { fontSize: 18 } }] }],
      }, width, height);
      const axes = [fitted.xAxis, ...fitted.yAxis];
      const ticks = axes.map(axis => axis.axisLabel.fontSize);
      const title = Math.min(...axes.map(axis => axis.nameTextStyle.fontSize));
      expect(fitted.series[0].label.fontSize).toBeLessThanOrEqual(Math.min(...ticks));
      expect(fitted.series[0].data[0].label.fontSize).toBeLessThanOrEqual(Math.min(...ticks));
      const upper = fitted.legend?.textStyle.fontSize ?? title;
      expect(Math.max(...ticks)).toBeLessThanOrEqual(upper);
      expect(upper).toBeLessThanOrEqual(title);
    }
  }
});

// @wu-test type=regression | scope=分类密度与实际几何 | protects=一次提交后混用首屏密度、锁定箱宽、混淆组内与组间距或遗漏尾部分类
test("sizes bars and boxes from estimated category bands on compact and wide cards", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const kind of ["columns", "ranking", "grouped", "rows", "boxes", "stacked"]) {
      const horizontal = kind === "ranking" || kind === "rows";
      const grouped = kind === "grouped" || kind === "rows";
      const lanes = grouped ? 3 : 1;
      const categories = Array.from({ length: 36 }, (_, i) => "日期" + (i + 1));
      const values = categories.map((_, i) => 100 + i);
      const config: Config = {
        code: kind === "boxes" ? "d02" : kind === "ranking" ? "c02" : kind === "columns" ? "c01" : "c03",
        data: { categories, values, boxData: values.map(v => [v - 2, v - 1, v, v + 1, v + 2]) },
      };
      if (config.code === "c03") {
        config.encoding = { orientation: horizontal ? "horizontal" : "vertical", stacked: kind === "stacked" };
        config.data.records = categories.flatMap((category, i) =>
          ["甲", "乙", "丙"].map(series => ({ category, series, values: { value: values[i] } })));
      }
      const document = { manifest: {
        components: { sales: { config, binding: { measures: { value: "sales" } } } },
        metrics: { sales: { label: "销量", aggregation: "sum" } },
      } } as unknown as Document;
      const source = chartOption(config, "month", { document, id: "sales" });
      const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 288, height: 160 });
      try {
        for (const [width, height] of [[288, 160], [1128, 384], [540, 208]]) {
          chart.resize({ width, height });
          const option = adaptOption(source, width, height, true);
          chart.setOption(option, { replaceMerge: ["dataZoom", "series", "grid", "xAxis", "yAxis"] });
          const model = (chart as any).getModel();
          const rect = model.getComponent("grid").coordinateSystem.getRect();
          const data = model.getSeriesByIndex(0).getData();
          const zoom = option.dataZoom;
          expect(zoom.filter((z: Config) => z.type === "slider"), kind).toHaveLength(data.count() < 36 ? 1 : 0);
          for (const z of zoom) {
            expect(z[horizontal ? "yAxisIndex" : "xAxisIndex"]).toBe(0);
            expect(z[horizontal ? "xAxisIndex" : "yAxisIndex"]).toBeUndefined();
          }
          const span = horizontal ? rect.height : rect.width;
          const occupied = lanes + 0.15 * (lanes - 1);
          const minBody = kind === "boxes" ? 20 : horizontal ? (grouped ? 8 : 12) : (grouped ? 10 : 16);
          const minimum = minBody * occupied / 0.72;
          expect(data.count(), kind).toBe(Math.max(1, Math.min(36, Math.floor(span / minimum))));
          const first = data.getItemLayout(0);
          const thickness = kind === "boxes" ? Math.abs(first.ends[0][0] - first.ends[1][0])
            : horizontal ? first.height : first.width;
          if (kind === "boxes") {
            expect(option.series[0].boxWidth).toEqual([0, 64]);
            expect(thickness).toBeGreaterThan(0);
            expect(thickness).toBeLessThanOrEqual(Math.min(64, span / data.count()));
          } else {
            expect(thickness, kind).toBeCloseTo(Math.min(horizontal ? 32 : 64, span / data.count() * 0.72 / occupied), 1);
          }
          if (grouped) {
            const second = model.getSeriesByIndex(1).getData().getItemLayout(0);
            const dim = horizontal ? "y" : "x";
            expect(Math.abs(second[dim] - first[dim])).toBeCloseTo(thickness * 1.15);
          }
          chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 36 - data.count(), endValue: 35 });
          const tail = model.getSeriesByIndex(0).getData();
          expect(tail.getRawIndex(tail.count() - 1)).toBe(35);
        }
      } finally {
        chart.dispose();
      }
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=分类轴长日期与缩放 | protects=首屏未直接生成、末项被强制显示、缩放期间重复 setOption 导致窗口重置或日期偏离柱体
test("centers dates and truncated labels over their category coordinates after zoom", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const width = 388, height = 304;
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    for (const suffix of ["", " 国内出发航班每日销量与同期预算对比"]) {
      const categories = Array.from({ length: 30 }, (_, i) => "2026-11-" + String(i + 1).padStart(2, "0") + suffix);
      const source = chartOption({ code: "c01", data: { categories, values: categories.map((_, i) => i + 1) } });
      const fitted = adaptOption(source, width, height);
      chart.setOption({ ...fitted, animation: false }, { notMerge: true });
      expect(fitted.xAxis.axisLabel.interval).toBe("auto");
      expect(fitted.xAxis.axisLabel.showMinLabel).toBe(true);
      expect(fitted.xAxis.axisLabel.showMaxLabel).toBeNull();
      const setOption = spyOn(chart, "setOption");
      for (const [start, end] of [[1, 10], [2, 11], [4, 8], [0, 29], [21, 29]]) {
        chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, start: start / 29 * 100, end: end / 29 * 100 });
        expect(setOption).not.toHaveBeenCalled();
        chart.renderToSVGString();
        const bars = (chart as any).getModel().getSeriesByIndex(0).getData();
        const seen: number[] = [];
        expect(bars.getRawIndex(0)).toBe(start);
        expect(bars.count()).toBe(end - start + 1);
        for (const el of chart.getZr().storage.getDisplayList()) {
          if (el.type !== "tspan" || el.invisible || el.ignore) continue;
          const text = (el as any).style.text;
          if (!text.startsWith("2026-11-")) continue;
          const index = Number(text.slice(8, 10)) - 1;
          const bar = bars.getItemLayout(bars.indexOfRawIndex(index));
          const bounds = el.getBoundingRect().clone();
          if (el.transform) bounds.applyTransform(el.transform);
          expect(bounds.x + bounds.width / 2).toBeCloseTo(bar.x + bar.width / 2, 1);
          expect(bounds.x).toBeGreaterThanOrEqual(0);
          expect(bounds.x + bounds.width, text + " " + start + "-" + end).toBeLessThanOrEqual(width);
          expect(text.endsWith("…")).toBe(Boolean(suffix));
          seen.push(index);
        }
        // ECharts may skip all but the first tick for an exceptionally long category.
        expect(seen.length).toBeGreaterThanOrEqual(suffix ? 1 : 2);
        expect(seen[0]).toBe(bars.getRawIndex(0));
      }
      setOption.mockRestore();
    }
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=看板箱线图原生箱宽 | protects=首屏直接渲染后缩放至少量分类时仍被首屏箱宽限制、超过 64 px 或覆盖指定箱宽
test("lets ECharts widen boxes on zoom and preserves explicit box widths", () => {
  const categories = Array.from({ length: 36 }, (_, i) => String(i + 1));
  const data = { categories, boxData: categories.map(() => [210, 300, 400, 500, 600]) };
  const width = 540, height = 208;
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    const option = adaptOption(chartOption({ code: "d02", data }), width, height, true);
    chart.setOption(option);
    const boxWidth = () => {
      const { ends } = (chart as any).getModel().getSeriesByIndex(0).getData().getItemLayout(0);
      return Math.abs(ends[0][0] - ends[1][0]);
    };
    const initial = boxWidth();
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 0, endValue: 2 });
    expect(boxWidth()).toBeGreaterThan(initial);
    expect(boxWidth()).toBeCloseTo(64);
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 0, endValue: 35 });
    expect(boxWidth()).toBeLessThan(initial);
    const custom = chartOption({ code: "d02", data, echarts: { series: [{ boxWidth: [5, 40] }] } });
    expect(adaptOption(custom, width, height, true).series[0].boxWidth).toEqual([5, 40]);
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=竖向首屏预估 | protects=忽略格式化刻度、标题、隐藏轴或双轴宽度，导致不同图表均固定扣减 72 px
test("accounts for formatted values, axis titles and visible secondary axes before rendering", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const categories = Array.from({ length: 50 }, (_, i) => String(i));
    const data = { categories, values: categories.map((_, i) => i + 1) };
    const count = (axis: Config, right?: Config) => {
      const first = { type: "value", name: "量", ...axis };
      const yAxis = right ? [first, { type: "value", ...right }] : first;
      const option = adaptOption(chartOption({ code: "c01", data, echarts: { yAxis } }), 540, 208);
      return option.dataZoom[0].endValue + 1;
    };
    const plain = count({});
    expect(count({ axisLabel: { formatter: "{value},000,000,000" } })).toBeLessThan(plain);
    expect(count({ name: "长途航线的日均客运量（万人次）" })).toBeLessThan(plain);
    expect(count({}, { max: 1000000000 })).toBeLessThan(plain);
    expect(count({}, { max: 1000000000, show: false })).toBe(plain);
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=预渲染堆叠取值 | protects=同类别正负值互相抵消、跨类别累计或错用单根柱的极值估算刻度
test("samples positive and negative stack totals per category before calling ECharts", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const samples = new Set<number>();
    const config = {
      code: "c03", encoding: { orientation: "vertical", stacked: true },
      data: { records: [[60, 55, -100], [-40, -70, 30]].flatMap((row, i) =>
        row.map((value, j) => ({ category: String(i), series: String(j), values: { value } }))) },
      echarts: { yAxis: { axisLabel: { formatter: (value: number) => { samples.add(value); return String(value); } } } },
    };
    const document = { manifest: {
      components: { sales: { config, binding: { measures: { value: "sales" } } } },
      metrics: { sales: { label: "销量", aggregation: "sum" } },
    } } as unknown as Document;
    const source = chartOption(config, "month", { document, id: "sales" });
    adaptOption(source, 540, 208);
    expect([...samples].sort((a, b) => a - b)).toEqual([-110, 0, 115]);
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=c02 外侧标签测量 | protects=大量整数逐条测宽或遗漏负号、长小数及自定义格式
test("measures integer extremes and preserves variable-width labels", () => {
  const source = rankingOption();
  const series = source.series[0];
  const values = Array.from({ length: 5000 }, (_, i) => i);
  series.data = [...values, -12, -98765, 0.123456789];
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const rect = spyOn(echarts.format, "getTextRect");
  try {
    const layout = adaptOption(source, 640);
    expect(rect.mock.calls.map(call => call[0]).sort()).toEqual(["-98765", "0.123456789", "4999"]);
    series.label.formatter = ({ value }: Config) => String(value);
    expect(adaptOption(source, 640).grid.right).toBe(layout.grid.right);
    series.label.formatter = ({ dataIndex }: Config) => dataIndex === 1 ? "特别长的自定义数值标签" : "1";
    expect(adaptOption(source, 640).grid.right).toBeGreaterThan(layout.grid.right);
  } finally {
    rect.mockRestore();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=自适应配置复制 | protects=重复适配污染原始样式、标记或节点坐标以及递归复制只读业务数据
test("shares read-only data and isolates layout writes across sizes", () => {
  function freeze(value: any) {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  const record = { values: { sales: 10 } };
  const item = { value: 10, record };
  const labeled = { ...item, label: { fontSize: 30 } };
  const source = {
    xAxis: [{ type: "category", data: ["A"], axisLabel: { show: false } }], yAxis: { type: "value" },
    series: [
      { type: "line", lineStyle: { width: 4 }, data: [item] },
      { type: "bar", data: [item, labeled], markPoint: { label: {}, data: [labeled] } },
      { type: "graph", layout: "none", data: [{ x: 10, record }] },
    ],
  };
  freeze(source);
  const small = adaptOption(source, 280, 160);
  const large = adaptOption(source, 1120, 640);
  const [line, bar, graph] = small.series;
  expect(small.xAxis[0].data).toBe(source.xAxis[0].data);
  expect(line.data).toBe(source.series[0].data);
  expect(line.lineStyle.width).toBe(2);
  expect(large.series[0].lineStyle.width).toBe(8);
  expect(bar.data[0]).toBe(item);
  for (const entry of [bar.data[1], bar.markPoint.data[0]]) {
    expect(entry).not.toBe(labeled);
    expect(entry.record).toBe(record);
    expect(entry.label.fontSize).toBe(11);
  }
  expect(graph.data[0].x).toBe(0);
  expect(graph.data[0].record).toBe(record);
});

// @wu-test type=regression | scope=预设图表字重 | protects=各图表单独加粗刻度或标签、缩放改变字重或覆盖用户指定字重
test("uses role-based weights across presets and preserves local overrides", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const config of Object.values(definitions)) {
      const source = chartOption(config);
      for (const width of [320, 1120]) {
        const option = adaptOption(source, width, width / 2);
        for (const axis of [option.xAxis, option.yAxis].flat().filter(Boolean)) {
          expect(axis.axisLabel.fontWeight).toBe(400);
          expect(axis.nameTextStyle.fontWeight).toBe(500);
        }
        for (const legend of [option.legend].flat().filter(Boolean))
          expect(legend.textStyle.fontWeight).toBe(400);
        for (const radar of [option.radar].flat().filter(Boolean))
          expect(radar.axisName.fontWeight).toBe(400);
        for (const series of option.series) {
          if (series.type === "gauge") expect(series.detail.fontWeight).toBe(600);
          for (const target of [series, series.markLine, series.markPoint, series.markArea]) {
            if (target?.label) expect(target.label.fontWeight).toBe(400);
            for (const item of target?.data ?? [])
              if (item?.label) expect(item.label.fontWeight).toBe(400);
          }
        }
      }
    }
    const custom = rankingOption({
      yAxis: { axisLabel: { fontWeight: 600 } },
      series: [{ label: { fontWeight: "bold" } }],
    });
    const fitted = adaptOption(custom, 640);
    expect(fitted.yAxis.axisLabel.fontWeight).toBe(600);
    expect(fitted.series[0].label.fontWeight).toBe("bold");
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=折线刻度、标记及数值 | protects=多线默认显示数值、混合图误计柱体或覆盖显式标签配置
test("defaults labels to single-line charts while retaining automatic ticks and symbols", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const config of Object.values(definitions)) {
      const source = chartOption(config);
      const fitted = adaptOption(source, 320, 224);
      const single = fitted.series.filter((s: Config) => s.type === "line").length === 1;
      for (const series of fitted.series) {
        expect(series.showAllSymbol, config.code).toBe(series.type === "line" ? "auto" : undefined);
        if (series.type !== "line") continue;
        expect(fitted.xAxis.axisTick).toMatchObject({ show: true, interval: "auto" });
        expect(series.showSymbol).toBe(true);
        expect(series.label.show, config.code).toBe(single);
        expect(series.label.fontSize).toBeGreaterThanOrEqual(10);
        if (single) expect(series.labelLayout.hideOverlap).toBe(true);
      }
    }
    const line = { type: "line", label: { formatter: "{c}%" } };
    const layout = () => ({ hideOverlap: false });
    for (const width of [320, 1128]) {
      const mixed = adaptOption({ series: [{ type: "bar" }, line] }, width);
      expect(mixed.series[1].label).toMatchObject({ show: true, formatter: "{c}%" });
      expect(mixed.series[1].labelLayout.hideOverlap).toBe(true);
      const disabled = adaptOption({ series: { type: "line", label: { show: false } } }, width);
      expect(disabled.series.label.show).toBe(false);
      const enabled = { type: "line", label: { show: true } };
      const { series } = adaptOption({ series: [
        line, enabled, { ...enabled, labelLayout: layout }, { ...enabled, labelLayout: { hideOverlap: false } },
      ] }, width);
      expect(series[0].label.show).toBe(false);
      expect(series[1].label.show).toBe(true);
      expect(series[1].labelLayout.hideOverlap).toBe(true);
      expect(series[2].labelLayout).toBe(layout);
      expect(series[3].labelLayout.hideOverlap).toBe(false);
      expect(line.label).toEqual({ formatter: "{c}%" });
    }
    for (const showAllSymbol of [true, false]) {
      const source = {
        xAxis: { type: "category", axisTick: { show: false, interval: 2 } },
        series: { type: "line", showAllSymbol, showSymbol: false },
      };
      expect(adaptOption(source, 640).xAxis.axisTick).toEqual(source.xAxis.axisTick);
      expect(adaptOption(source, 640).series).toMatchObject(source.series);
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=横向分类轴零点定位 | protects=龙卷风图纵轴标题偏离左上角、类别倒序或默认设置覆盖显式 onZero
test("keeps horizontal category axes at the grid edge across zero", () => {
  const source = chartOption({
    code: "fn03", data: { variables: ["甲", "乙"], negative: [-20, -10], positive: [20, 10] },
    presentation: { axisLabels: { x: "利润变化" }, units: ["万元"] },
  });
  for (const [width, height] of [[288, 160], [540, 208]]) {
    const text = renderText(source, width, height);
    const category = text("变量"), value = text("利润变化（万元）");
    expect(category.x + category.width).toBeLessThan(value.x);
    expect(category.y).toBeGreaterThanOrEqual(0);
    expect(category.y + category.height).toBeLessThan(text("乙").y);
    expect(text("乙").y).toBeLessThan(text("甲").y);
  }
  expect(source.yAxis.axisLine.onZero).toBeUndefined();
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const code of ["fn03", "c04"]) {
      const option = chartOption(Object.values(definitions).find(item => item.code === code)!);
      expect(adaptOption(option, 640).yAxis.axisLine).toEqual({ ...option.yAxis.axisLine, onZero: false });
    }
    const custom = rankingOption({ yAxis: { axisLine: { onZero: true } } });
    expect(adaptOption(custom, 640).yAxis.axisLine.onZero).toBe(true);
    const matrix = { xAxis: { type: "category" }, yAxis: { type: "category" } };
    expect(adaptOption(matrix, 640).yAxis.axisLine).toBeUndefined();
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=k02 百分比堆叠横轴 | protects=四段刻度取整后上限变成 120% 或隐藏 100% 端点
test("keeps the percentage axis at 100% when ECharts rounds tick intervals", () => {
  const hubs = Array.from({ length: 36 }, (_, i) => "基地" + (i + 1));
  const source = chartOption({
    code: "k02",
    data: { hubs, appDirect: hubs.map(() => 52), corpDirect: hubs.map(() => 15), ota: hubs.map(() => 33) },
  });
  for (const [width, height] of [[288, 160], [388, 304], [540, 208], [1128, 384]]) {
    const text = renderText(source, width, height);
    expect(text("100%").x).toBeGreaterThan(text("0%").x);
  }
});

// @wu-test type=regression | scope=全局数据标签 | protects=大画布未启用原生避让、2 px 白色描边污染刻度或覆盖显式标签样式
test("outlines data labels and enables native collision handling at every size", () => {
  const source = {
    yAxis: { type: "value" },
    series: [
      { type: "scatter", label: { show: true } },
      { type: "bar", label: { show: false, textBorderWidth: 0, textBorderColor: "red" }, labelLayout: { hideOverlap: false } },
    ],
  };
  for (const width of [288, 1128]) {
    const option = adaptOption(source, width);
    expect(option.series[0].label).toMatchObject({ show: true, textBorderColor: "#fff", textBorderWidth: 2 });
    expect(option.series[0].labelLayout.hideOverlap).toBe(true);
    expect(option.yAxis.axisLabel.textBorderWidth).toBeUndefined();
    expect(option.series[1]).toMatchObject(source.series[1]);
  }
});

// @wu-test type=regression | scope=特殊对比图和直方图分类布局 | protects=相邻类别重叠、目标柱误分组、直方图丢失 1 px 柱间距或蝴蝶图两侧缩放不同步
test("fits special category charts and scrolls all series to the same last item", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    const categories = Array.from({ length: 36 }, (_, i) => "基地" + (i + 1));
    const values = categories.map((_, i) => 50 + i);
    const data = {
      categories, hubs: categories, clusters: categories, brackets: categories,
      scores: values, offSeason: values, peakSeason: values.map(v => v + 10),
      domestic: values, intl: values, base2024: values, curr2025: values, counts: values,
    };
    for (const code of ["c05", "c06", "c07", "c08", "d01"]) {
      const horizontal = ["c05", "c06", "c08"].includes(code);
      const source = chartOption({ code, data });
      const option = adaptOption(source, 288, 160, true);
      const axis = horizontal ? "yAxis" : "xAxis";
      expect(option.dataZoom.filter((z: Config) => z.type === "slider")).toHaveLength(1);
      for (const zoom of option.dataZoom) expect(zoom[axis + "Index"]).toEqual(code === "c08" ? [0, 1] : 0);
      const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 288, height: 160 });
      try {
        chart.setOption(option);
        const model = (chart as any).getModel();
        const count = model.getSeriesByIndex(0).getData().count();
        expect(count).toBeLessThan(36);
        const band = model.getComponent(axis).axis.getBandWidth();
        const layout = (i: number) => model.getSeriesByIndex(i).getData().getItemLayout(0);
        for (const [i, item] of option.series.entries()) {
          const size = item.type === "scatter" ? item.symbolSize : layout(i)[horizontal ? "height" : "width"];
          expect(size).toBeLessThanOrEqual(band + 0.01);
          if (item.type === "scatter") {
            expect(size).toBeGreaterThanOrEqual(12);
            expect(size).toBeLessThanOrEqual(18);
          }
        }
        if (code === "c07") expect(layout(1).width / layout(0).width).toBeCloseTo(16 / 26);
        if (code === "d01") expect(layout(0).width).toBeCloseTo(band - 1);
        chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 36 - count, endValue: 35 });
        for (const item of model.getSeries()) expect(item.getData().getRawIndex(count - 1)).toBe(35);
        if (code === "c08") expect(layout(0).y).toBeCloseTo(layout(1).y);
      } finally {
        chart.dispose();
      }
      const custom = chartOption({ code, data, echarts: { dataZoom: [] } });
      expect(adaptOption(custom, 288, 160).dataZoom).toEqual([]);
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=图形内部标签与色盘 | protects=K02 浅色段仍用白字、内部标签重复描边或外部标签丢失描边
test("keeps contrasting interior labels unoutlined and external labels outlined", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const code of ["k02", "c08", "fn03", "k05", "f01", "k01", "c02"]) {
      const config = Object.values(definitions).find(item => item.code === code)!;
      const inside = !["k01", "k05", "f01", "c02"].includes(code);
      for (const [index, series] of adaptOption(chartOption(config), 640).series.entries()) {
        expect(series.label.textBorderWidth, code).toBe(inside ? 0 : 2);
        if (inside) expect(series.label.color).toBe(code === "k02" && index === 2 ? "#000000" : "#FFFFFF");
        expect(series.labelLayout.hideOverlap).toBe(true);
      }
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=旭日图与矩形树图 | protects=旭日图小于 12 度的标签未隐藏、内部文字重新描边或白色边框丢失
test("sunburst and treemap labels have no outline while blocks retain borders", () => {
  for (const code of ["k06", "k03"]) {
    const config = Object.values(definitions).find(item => item.code === code)!;
    const [series] = adaptOption(chartOption(config), 640).series;
    expect(series.label.textBorderWidth).toBe(0);
    if (code === "k06") {
      expect(series.label.minAngle).toBe(12);
      expect(series.labelLayout.hideOverlap).toBe(true);
    }
    expect(series.itemStyle).toMatchObject({ borderColor: "#FFF", borderWidth: 2 });
  }
});

// @wu-test type=regression | scope=热力图预设与动态单元格 | protects=格内文字重新描边、误删单元格边框或丢失各预设数值格式
test("heatmaps share borderless labels and retain cell formatting", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const [code, expected] of [["d04", "12.5"], ["r03", "12.50"], ["f03", "12.5%"]]) {
      const config = Object.values(definitions).find(item => item.code === code)!;
      const option = adaptOption(chartOption({ ...config, presentation: {
        domains: { visualMap: [-1, 100] }, units: code === "f03" ? ["%"] : [],
      } }), 640);
      const [series] = option.series;
      expect(option.visualMap).toMatchObject({ min: -1, max: 100 });
      expect(series.type).toBe("heatmap");
      expect(series.itemStyle.borderWidth).toBe(2);
      expect(series.label.textBorderWidth).toBe(0);
      expect(series.label.formatter({ value: [0, 1, 12.5] })).toBe(expected);
      expect(series.labelLayout.hideOverlap).toBe(true);
    }
    const data = [{ value: [0, 0, 1], label: { show: true } }];
    for (const width of [undefined, 1]) {
      const label = width == null ? {} : { textBorderWidth: width };
      const [series] = adaptOption({ series: [{ type: "heatmap", label, data }] }, 640).series;
      expect(series.data[0].label.textBorderWidth).toBe(width ?? 0);
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=热力图格内标签 | protects=未按格宽 5 px 和格高 3 px 预留空间、只检查单个极值、隐藏时丢失提示或缩放后标签无法恢复
test("heatmaps reserve 5 px horizontally and 3 px vertically and restore labels on zoom", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 300, height: 160 });
  try {
    const source = chartOption({
      code: "d04",
      data: { hours: ["A"], days: ["B", "C"], data: [[0, 0, -1], [0, 1, 2]] },
    });
    function draw(width: number, height: number, longValue?: number) {
      const option = adaptOption(source, 300, 160);
      option.grid = { left: 0, top: 0, width, height };
      option.xAxis.show = option.yAxis.show = false;
      option.dataZoom = [{ type: "inside", yAxisIndex: 0 }];
      option.series[0].label.formatter = ({ value }: Config) => value[2] === longValue ? "100%" : "1";
      chart.setOption({ ...option, animation: false }, true);
    }
    function labels() {
      const data = (chart as any).getModel().getSeriesByIndex(0).getData();
      return Array.from({ length: data.count() }, (_, i) => data.getItemGraphicEl(i).getTextContent()).filter(Boolean).length;
    }
    draw(80, 26);
    expect(labels()).toBe(2);
    draw(80, 25);
    expect(labels()).toBe(0);
    expect(source.tooltip.formatter({ value: [0, 0, -1] })).toContain("-1");
    chart.dispatchAction({ type: "dataZoom", startValue: 0, endValue: 0 });
    expect(labels()).toBe(1);
    chart.dispatchAction({ type: "dataZoom", startValue: 0, endValue: 1 });
    expect(labels()).toBe(0);
    const textWidth = echarts.format.getTextRect("100%", "normal 400 10px Arial, PingFang SC, sans-serif").width;
    for (const extreme of [-1, 2]) {
      draw(textWidth + 4, 80, extreme);
      expect(labels()).toBe(0);
      draw(textWidth + 5, 80, extreme);
      expect(labels()).toBe(2);
    }
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=四象限散点和气泡标签 | protects=默认启用位移、改变顶部起点或覆盖显式位移方向
test("P5 labels start above each point and hide overlaps without shifting by default", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  try {
    for (const code of ["r01", "r02"]) {
      const config = Object.values(definitions).find(item => item.code === code)!;
      const [series] = adaptOption(chartOption(config), 640).series;
      expect(series.label.position).toBe("top");
      expect(series.labelLayout.hideOverlap).toBe(true);
      expect(series.labelLayout.moveOverlap).toBeUndefined();
      const echarts = { series: [{ labelLayout: { moveOverlap: "shiftX" } }] };
      expect(chartOption({ ...config, echarts }).series[0].labelLayout.moveOverlap).toBe("shiftX");
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=气泡图及动态分组 | protects=按画布而非绘图区限幅、缩放后直径不更新或颜色分组各自归一化
test("bubbles share a square root scale capped at half the shorter plot side", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 400, height: 200 });
  try {
    function draw(source: Config) {
      const option = adaptOption(source, 400, 200);
      option.grid = { left: 20, right: 20, top: 40, bottom: 40, outerBoundsMode: "none" };
      option.xAxis.show = option.yAxis.show = false;
      chart.setOption({ ...option, animation: false }, true);
    }
    function size(index: number, group = 0) {
      return (chart as any).getModel().getSeriesByIndex(group).getData().getItemVisual(index, "symbolSize");
    }
    const data = { clusters: [[1, 2, 100, "甲"], [2, 3, 25, "乙"], [3, 1, 0, "丙"]] };
    draw(chartOption({ code: "r02", data }));
    expect([size(0), size(1), size(2)]).toEqual([60, 30, 4]);
    chart.resize({ width: 120, height: 400 });
    expect([size(0), size(1), size(2)]).toEqual([40, 20, 4]);
    chart.resize({ width: 46, height: 400 });
    expect([size(0), size(2)]).toEqual([3, 3]);
    chart.resize({ width: 400, height: 200 });
    const config = { code: "r02", encoding: { sizeBy: "count", colorBy: "group" },
      data: { records: data.clusters.map(([x, y, count, category]) =>
        ({ category, values: { x, y, count, group: category } })) } };
    const document = { manifest: { components: { a: { config, binding: { measures: {} } } }, metrics: {} } } as unknown as Document;
    draw(chartOption(config, "month", { document, id: "a" }));
    expect([size(0), size(0, 1), size(0, 2)]).toEqual([60, 30, 4]);
    draw(chartOption({ code: "r02", data, echarts: { series: [{ symbolSize: () => 17 }] } }));
    expect(size(0)).toBe(17);
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=气泡图绘制顺序 | protects=重叠时大气泡遮挡小气泡、更新后层次未刷新或原始索引改变
test("larger bubbles paint first while retaining data indices across updates", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 400, height: 240 });
  try {
    for (const values of [[4, 81, 25], [81, 25, 4]]) {
      const clusters = values.map((value, i) => [1, 1, value, String(i)]);
      const option = chartOption({ code: "r02", data: { clusters } });
      chart.setOption({ ...adaptOption(option, 400, 240), animation: false });
      chart.renderToSVGString();
      const data = (chart as any).getModel().getSeriesByIndex(0).getData();
      const paths = values.map((value, i) => {
        expect(data.getRawDataItem(i)[2]).toBe(value);
        return data.getItemGraphicEl(i).getSymbolPath();
      });
      const order = chart.getZr().storage.getDisplayList().filter(el => paths.includes(el));
      expect(order.map(el => values[paths.indexOf(el)])).toEqual([81, 25, 4]);
    }
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=散点图实际绘图区和密度 | protects=按画布缩放、忽略分组总点数、边框不同步或覆盖手动尺寸
test("scatter size and stroke follow plot bounds and visible group density", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 440, height: 240 });
  try {
    function draw(option: Config) {
      const fitted = adaptOption(option, 440, 240);
      fitted.grid = { left: 20, right: 20, top: 20, bottom: 20, outerBoundsMode: "none" };
      fitted.xAxis.show = fitted.yAxis.show = false;
      chart.setOption({ ...fitted, animation: false }, true);
    }
    function check(size: number, stroke: number, group = 0) {
      const data = (chart as any).getModel().getSeriesByIndex(group).getData();
      expect(data.getItemVisual(0, "symbolSize")).toBeCloseTo(size);
      expect(data.getItemGraphicEl(0).getSymbolPath().style.lineWidth).toBeCloseTo(stroke);
    }
    const scatter = { code: "r01", data: { routes: [[1, 1, "甲"], [2, 2, "乙"]] } };
    draw(chartOption(scatter));
    check(14, 2);
    chart.resize({ width: 440, height: 440 });
    check(14, 2);
    chart.resize({ width: 440, height: 80 });
    check(4, 0.6);
    chart.resize({ width: 440, height: 240 });
    draw(chartOption({ ...scatter, echarts: { series: [{ symbolSize: 9, itemStyle: { borderWidth: 1 } }] } }));
    check(9, 1);
    const records = Array.from({ length: 200 }, (_, i) => ({
      category: String(i), values: { x: i, y: i, group: i % 2 ? "甲" : "乙" },
    }));
    const config = { code: "r02", encoding: { colorBy: "group" }, data: { records } };
    const document = { manifest: { components: { a: { config, binding: { measures: {} } } }, metrics: {} } } as unknown as Document;
    draw(chartOption(config, "month", { document, id: "a" }));
    check(6, 0.9);
    check(6, 0.9, 1);
    chart.dispatchAction({ type: "legendUnSelect", name: "甲" });
    check(Math.sqrt(800) * 0.3, Math.sqrt(800) * 0.045);
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=实心饼图、环形图及动态绑定 | protects=扇区丢失白边、标签回到内部、重复百分比、丢失类别名或未启用原生避让
test("pie and ring labels share outside leaders and show the share once", () => {
  const config = { code: "k01", encoding: {}, data: { records: [{ category: "甲", values: { value: 5 } }] } };
  const document = { manifest: { components: { a: { config, binding: { measures: {} } } }, metrics: {} } } as unknown as Document;
  const options = ["k01", "k05"].map(code => chartOption({
    ...Object.values(definitions).find(item => item.code === code)!, presentation: { units: ["%"] },
  }));
  options.push(chartOption(config, "month", { document, id: "a" }));
  options.forEach((option, i) => {
    const [series] = option.series;
    expect(series.itemStyle).toMatchObject({ borderColor: "#FFFFFF", borderWidth: 1 });
    expect(series.avoidLabelOverlap).toBe(true);
    expect(series.labelLayout.hideOverlap).toBe(true);
    expect(series.labelLine).toMatchObject({ show: true, length: 10, length2: 10 });
    expect(series.label).toMatchObject({ show: true, position: "outside", color: "#17212B" });
    const point = { value: i === 1 ? 25 : 5, percent: 25 };
    expect(series.label.formatter({ ...point, name: "甲" })).toBe("甲 25%");
    expect(series.label.formatter({ ...point, name: "甲 (25%)" })).toBe("甲 (25%)");
  });
});

// @wu-test type=regression | scope=雷达图图例 | protects=系列与第一条线重名导致图例取错色或点击后整组消失
test("radar legends match individual line colors and toggle only the selected polygon", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width: 288, height: 160 });
  try {
    const config = Object.values(definitions).find(item => item.code === "r05")!;
    const seriesLabels = ["当期实测", "行业基准"];
    const option = chartOption({ ...config, presentation: { seriesLabels } });
    chart.setOption({ ...adaptOption(option, 288, 160), animation: false });
    chart.renderToSVGString();
    const legend = (chart as any).getViewOfComponentModel((chart as any).getModel().getComponent("legend"));
    const colors: string[] = [];
    legend.group.traverse((el: Config) => {
      if (el.type === "path") colors.push(el.style.fill);
    });
    const strokes = () => chart.getZr().storage.getDisplayList()
      .filter(el => el.type === "polyline").map(el => (el.style as Config).stroke);
    expect(colors).toHaveLength(2);
    expect(colors).toEqual(strokes());
    chart.dispatchAction({ type: "legendUnSelect", name: seriesLabels[0] });
    chart.renderToSVGString();
    expect(strokes()).toEqual([colors[1]]);
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=关系网络图初始缩放 | protects=密集网络越界、缩放污染原始配置或覆盖手动比例和平移交互
test("force graphs adapt initial zoom to canvas and node count while preserving roam", () => {
  const nodes = Array.from({ length: 24 }, (_, i) => ({ name: String(i) }));
  const config = { code: "r04", data: { nodes, links: [] } };
  const source = chartOption(config);
  for (const [width, height, zoom] of [[288, 160, 0.245], [388, 304, 0.539], [540, 208, 0.343], [1128, 384, 0.702]]) {
    const [series] = adaptOption(source, width, height).series;
    expect(series.zoom).toBeCloseTo(zoom, 2);
    expect(series.roam).toBe(true);
  }
  expect(source.series[0].zoom).toBeUndefined();
  const sparse = chartOption({ ...config, data: { nodes: nodes.slice(0, 5), links: [] } });
  expect(adaptOption(sparse, 388, 304).series[0].zoom).toBe(1);
  const explicit = chartOption({ ...config, echarts: { series: [{ zoom: 1.25 }] } });
  expect(adaptOption(explicit, 288, 160).series[0].zoom).toBe(1.25);
  expect(adaptOption(source, 80, 40).series[0].zoom).toBeGreaterThan(0);
});

// @wu-test type=regression | scope=漏斗图外置标签 | protects=紧凑卡片的阶段标签回到色块内、换行或超出画布
test("funnel labels fit to the right in one line on compact cards", () => {
  const stages = "访问 登录 搜索 筛选 选航班 选舱位 填信息 确认 提交 支付 出票 值机".split(" ")
    .map((name, i) => ({ name, value: Math.round(9800 * 0.83 ** i) }));
  const option = chartOption({ code: "f01", data: { stages } });
  const [series] = option.series;
  expect(series.label.position).toBe("right");
  expect(series.labelLine).toMatchObject({ show: true, length: 8 });
  const text = renderText(option, 288, 160);
  const total = stages.reduce((sum, stage) => sum + stage.value, 0);
  let bottom = 0;
  for (const { name, value } of stages) {
    const percent = Number((100 * value / total).toFixed(2));
    const bounds = text(`${name}  ${value} (${percent}%)`);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(288);
    expect(bounds.y).toBeGreaterThanOrEqual(bottom);
    bottom = bounds.y + bounds.height;
  }
  expect(bottom).toBeLessThanOrEqual(160);
});

// @wu-test type=regression | scope=漏斗图主体高宽比 | protects=宽卡片横向拉伸漏斗或窄卡片挤占外置标签空间
test("funnel stages never span more than the body height", () => {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const source = chartOption(Object.values(definitions).find(item => item.code === "f01")!);
  try {
    for (const [width, height] of [[288, 160], [388, 304], [540, 208], [1128, 384]]) {
      const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
      try {
        const option = adaptOption(source, width, height);
        chart.setOption({ ...option, animation: false });
        const data = (chart as any).getModel().getSeriesByIndex(0).getData();
        const points = Array.from({ length: data.count() }, (_, i) => data.getItemLayout(i).points).flat();
        const span = (axis: number) => {
          const values = points.map(p => p[axis]);
          return Math.max(...values) - Math.min(...values);
        };
        expect(span(1)).toBeCloseTo(height - 16);
        expect(span(0)).toBeCloseTo(Math.min(span(1), width - option.series[0].left - option.series[0].right));
      } finally {
        chart.dispose();
      }
    }
  } finally {
    canvas.mockRestore();
  }
});

// @wu-test type=regression | scope=k02 堆叠分隔 | protects=色盘覆盖 1 px 白色分隔或用户无法显式关闭分隔
test("separates stacked segments with two adjacent half-pixel edges", () => {
  const config = { ...definitions.k02, palette: "PuPk" };
  for (const series of chartOption(config).series)
    expect(series.itemStyle).toMatchObject({ borderColor: "#FFFFFF", borderWidth: 0.5 });
  const echarts = { series: [{ itemStyle: { borderWidth: 0 } }] };
  expect(chartOption({ ...config, echarts }).series[0].itemStyle.borderWidth).toBe(0);
});

// @wu-test type=regression | scope=chartOption 色盘 | protects=预设漏接色盘、连续色阶被主色覆盖、污染默认主题或覆盖显式配色
it("applies five opt-in palettes to every preset and respects native overrides", () => {
  const primary = { RdBu: "#2166AC", BrBG: "#01665E", PuPk: "#8074A8", BuCo: "#466F9D", GnYl: "#48924A" };
  for (const [palette, fill] of Object.entries(primary)) {
    for (const config of Object.values(definitions))
      expect(chartOption({ ...config, palette }).color[0], config.code).toBe(fill);
  }
  expect(chartOption({ ...definitions.r03, palette: "GnYl" }).visualMap.inRange.color).toEqual(
    ["#EFF6EF", "#BCE1C4", "#88D180", "#54A057", "#1B7469"],
  );
  expect(chartOption(definitions.c01).series[0].itemStyle.color).toBe("#123B5D");
  expect(() => chartOption({ ...definitions.c01, palette: "blueorange" })).toThrow();
  const echarts = { series: [{ itemStyle: { color: "#abcdef" } }] };
  expect(chartOption({ ...definitions.c01, palette: "BrBG", echarts }).series[0].itemStyle.color).toBe("#abcdef");
  expect(chartOption({ renderer: "echarts", palette: "GnYl", echarts }).color[0]).toBe(primary.GnYl);
});

// @wu-test type=regression | scope=语义色与动态编码 | protects=正负反转、热力图丢失零点或分类指定颜色被覆盖
it("keeps semantic colors and explicit category colors", () => {
  const bars = chartOption({ ...definitions.c04, palette: "RdBu" }).series[0].data;
  expect(bars.map((x: any) => x.itemStyle.color)).toEqual(
    definitions.c04.data.deviations.map(v => v >= 0 ? "#D6604D" : "#4393C3"),
  );
  const matrix = chartOption({ ...definitions.r03, palette: "RdBu", presentation: { domains: { visualMap: [-1, 1] } } });
  expect(matrix.visualMap.inRange.color[5]).toBe("#F7F7F7");
  const config = { code: "k01", palette: "PuPk", encoding: { colors: { 乙: "#abcdef" } },
    data: { records: ["甲", "乙"].map(category => ({ category, values: { value: 1 } })) } };
  const document = { manifest: {
    components: { a: { config, binding: { measures: { value: "amount" } } } }, metrics: {},
  } } as unknown as import("./types").Document;
  const pie = chartOption(config, "month", { document, id: "a" });
  expect(pie.series[0].data.map((x: any) => x.itemStyle.color)).toEqual(["#8074A8", "#abcdef"]);
});

// @wu-test type=regression | scope=六套分类色 | protects=保存的分类顺序丢失、RdBu 预警色移位或重复取色
it("preserves the twelve swatches and the saved warning position", () => {
  for (const [palette, warning, position] of [
    [undefined, "#A4453C", 5], ["RdBu", "#B2182B", 8], ["BrBG", "#8C510A", 8],
    ["PuPk", "#C799BC", 8], ["BuCo", "#C8133B", 10], ["GnYl", "#EF8A0C", 2],
  ] as const) {
    const option = chartOption({ ...definitions.k01, palette });
    expect(option.color[position - 1]).toBe(warning);
    expect(new Set(option.color).size).toBe(12);
    expect(option.color).toHaveLength(12);
  }
});

// @wu-test type=regression | scope=K02 分类配色 | protects=堆叠条形图忽略色盘前三个分类色或恢复固定语义顺序
it("uses the first three category colors for K02 in series order", () => {
  for (const palette of [undefined, "RdBu", "BrBG", "PuPk", "BuCo", "GnYl"]) {
    const option = chartOption({ ...definitions.k02, palette });
    expect(option.series.map((s: { itemStyle: { color: string } }) => s.itemStyle.color))
      .toEqual(option.color.slice(0, 3));
  }
});

// @wu-test type=regression | scope=M03 语义色 | protects=普通柱未取主色、超限柱未取正向色、阈值线与边框未取预警色或等于阈值误判超限
it("uses primary for normal M03 bars, positive for overages and attention for its threshold and label border", () => {
  for (const [palette, normal, positive, line] of [
    [undefined, "#123B5D", "#BE5950", "#A4453C"],
    ["RdBu", "#2166AC", "#D6604D", "#B2182B"],
    ["BrBG", "#01665E", "#BF812D", "#8C510A"],
    ["PuPk", "#8074A8", "#C46487", "rgba(168,130,159,1)"],
    ["BuCo", "#466F9D", "#EE5358", "#C8133B"],
    ["GnYl", "#48924A", "#FCC66D", "rgba(202,117,10,1)"],
  ]) {
    const [series] = chartOption({ code: "m03", palette,
      data: { airports: ["甲", "乙"], overage: [5, 6] },
      presentation: { thresholds: { warning: 5 } },
    }).series;
    expect(series.data[0].itemStyle.color).toBe(normal);
    expect(series.data[1].itemStyle.color).toBe(positive);
    expect(series.markLine.lineStyle.color).toBe(line);
    expect(series.markLine.data[0].label.borderColor).toBe(line);
  }
});

// @wu-test type=regression | scope=PuPk 内部数值标签 | protects=中紫和蔷薇粉过早切换黑字或浅紫仍用白字
it("keeps white inside labels on medium fills and black on pale fills", () => {
  const labels = (config: object) =>
    chartOption({ ...config, palette: "PuPk" }).series.map((s: { label: { color: string } }) => s.label.color);
  expect(labels(definitions.fn03)).toEqual(["#FFFFFF", "#FFFFFF"]);
  expect(labels(definitions.k02)).toEqual(["#FFFFFF", "#FFFFFF", "#000000"]);
});

// @wu-test type=regression | scope=看板色盘继承 | protects=全局色盘漏传、单图覆盖失效或切换后污染配置
it("inherits dashboardPalette across presets and native charts without persisting it on components", () => {
  const document = { dashboardPalette: "PuPk", manifest: {} } as unknown as import("./types").Document;
  const context = { document, id: "sales" };
  const config = { ...definitions.c01 };
  const render = () => chartOption(config, "month", context).series[0].itemStyle.color;
  expect(render()).toBe("#8074A8");
  expect(chartOption({ ...config, palette: "RdBu" }, "month", context).series[0].itemStyle.color).toBe("#2166AC");
  const native = { renderer: "echarts", code: "custom", echarts: { series: [] } };
  expect(chartOption(native, "month", context).color[0]).toBe("#8074A8");
  expect(chartOption({ ...native, echarts: { color: ["#abc"] } }, "month", context).color).toEqual(["#abc"]);
  document.dashboardPalette = "BuCo";
  expect(render()).toBe("#466F9D");
  delete document.dashboardPalette;
  expect(render()).toBe("#123B5D");
  expect(config).not.toHaveProperty("palette");
});

// @wu-test type=regression | scope=动态编码看板色盘 | protects=分组漏用看板色盘或分类显式颜色被覆盖
it("inherits the dashboard palette under explicit category colors", () => {
  const config = { code: "k01", encoding: { colors: { 乙: "#abcdef" } },
    data: { records: ["甲", "乙"].map(category => ({ category, values: { value: 1 } })) } };
  const document = { dashboardPalette: "GnYl", manifest: {
    components: { a: { config, binding: { measures: { value: "sales" } } } }, metrics: {},
  } } as unknown as import("./types").Document;
  const pie = chartOption(config, "month", { document, id: "a" });
  expect(pie.series[0].data.map((x: any) => x.itemStyle.color)).toEqual(["#48924A", "#abcdef"]);
});

// @wu-test type=regression | scope=K04 与 T06 柱线配色 | protects=折线、点、数值标签与阈值线未统一使用默认砖红色或指定色盘的预警色
it("uses attention for combination lines, symbols, labels and Pareto thresholds", () => {
  for (const [palette, primary, line] of [
    [undefined, "#123B5D", "#A4453C"],
    ["RdBu", "#2166AC", "#B2182B"],
    ["BrBG", "#01665E", "#8C510A"],
    ["PuPk", "#8074A8", "rgba(168,130,159,1)"],
    ["BuCo", "#466F9D", "#C8133B"],
    ["GnYl", "#48924A", "rgba(202,117,10,1)"],
  ]) {
    for (const source of [definitions.k04, definitions.t06]) {
      const config = { ...source, palette, presentation: { thresholds: { primaryShare: 80 } } };
      const [bar, curve] = chartOption(config).series;
      expect(bar.itemStyle.color).toBe(primary);
      expect(curve.lineStyle.color).toBe(line);
      expect(curve.itemStyle.color).toBe(line);
      expect(curve.label.color).toBe(line);
      if (source.code === "k04") expect(curve.markLine.lineStyle.color).toBe(line);
    }
  }
});

// @wu-test type=regression | scope=默认分类色 | protects=分组柱、预设与动态编码的十二色顺序不一致或第十三项未循环
it("shares the default twelve category colors across presets and encoded groups", () => {
  const colors = ["#123B5D", "#628EA8", "#8EA4B8", "#DCE8F0", "#A4453C", "#2C6485", "#0B2A42", "#BDD0DC", "#BF7E78", "#8C9DAE", "#F5E5E7", "#7A3029"];
  expect(chartOption(definitions.c03).series.map((item: any) => item.itemStyle.color)).toEqual(colors.slice(0, 2));
  expect(chartOption(definitions.k01).color).toEqual(colors);
  const config = { code: "k01", encoding: {}, data: {
    records: Array.from({ length: 13 }, (_, i) => ({ category: String(i), values: { value: 1 } })),
  } };
  const document = { manifest: { components: { a: { config, binding: { measures: {} } } }, metrics: {} } } as unknown as import("./types").Document;
  const pie = chartOption(config, "month", { document, id: "a" });
  expect(pie.series[0].data.map((x: any) => x.itemStyle.color)).toEqual([...colors, colors[0]]);
});

// @wu-test type=regression | scope=多系列色序 | protects=折线、面积、蝴蝶及雷达图脱离分类顺序或超过十二色后无法循环
it("shares category order across series and keeps line contrast correction", () => {
  for (const palette of [undefined, "RdBu", "BrBG", "PuPk", "BuCo", "GnYl"]) {
    const { colors } = chartPalette(palette);
    for (const code of ["t02", "t04", "fn02", "fn04", "c08"] as const) {
      const { series } = chartOption({ ...definitions[code], palette });
      for (const [i, item] of series.entries()) {
        const expected = code === "c08" ? colors[i] : lineTone(colors[i]);
        expect(item.itemStyle.color).toBe(expected);
        if (item.type === "line") expect(item.lineStyle.color).toBe(expected);
      }
    }
    const radar = chartOption({ ...definitions.r05, palette }).series[0].data;
    expect(radar.map((node: { lineStyle: { color: string } }) => node.lineStyle.color)).toEqual(colors.slice(0, 2));
    const lines = Array.from({ length: 13 }, (_, i) => ({ name: String(i), data: [i, i + 1] }));
    const slope = chartOption({ ...definitions.t05, palette, data: { ...definitions.t05.data, lines } });
    expect(slope.series.map((item: { lineStyle: { color: string } }) => item.lineStyle.color))
      .toEqual([...colors, colors[0]].map(lineTone));
  }
});

// @wu-test type=regression | scope=M02 情景预测 | protects=图例、明细列与情景或颜色错位，隐藏基准线后提示串用其他系列的名称和单位
it("keeps M02 scenarios aligned across series, filtered tooltips and table columns", () => {
  const config = {
    code: "m02",
    data: { quarters: ["Q1"], baseline: [12], optimistic: [15], pessimistic: [9] },
    presentation: {
      seriesLabels: ["基准", "乐观", "悲观"],
      tooltipValueLabels: ["中位", "上界", "下界"],
      tableHeaders: ["季度", "基准值", "乐观值", "悲观值"],
      units: ["A", "B", "C"],
    },
  };
  for (const palette of [undefined, "RdBu", "BrBG", "PuPk", "BuCo", "GnYl"]) {
    const theme = chartPalette(palette);
    const option = chartOption({ ...config, palette });
    expect(option.legend.data).toEqual(config.presentation.seriesLabels);
    expect(option.series.map((s: any) => [s.name, s.data[0], s.lineStyle.type, s.lineStyle.color])).toEqual([
      ["基准", 12, "solid", theme.primaryStrong],
      ["乐观", 15, "dashed", theme.positive],
      ["悲观", 9, "dashed", theme.negative],
    ]);
    const tooltip = option.tooltip.formatter([{ seriesIndex: 2, value: 9 }]);
    expect(tooltip).toContain("下界");
    expect(tooltip).toContain("9C");
  }
  expect(chartData(config)).toEqual({
    headers: config.presentation.tableHeaders,
    rows: [["Q1", "12 A", "15 B", "9 C"]],
  });
  const fallback = chartData({ ...config, presentation: {
    axisLabels: { x: "期间", y: "预测值" }, seriesLabels: ["中位", "上界", "下界"], units: ["人次"],
  } });
  expect(fallback.headers).toEqual(["期间", "中位", "上界", "下界"]);
  expect(fallback.rows[0]).toEqual(["Q1", "12 人次", "15 人次", "9 人次"]);
});

function withSvg(check: (chart: echarts.ECharts, data: () => any) => void, width = 640, height = 304) {
  const canvas = spyOn(window.HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const chart = echarts.init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    check(chart, () => (chart as any).getModel().getSeriesByIndex(0).getData());
  } finally {
    chart.dispose();
    canvas.mockRestore();
  }
}

// @wu-test type=regression | scope=C02 局部缩放 | protects=局部范围被套在数值轴导致图表变空或显式禁用无效
test("C02 filters the first six categories after a partial zoom override", () => {
  withSvg((chart, data) => {
    const source = rankingOption({ grid: { right: 96, bottom: 48 }, dataZoom: [{ endValue: 5 }, { endValue: 5 }],
      series: [{ label: { show: false } }] });
    const option = adaptOption(source, 360, 260, true);
    chart.setOption(option);
    expect(data().count()).toBe(6);
    expect(Array.from({ length: 6 }, (_, i) => data().getName(i))).toEqual(source.yAxis.data.slice(0, 6));
    expect(option.dataZoom.map((z: Config) => z.type)).toEqual(["inside", "slider"]);
    chart.setOption(adaptOption(rankingOption({ dataZoom: [] }), 360, 260, true), true);
    expect(data().count()).toBe(20);
  }, 360, 260);
});

// @wu-test type=regression | scope=K01 扇区 | protects=预设写入的分类色遮盖作者指定的分类序列或单项填充
test("K01 respects authored colors in rendered sectors", () => {
  withSvg((chart, data) => {
    const color = ["#e45709", "#169c33"];
    const demographics = [{ name: "甲", value: 60 }, { name: "乙", value: 40 }];
    chart.setOption(chartOption({ code: "k01", data: { demographics }, echarts: { color } }));
    expect([0, 1].map(i => data().getItemVisual(i, "style").fill)).toEqual(color);
    chart.setOption(chartOption({ code: "k01", data: { demographics: [
      { ...demographics[0], itemStyle: { color: "#aa0033" } }, demographics[1],
    ] } }), true);
    expect(data().getItemVisual(0, "style").fill).toBe("#aa0033");
  });
});

// @wu-test type=regression | scope=R03 字色 | protects=浅色格子上的显式黑字被覆盖或自动对比色忽略最终范围
test("R03 uses authored labels or the effective visual map", () => {
  withSvg((chart) => {
    const config = { code: "r03", data: { dimensions: ["甲", "乙"], matrix: [[0,0,1], [1,1,0]] } };
    for (const [colors, max, explicit, expected] of [
      [["#fafafa", "#ffffff"], 1, "#000000", "#000000"],
      [["#fafafa", "#ffffff"], 1, "#333333", "#333333"],
      [["#fafafa", "#ffffff"], 1, undefined, "#000000"],
      [["#ffffff", "#000000"], 10, undefined, "#000000"],
      [["#ffffff", "#000000"], 1, undefined, "#FFFFFF"],
    ] as const) {
      const option = chartOption({ ...config, echarts: { visualMap: { min: 0, max, inRange: { color: colors } },
        series: [{ label: explicit ? { color: explicit } : {} }] } });
      chart.setOption(adaptOption(option, 640, 304), true);
      expect(chart.renderToSVGString()).toMatch(new RegExp('<text[^>]*fill="' + expected + '"[^>]*>1.00</text>'));
    }
  });
});

// @wu-test type=regression | scope=C01 分类联动 | protects=选择最后一项时重复提交首屏窗口导致选中项消失
test("C01 preserves a scrolled window when selecting Cat36", () => {
  withSvg((chart, data) => {
    const categories = Array.from({ length: 36 }, (_, i) => "Cat" + (i + 1));
    const source = () => chartOption({ code: "c01", data: { categories, values: categories.map((_, i) => 36 - i) } });
    const previous = source();
    updateChart(chart, applyChartSelection(adaptOption(previous, 320, 180, true)));
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue: 24, endValue: 35 });
    expect(data().getName(0)).toBe("Cat25");
    updateChart(chart, applyChartSelection(adaptOption(source(), 320, 180, true), "Cat36"), previous, true);
    expect(data().getName(0)).toBe("Cat25");
    expect(data().getName(11)).toBe("Cat36");
    const changed = chartOption({ code: "c01", data: {
      categories: categories.map(c => "New" + c), values: categories.map((_, i) => 36 - i),
    } });
    updateChart(chart, applyChartSelection(adaptOption(changed, 320, 180, true)), previous, true);
    expect(data().getName(0)).toBe("NewCat1");
  }, 320, 180);
});

// @wu-test type=regression | scope=T06 双轴标题 | protects=含税和同比等统计限定词被删除或重复添加单位
test("T06 preserves qualifiers and appends each unit once", () => {
  const titles = (leftY: string, rightY: string) => chartOption({ ...definitions.t06, presentation: {
    axisLabels: { x: "期间", leftY, rightY }, seriesLabels: ["营收", "变化率"], units: ["万元", "%"],
  } }).yAxis.map((a: Config) => a.name);
  const expected = ["营收（含税）（万元）", "变化率（同比）（%）"];
  expect(titles("营收（含税）", "变化率（同比）")).toEqual(expected);
  expect(titles(expected[0], expected[1])).toEqual(expected);
});

// @wu-test type=regression | scope=原生图色盘清除 | protects=复用实例时移除色盘仍沿用旧色或覆盖显式颜色
test("native charts return to the fresh instance color after clearing a palette", () => {
  withSvg((chart, data) => {
    let previous: Config | undefined;
    const draw = (dashboardPalette?: string, color?: string[]) => {
      const document = { dashboardPalette, manifest: {} } as unknown as Document;
      const option = chartOption({ renderer: "echarts", echarts: { ...(color ? { color } : {}),
        xAxis: { type: "category", data: ["A"] }, yAxis: {}, series: [{ type: "bar", data: [1] }] } }, "month", { document, id: "a" });
      updateChart(chart, option, previous);
      previous = option;
      return data().getItemVisual(0, "style").fill;
    };
    const fresh = draw();
    expect(draw("PuPk")).toBe("#8074A8");
    expect(draw("GnYl")).toBe("#48924A");
    expect(draw()).toBe(fresh);
    expect(draw(undefined, ["#aa0033"])).toBe("#aa0033");
  });
});

// @wu-test type=regression | scope=动态 K01 占比 | protects=类别名中的折扣百分数遮盖真实占比
test("K01 displays the actual share next to a discount", () => {
  const config = { code: "k01", encoding: {}, data: { records: [
    { category: "折扣20%", values: { value: 75 } }, { category: "原价", values: { value: 25 } },
  ] } };
  const document = { manifest: { components: { a: { config, binding: { measures: {} } } }, metrics: {} } } as unknown as Document;
  withSvg(chart => {
    chart.setOption(adaptOption(chartOption(config, "month", { document, id: "a" }), 640, 304));
    expect(chart.renderToSVGString()).toContain("折扣20% 75%");
  });
});

// @wu-test type=regression | scope=M02 历史索引 | protects=乐观线的单点说明和线宽被错误应用到基准线
test("M02 preserves legacy indexed annotations and styles in MCP order", () => {
  const config = { code: "m02", data: { quarters: ["T1","T2","T3"], baseline: [5,6,7], optimistic: [5,7,9], pessimistic: [5,5,5] },
    tooltipFields: [{ key: "scenario", label: "假设" }], tooltipData: { "0:2": { scenario: "乐观情景专属说明" } },
    echarts: { tooltip: { trigger: "item" }, series: [{ lineStyle: { width: 4 } }] } };
  const option = chartOption(config);
  expect(option.series.map((s: Config) => s.data[2])).toEqual([7,9,5]);
  expect(option.series[1].lineStyle.width).toBe(4);
  const tooltip = (seriesIndex: number) => option.tooltip.formatter({ seriesIndex, dataIndex: 2, value: option.series[seriesIndex].data[2] });
  expect(tooltip(1)).toContain("乐观情景专属说明");
  expect(tooltip(0)).not.toContain("乐观情景专属说明");
  const named = chartOption({ ...config, echarts: { series: [{ id: "baseline", lineStyle: { width: 6 } }] } });
  expect(named.series[0].lineStyle.width).toBe(6);
  expect(named.series[1].lineStyle.width).toBe(2);
});
