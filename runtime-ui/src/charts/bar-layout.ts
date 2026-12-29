import { bandRules, categoryDensity } from "./density";
import type { MeasureText } from "./typography";
import type { Config } from "../types";

export function categoryZoom(total: number, count: number, horizontal: boolean, yAxisIndex: number | number[] = 0) {
  if (total <= count) return [];
  return [
    {
      id: "category-window",
      type: "slider",
      ...(horizontal
        ? { yAxisIndex, right: 8, width: 12 }
        : { xAxisIndex: 0, bottom: 8, height: 12 }),
      startValue: 0,
      endValue: count - 1,
      rangeMode: ["value", "value"],
      minSpan: 0,
      showDetail: false,
      filterMode: "filter",
    },
    {
      id: "category-inside",
      type: "inside",
      ...(horizontal ? { yAxisIndex } : { xAxisIndex: 0 }),
      startValue: 0,
      endValue: count - 1,
      rangeMode: ["value", "value"],
      minSpan: 0,
    },
  ];
}

const supported = new Set(["c01", "c02", "c03", "c04", "c05", "c06", "c07", "c08",
  "d01", "d02", "fn01", "fn03", "k02", "k04", "m01", "m03", "t06"]);
const presets = new WeakMap<Config, Config>();
export function registerBarLayout(option: Config, config: Config) {
  if (supported.has(config.code)) presets.set(option, config);
}

// Estimate the formatted range without reproducing ECharts' tick generator.
// Stacks accumulate positive and negative values separately at each category.
function axisRange(series: Config[], axisIndex: number) {
  let low = 0, high = 0;
  const stacks = new Map<string, number[]>();
  for (const item of series) {
    if ((item.yAxisIndex ?? 0) !== axisIndex) continue;
    const add = (value: unknown, i: number) => {
      if (typeof value !== "number" || !Number.isFinite(value)) return;
      let end = value;
      if (item.stack) {
        const key = (value < 0 ? "-" : "+") + item.stack;
        const totals = stacks.get(key) ?? [];
        if (!stacks.has(key)) stacks.set(key, totals);
        end = totals[i] = (totals[i] ?? 0) + value;
      }
      low = Math.min(low, end);
      high = Math.max(high, end);
    };
    for (const [i, datum] of (item.data ?? []).entries()) {
      const raw = datum?.value ?? datum;
      if (Array.isArray(raw) && item.type === "boxplot") {
        add(raw[raw.length - 5], i);
        add(raw[raw.length - 1], i);
      } else add(Array.isArray(raw) ? raw[1] : raw, i);
    }
  }
  return [low, high];
}

function valueAxisWidth(axis: Config, series: Config[], index: number, measure: MeasureText) {
  if (axis.show === false) return 0;
  const labels = axis.axisLabel;
  let ticks = 0;
  if (labels.show !== false && !labels.inside) {
    const [low, high] = axisRange(series, index);
    const values = [0, Number.isFinite(axis.min) ? axis.min : low, Number.isFinite(axis.max) ? axis.max : high];
    for (const value of values) {
      const fmt = labels.formatter;
      const text = typeof fmt === "function" ? fmt(value, 0) : String(fmt ?? "{value}").replaceAll("{value}", String(value));
      ticks = Math.max(ticks, measure(text, labels));
    }
    const padding = labels.textMargin ?? [0, 3];
    ticks += (labels.margin ?? 8) + (Array.isArray(padding) ? padding[1] ?? padding[0] : padding);
  }
  const title = axis.nameTextStyle;
  const name = !axis.name ? 0 : axis.nameLocation === "middle"
    ? axis.nameGap + title.fontSize : measure(axis.name, title) * (title.align === "right" && index === 0 ? 1 : 0.5) + 3;
  return Math.max(ticks, name) + (axis.offset ?? 0);
}

export function prepareBars(source: Config, option: Config, width: number) {
  const config = presets.get(source);
  if (!config || !option.grid) return;
  const mirrored = config.code === "c08" && Array.isArray(option.grid) && option.grid.length === 2;
  if (Array.isArray(option.grid) && !mirrored) return;
  const dots = config.code === "c05" || config.code === "c06";
  const overlay = config.code === "c07";
  const histogramGap = config.code === "d01" ? 1 : 0;
  const gap = histogramGap ? 0 : bandRules.betweenGroups;
  const series: Config[] = [option.series].flat().filter(Boolean);
  const bodies = series.filter(s => s.type === "bar" || s.type === "boxplot" || (dots && s.type === "scatter"));
  if (!bodies.length) return;
  const x = [option.xAxis].flat(), y = [option.yAxis].flat();
  if (!x[0] || !y[0]) return;
  const horizontal = y[0]?.type === "category";
  const axis = horizontal ? y[0] : x[0];
  const total = axis?.data?.length;
  if (!total || axis.type !== "category" || axis.boundaryGap === false) return;
  const lanes = dots || overlay || mirrored ? 1 : new Set(bodies.map((s, i) => s.stack || i)).size;
  const rules = horizontal ? bandRules.horizontal : bandRules.vertical;
  const overrides = config.echarts ?? {};
  const labels = axis.axisLabel;
  const authored = [overrides[horizontal ? "yAxis" : "xAxis"]].flat()[0]?.axisLabel;
  if (!horizontal && !authored?.rotate) {
    labels.align = "center";
    labels.interval = authored?.interval ?? "auto";
    labels.showMinLabel ??= true;
    labels.showMaxLabel ??= null;
    labels.overflow = "truncate";
    labels.ellipsis = "…";
    labels.width = authored?.width ?? Math.floor(Math.min(labels.fontSize * 6.5, width * 0.4));
    labels.hideOverlap ??= true;
  }
  const automatic = overrides.dataZoom === undefined;
  const boxplot = bodies[0].type === "boxplot";
  for (const [i, body] of bodies.entries()) {
    if (body.type === "boxplot") body.boxWidth ??= [0, bandRules.maxBox];
    if (body.type === "bar") {
      if (overlay && body.barWidth == null) {
        const ratio = i === 0 ? 1 : bandRules.overlayRatio;
        body.barWidth = (1 - gap) * ratio * 100 + "%";
        body.barMaxWidth ??= rules.maxBody * ratio;
      }
      if (body.barWidth == null) body.barMaxWidth ??= config.encoding?.barWidth ?? rules.maxBody;
      if (!overlay) body.barGap ??= bandRules.withinGroup * 100 + "%";
      body.barCategoryGap ??= histogramGap || Math.round(gap * 100) + "%";
    }
    if (!horizontal && body.label?.show && body.label.position === "top" && !body.labelLayout) {
      // A narrow last column can leave less than half a label at the edge.
      body.labelLayout = ({ labelRect }: { labelRect: { x: number; width: number } }) => {
        const half = labelRect.width / 2;
        const center = labelRect.x + half;
        const x = Math.max(half + 2, Math.min(center, width - half - 2));
        return x === center ? { hideOverlap: true } : { x, align: "center", hideOverlap: true };
      };
    }
  }
  if (!automatic) return;
  if (horizontal && authored?.width == null && !authored?.rotate) {
    labels.width = Math.min(160, Math.floor(width * 0.32));
    labels.overflow = "truncate";
    labels.interval = authored?.interval ?? "auto";
  }
  return {
    horizontal,
    mirrored,
    gridOverrides: overrides.grid,
    measureAxes(measure: MeasureText) {
      if (!horizontal) return y.reduce((sum, axis, i) => sum + valueAxisWidth(axis, series, i, measure), 0);
      const ticks = x[0].axisLabel;
      return (x[0].show === false || ticks.show === false ? 0 : (ticks.margin ?? 8) + (ticks.lineHeight ?? ticks.fontSize)) +
        (x[0].name && x[0].show !== false ? x[0].nameTextStyle.fontSize + 10 : 0) +
        (y[0].name && y[0].show !== false ? y[0].nameTextStyle.fontSize + y[0].nameGap : 0);
    },
    zoom(span: number) {
      const count = categoryDensity(span, total, lanes, horizontal, boxplot, config.encoding?.visibleCount,
        gap, dots ? bandRules.dot.min : histogramGap ? rules.single + histogramGap : undefined);
      if (dots) {
        const size = Math.max(bandRules.dot.min, Math.min(bandRules.dot.max, span / count * (1 - gap)));
        series.forEach((item, i) => {
          if (item.type === "scatter" && [overrides.series].flat()[i]?.symbolSize == null)
            item.symbolSize = size;
        });
      }
      return categoryZoom(total, count, horizontal, mirrored ? [0, 1] : 0);
    },
  };
}
