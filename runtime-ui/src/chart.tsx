import { legacyIndex, scenarioOverrides } from "./charts/m02";
import { heatmapLabels, chartPalette, defaultPalette as palette, paintPreset } from "./charts/palettes";
import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts";
import DOMPurify from "dompurify";
import { definitions } from "./charts";
import { encodingOption } from "./charts/encoding";
import { applyAxisUnits } from "./charts/plot-unit";
import { registerBarLayout } from "./charts/bar-layout";
import { adaptOption } from "./charts/adaptive";
import { chartFontFamily } from "./charts/typography";
import { encodingTable } from "../../runtime-ui/shared/encoding.mjs";
import { format } from "../../runtime-ui/shared/engine.mjs";
import { applyEChartsOptions } from "../../runtime-ui/shared/echarts-options.mjs";
import { chartAnnotationRendered } from "./chart-annotation";
import type { Config, Document } from "./types";
export type ChartContext = { document: Document; id: string };
export const chartCodes = Object.keys(definitions);
export { palette };
const tokens = {
  palette,
  axisTitleStyleX: { color: palette.inkMuted },
  axisTitleStyleY: { color: palette.inkMuted },
  whiteInsideLabel: { color: "#FFF", textBorderWidth: 0 },
  commonOption: {
    animation: false,
    color: palette.colors,
    textStyle: {
      fontFamily: chartFontFamily,
      color: palette.ink,
    },
    grid: { outerBoundsMode: "same", outerBoundsContain: "all" },
    xAxis: {
      axisLine: { lineStyle: { color: palette.rule } },
      axisLabel: { color: palette.inkMuted },
    },
    yAxis: {
      axisLine: { show: false },
      axisLabel: { color: palette.inkMuted },
      splitLine: { lineStyle: { color: palette.gridline } },
    },
  },
};
const text = (value: any): string =>
  value == null
    ? "—"
    : Array.isArray(value)
      ? value.map(text).join(" / ")
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
// Canvas rich text avoids putting external category/series strings in an HTML tooltip.
function tooltip(params: any) {
  const points = Array.isArray(params) ? params : [params];
  return [
    text(points[0]?.axisValueLabel ?? points[0]?.name),
    ...points.map(
      (p) => `${p.seriesName ? text(p.seriesName) + "  " : ""}${text(p.value)}`,
    ),
  ].join("\n");
}

function configuredTooltip(
  value: Config,
  config: Config,
  option: Config,
  context?: ChartContext,
): Config {
  const base = value.formatter;
  const richText = value.renderMode === "richText";
  const escape = richText ? text : echarts.format.encodeHTML;
  const separator = richText ? "\n" : "<br>";
  const manifest = context?.document.manifest;
  const component = context && manifest?.components[context.id];
  const datasetId = component?.datasetId;
  const data = Array.isArray(config.tooltipData) ? undefined : config.tooltipData;
  const boundRows = new Map<string, Config>(
    Array.isArray(config.tooltipData)
      ? config.tooltipData.map(({ category, values }) => [String(category), values])
      : [],
  );
  const columns = config.tooltipFields.map((spec: Config) => {
    const metric = spec.metricId && manifest?.metrics?.[spec.metricId];
    const field = spec.field && datasetId && manifest?.datasets?.[datasetId]?.fields[spec.field];
    return {
      spec,
      label: spec.label ?? metric?.label ?? field?.label ?? spec.key,
      format: { ...metric, ...spec },
      missing: ["ratio", "entity_ratio"].includes(metric?.aggregation) ? "不可比" : "缺失",
    };
  });
  return {
    ...value,
    formatter: (params: Config | Config[]) => {
      const points = Array.isArray(params) ? params : [params];
      const point = points.find(item => item.data?.record) ?? points[0];
      if (!point) return "";
      const historicalCategory = component?.kind === "chart"
        ? point.seriesType === "scatter" ? point.value?.[0]
          : point.seriesType === "heatmap" ? option.xAxis?.data?.[point.value?.[0]]
          : undefined
        : undefined;
      const category = point.data?.record?.category ?? historicalCategory ?? point.axisValue ??
        tupleCategoryLabel(point.value) ?? point.name;
      const categoryKey = category == null ? "" : String(category);
      const index = config.code === "m02" && config.renderer !== "echarts" && !config.encoding
        ? legacyIndex(point.seriesIndex) : point.seriesIndex;
      const pointKey = `${index}:${point.dataIndex}`;
      const row = boundRows.get(categoryKey) ?? (data && (
        Object.hasOwn(data, pointKey) ? data[pointKey]
        : Object.hasOwn(data, categoryKey) ? data[categoryKey] : undefined
      ));
      const lines = columns.map(({ spec, label, format: settings, missing }: Config) => {
        const key = spec.key;
        const datum = point.data;
        const raw = row && Object.hasOwn(row, key) ? row[key]
          : spec.metricId || spec.field ? null
          : datum && Object.hasOwn(datum, key) ? datum[key]
          : ["name", "seriesName", "value"].includes(key) ? point[key] : null;
        const shown = raw == null ? missing
          : typeof raw === "number" && settings.format !== "text" ? format(raw, settings)
          : text(raw);
        return `${escape(label)}：${escape(shown)}`;
      });
      let heading = categoryKey ? escape(categoryKey) : "";
      if (config.tooltipMode !== "replace") {
        if (typeof base === "function") {
          heading = String(base(params));
        } else if (typeof base === "string") {
          const template = point.axisType?.startsWith("time")
            ? echarts.time.format(point.axisValue, base, !!option.useUTC)
            : base;
          heading = echarts.format.formatTpl(template, params as Parameters<typeof echarts.format.formatTpl>[1], !richText);
        } else {
          heading = tooltip(params).split("\n").map(escape).join(separator);
        }
      }
      return [heading, ...lines].filter(Boolean).join(separator);
    },
  };
}
function paletteId(config: Config, context?: ChartContext) {
  return config.palette ?? context?.document.dashboardPalette;
}
function encodedOption(config: Config, context?: ChartContext): Config {
  if (!["r02", "c03", "r03", "k01", "f02"].includes(config.code))
    throw Error(`图表 ${config.code} 不支持当前动态编码`);
  if (!context) throw Error("动态编码图表需要绑定指标与字段说明。");
  return encodingOption(context.document, context.id, config.data.records, paletteId(config, context));
}
export function chartOption(
  config: Config,
  grain = "month",
  context?: ChartContext,
): Config {
  const definition = definitions[config.code];
  const native = config.renderer === "echarts";
  if (!native && !definition) throw Error(`图表 ${config.code} 需要声明 renderer: echarts 或 html`);
  if (!native && !config.data) throw Error(`图表 ${config.code} 缺少数据`);
  const selected = paletteId(config, context);
  const theme = chartPalette(selected);
  const scopedTokens = {
    ...tokens,
    palette: theme,
    commonOption: { ...tokens.commonOption, color: theme.colors },
  };
  const preset = native ? (selected ? { color: theme.colors } : {}) : config.encoding
    ? encodedOption(config, context)
    : definition.optionBuilder(config.data, grain, scopedTokens, config);
  const explicit = !native && !config.encoding;
  if (explicit) {
    paintPreset(preset, config.code, theme);
    applyAxisUnits(preset, config);
  }
  const overrides = explicit && config.code === "m02" ? scenarioOverrides(config.echarts) : config.echarts;
  const option = applyEChartsOptions(preset, overrides);
  if (explicit && preset.visualMap) heatmapLabels(option);
  if (!native) registerBarLayout(option, config);
  applyChartTooltip(option, config, context);
  option.aria = { enabled: true, decal: { show: !!config.accessibleTexture } };
  return option;
}
export function applyChartTooltip(option: Config, config: Config, context?: ChartContext): Config {
  const secureTooltip = (original: Config = {}) => {
    const value = config.tooltipFields?.length
      ? configuredTooltip(original, config, option, context)
      : original;
    const formatter = value.formatter;
    // Keep each chart's fields, units and layout; sanitize the final HTML at its boundary.
    return {
      ...value,
      confine: true,
      ...(typeof formatter === "function"
        ? {
            formatter: (...args: any[]) =>
              config.tooltipFields?.length && value.renderMode === "richText"
                ? String(formatter(...args))
                : DOMPurify.sanitize(String(formatter(...args))),
          }
        : !formatter
          ? { renderMode: "richText", formatter: tooltip }
          : {}),
    };
  };
  option.tooltip = Array.isArray(option.tooltip)
    ? option.tooltip.map(secureTooltip)
    : secureTooltip(option.tooltip);
  return option;
}
export function chartData(
  config: Config,
  grain = "month",
  context?: ChartContext,
): { headers: string[]; rows: any[][] } {
  if (config.renderer === "echarts" || config.renderer === "html") {
    if (!config.table) throw Error("此自由组件未声明数据表");
    return config.table;
  }
  if (config.encoding) {
    if (!context) throw Error("动态数据表需要绑定指标与字段说明。");
    return encodingTable(context.document, context.id, config.data.records);
  }
  const definition = definitions[config.code];
  if (!definition?.tableDataExtractor) throw Error("当前图表没有数据表定义");
  return definition.tableDataExtractor(config.data, grain, config);
}
const toArray = (value: any): Config[] =>
  value == null ? [] : Array.isArray(value) ? value : [value];
const axisCategoryLabel = (entry: any) =>
  entry !== null && typeof entry === "object" ? entry.value : entry;
const asDatumObject = (datum: any): Config =>
  datum !== null && typeof datum === "object" && !Array.isArray(datum)
    ? datum
    : { value: datum };
const tupleCategoryLabel = (value: any): string | undefined =>
  Array.isArray(value) &&
  value.length >= 3 &&
  typeof value[value.length - 1] === "string" &&
  value[value.length - 1] !== ""
    ? value[value.length - 1]
    : undefined;
const isTransparentItem = (series: Config, item: Config) =>
  series.itemStyle?.color === "transparent" ||
  item.itemStyle?.color === "transparent";

function styleTreeSelection(
  nodes: any[],
  series: Config,
  target: string,
  ancestorMatched = false,
): { nodes: Config[]; matched: boolean } {
  let anyMatched = false;
  const styled = nodes.map((raw) => {
    const node = asDatumObject(raw);
    const name = node.record?.category ?? node.name;
    const selfMatched = name != null && String(name) === target;
    const directMatch = ancestorMatched || selfMatched;
    let childMatch = false;
    let children = node.children;
    if (Array.isArray(node.children)) {
      const sub = styleTreeSelection(node.children, series, target, directMatch);
      children = sub.nodes;
      childMatch = sub.matched;
    }
    const matched = directMatch || childMatch;
    if (matched) anyMatched = true;
    return {
      ...node,
      ...(children !== undefined ? { children } : {}),
      ...(directMatch
        ? {
            itemStyle: {
              ...series.itemStyle,
              ...node.itemStyle,
              opacity: 1,
              borderColor: palette.primaryStrong,
              borderWidth: 2,
            },
            label: { ...series.label, ...node.label, opacity: 1, fontWeight: 700 },
          }
        : !matched
          ? {
              itemStyle: {
                ...series.itemStyle,
                ...node.itemStyle,
                color: palette.rule,
                opacity: 0.42,
              },
              emphasis: {
                ...node.emphasis,
                itemStyle: {
                  ...node.emphasis?.itemStyle,
                  color: palette.rule,
                  opacity: 0.7,
                },
              },
              label: {
                ...series.label,
                ...node.label,
                color: palette.inkMuted,
                opacity: 0.65,
              },
            }
          : {}),
    };
  });
  return { nodes: styled, matched: anyMatched };
}

export function applyChartSelection(
  option: Config,
  selectedName?: string | number | boolean,
): Config {
  const hasSelection = selectedName != null && selectedName !== "";
  const target = hasSelection ? String(selectedName) : undefined;
  const xAxes = toArray(option.xAxis);
  const yAxes = toArray(option.yAxis);
  return {
    ...option,
    series: toArray(option.series).map((series) => {
      const xAxis = xAxes[series.xAxisIndex ?? 0];
      const yAxis = yAxes[series.yAxisIndex ?? 0];
      const xCategories = xAxis?.type === "category" ? xAxis.data : undefined;
      const yCategories = yAxis?.type === "category" ? yAxis.data : undefined;
      const categories = xCategories ?? yCategories;
      const data = Array.isArray(series.data) ? series.data : undefined;

      if (series.type === "bar" && data && categories) {
        return {
          ...series,
          data: data.map((datum: any, at: number) => {
            const item = asDatumObject(datum);
            const name =
              item.record?.category ??
              item.name ??
              axisCategoryLabel(categories[at]);
            if (isTransparentItem(series, item)) {
              return { ...item, name: String(name ?? at) };
            }
            const matched =
              hasSelection && name != null && String(name) === target;
            const muted = hasSelection && !matched;
            const hasLabel = !!(series.label?.show || item.label?.show);
            return {
              ...item,
              name: String(name ?? at),
              ...(muted
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.rule,
                      opacity: 0.45,
                    },
                    emphasis: {
                      ...item.emphasis,
                      itemStyle: {
                        ...item.emphasis?.itemStyle,
                        color: palette.rule,
                        opacity: 0.7,
                      },
                    },
                    ...(hasLabel
                      ? { label: { ...series.label, ...item.label, opacity: 0.5 } }
                      : {}),
                  }
                : matched
                  ? {
                      itemStyle: {
                        ...series.itemStyle,
                        ...item.itemStyle,
                        opacity: 1,
                        borderColor: palette.primaryStrong,
                        borderWidth: 1.5,
                      },
                      ...(hasLabel
                        ? {
                            label: {
                              ...series.label,
                              ...item.label,
                              opacity: 1,
                              fontWeight: 700,
                            },
                          }
                        : {}),
                    }
                  : {}),
            };
          }),
        };
      }

      if (!hasSelection) return series;

      if (
        (series.type === "scatter" || series.type === "effectScatter") &&
        data
      ) {
        return {
          ...series,
          data: data.map((datum: any, at: number) => {
            const item = asDatumObject(datum);
            const explicitName =
              item.name !== undefined && item.name !== "" ? item.name : undefined;
            const name =
              item.record?.category ??
              explicitName ??
              tupleCategoryLabel(item.value) ??
              axisCategoryLabel(categories?.[at]);
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(name != null ? { name: String(name) } : {}),
              ...(matched
                ? {
                    z: 10,
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.primaryStrong,
                      borderWidth: 2.5,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      color: palette.primaryStrong,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.rule,
                      borderColor: palette.canvas,
                      opacity: 0.35,
                    },
                    emphasis: {
                      ...item.emphasis,
                      itemStyle: {
                        ...item.emphasis?.itemStyle,
                        color: palette.rule,
                        opacity: 0.65,
                      },
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      color: palette.inkMuted,
                      opacity: 0.45,
                    },
                  }),
            };
          }),
        };
      }

      if (series.type === "line" && data) {
        return {
          ...series,
          showSymbol: true,
          lineStyle: { ...series.lineStyle, opacity: 0.45 },
          ...(series.areaStyle
            ? {
                areaStyle: {
                  ...series.areaStyle,
                  opacity: Math.min(series.areaStyle.opacity ?? 0.25, 0.12),
                },
              }
            : {}),
          data: data.map((datum: any, at: number) => {
            const item = asDatumObject(datum);
            const explicitName =
              item.name !== undefined && item.name !== "" ? item.name : undefined;
            const name =
              item.record?.category ??
              explicitName ??
              axisCategoryLabel(categories?.[at]);
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(name != null ? { name: String(name) } : {}),
              ...(matched
                ? {
                    symbol: "circle",
                    symbolSize: 10,
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      borderColor: palette.canvas,
                      borderWidth: 2,
                      opacity: 1,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    symbolSize: 4,
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.rule,
                      borderColor: palette.canvas,
                      opacity: 0.4,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 0.4,
                    },
                  }),
            };
          }),
        };
      }

      if (series.type === "pie" && data) {
        return {
          ...series,
          data: data.map((datum: any) => {
            const item = asDatumObject(datum);
            const name = item.record?.category ?? item.name;
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(matched
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.canvas,
                      borderWidth: 2,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.rule,
                      opacity: 0.4,
                    },
                    emphasis: {
                      ...item.emphasis,
                      itemStyle: {
                        ...item.emphasis?.itemStyle,
                        color: palette.rule,
                        opacity: 0.65,
                      },
                    },
                    label: { ...series.label, ...item.label, opacity: 0.45 },
                    labelLine: {
                      ...series.labelLine,
                      ...item.labelLine,
                      lineStyle: {
                        ...series.labelLine?.lineStyle,
                        ...item.labelLine?.lineStyle,
                        opacity: 0.35,
                      },
                    },
                  }),
            };
          }),
        };
      }

      if (series.type === "funnel" && data) {
        return {
          ...series,
          data: data.map((datum: any) => {
            const item = asDatumObject(datum);
            const name = item.record?.category ?? item.name;
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(matched
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.primaryStrong,
                      borderWidth: 2,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.rule,
                      opacity: 0.42,
                    },
                    emphasis: {
                      ...item.emphasis,
                      itemStyle: {
                        ...item.emphasis?.itemStyle,
                        color: palette.rule,
                        opacity: 0.68,
                      },
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      color: palette.inkMuted,
                      opacity: 0.7,
                    },
                  }),
            };
          }),
        };
      }

      if ((series.type === "treemap" || series.type === "sunburst") && data) {
        return {
          ...series,
          data: styleTreeSelection(data, series, target!).nodes,
        };
      }

      if (series.type === "heatmap" && data) {
        return {
          ...series,
          data: data.map((datum: any) => {
            const item = asDatumObject(datum);
            const explicitName =
              item.name !== undefined && item.name !== "" ? item.name : undefined;
            const name =
              item.record?.category ??
              explicitName ??
              (Array.isArray(item.value)
                ? axisCategoryLabel(yCategories?.[item.value[1]]) ??
                  axisCategoryLabel(xCategories?.[item.value[0]])
                : undefined);
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(name != null ? { name: String(name) } : {}),
              ...(matched
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.primaryStrong,
                      borderWidth: 2,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 0.25,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      opacity: 0.4,
                    },
                  }),
            };
          }),
        };
      }

      if ((series.type === "graph" || series.type === "sankey") && data) {
        return {
          ...series,
          data: data.map((datum: any) => {
            const item = asDatumObject(datum);
            const name = item.record?.category ?? item.name;
            const matched = name != null && String(name) === target;
            return {
              ...item,
              ...(matched
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.primaryStrong,
                      borderWidth: 2.5,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      color: palette.primaryStrong,
                      opacity: 1,
                      fontWeight: 700,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color:
                        series.type === "graph"
                          ? palette.surfaceGround
                          : palette.rule,
                      borderColor: palette.rule,
                      opacity: 0.45,
                    },
                    label: {
                      ...series.label,
                      ...item.label,
                      color: palette.inkMuted,
                      opacity: 0.55,
                    },
                  }),
            };
          }),
          ...(Array.isArray(series.links)
            ? {
                links: series.links.map((link: any) => {
                  const connected =
                    String(link.source) === target ||
                    String(link.target) === target;
                  return connected
                    ? link
                    : {
                        ...link,
                        lineStyle: {
                          ...series.lineStyle,
                          ...link.lineStyle,
                          opacity: 0.25,
                        },
                      };
                }),
              }
            : {}),
        };
      }

      if (series.type === "boxplot" && data && categories) {
        return {
          ...series,
          data: data.map((datum: any, at: number) => {
            const item = asDatumObject(datum);
            const name =
              item.record?.category ??
              item.name ??
              axisCategoryLabel(categories[at]);
            const matched = name != null && String(name) === target;
            return {
              ...item,
              name: String(name ?? at),
              ...(matched
                ? {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      opacity: 1,
                      borderColor: palette.primaryStrong,
                      borderWidth: 2,
                    },
                  }
                : {
                    itemStyle: {
                      ...series.itemStyle,
                      ...item.itemStyle,
                      color: palette.surfaceGround,
                      borderColor: palette.rule,
                      opacity: 0.4,
                    },
                  }),
            };
          }),
        };
      }

      return series;
    }),
  };
}

export function updateChart(chart: echarts.ECharts, next: Config, previous?: Config, selectionOnly = false) {
  const replaceMerge = ["series", "xAxis", "yAxis", "grid", "dataset", "legend", "visualMap", "graphic"];
  const zoom = next.dataZoom?.[0];
  const key = zoom?.yAxisIndex != null ? "yAxis" : "xAxis";
  const categories = toArray(next[key])[0]?.data;
  const before = toArray(previous?.[key])[0]?.data;
  // Let ECharts keep the live range. Replaying the initial start/end resets a linked selection.
  const keepWindow = selectionOnly && zoom?.id === "category-window" && Array.isArray(categories)
    && categories.length === before?.length && categories.every((value, i) => value === before[i]);
  const update = keepWindow ? { ...next } : next;
  if (keepWindow) delete update.dataZoom;
  else replaceMerge.push("dataZoom");
  // Top-level color is not a component and cannot be removed via replaceMerge.
  chart.setOption(update, {
    notMerge: previous?.color != null && next.color == null,
    replaceMerge,
    lazyUpdate: false,
    silent: true,
  });
}

export function EChartSurface({
  option,
  label,
  className = "chart-body",
  onReady,
  onSelect,
  selectedName,
  adaptive = true,
  compact = false,
}: {
  option: Config;
  label: string;
  className?: string;
  onReady?: (chart: echarts.ECharts | undefined) => void;
  onSelect?: (point: Config) => void;
  selectedName?: string | number | boolean;
  adaptive?: boolean;
  compact?: boolean;
}) {
  const target = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const currentOption = useRef(option);
  const selection = useRef(selectedName);
  selection.current = selectedName;
  const scheduleDraw = useRef<(() => void) | undefined>(undefined);
  currentOption.current = option;
  const callbacks = useRef({ onReady, onSelect });
  callbacks.current = { onReady, onSelect };
  useEffect(() => {
    const host = target.current;
    if (!host) return;
    const chart = echarts.init(host, undefined, {
      renderer: "canvas",
    });
    callbacks.current.onReady?.(chart);
    chart.on("click", (point) => callbacks.current.onSelect?.(point));
    chart.on("finished", () => host.dispatchEvent(new Event(chartAnnotationRendered, { bubbles: true })));
    let frame = 0, width = 0, height = 0;
    let renderedOption: Config | undefined;
    let renderedSelection: string | number | boolean | undefined;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let renderedReducedMotion = motion.matches;
    const draw = () => {
      frame = 0;
      const nextWidth = target.current?.clientWidth || 0;
      const nextHeight = target.current?.clientHeight || 0;
      if (!nextWidth || !nextHeight) return;
      const resized = nextWidth !== width || nextHeight !== height;
      const changed = renderedOption !== currentOption.current;
      const selectionChanged = renderedSelection !== selection.current;
      if (!resized && !changed && !selectionChanged && renderedReducedMotion === motion.matches) return;
      try {
        if (resized) chart.resize({ width: nextWidth, height: nextHeight, silent: true });
        const adapted = adaptive
          ? adaptOption(currentOption.current, nextWidth, nextHeight, compact)
          : applyEChartsOptions(currentOption.current, {});
        if (adaptive) {
          adapted.animation = !motion.matches;
          adapted.animationDuration = 0;
          adapted.animationDurationUpdate = resized || motion.matches ? 0 : 260;
          adapted.animationEasingUpdate = "cubicOut";
        } else if (motion.matches) adapted.animation = false;
        const next = applyChartSelection(adapted, selection.current);
        next.series = toArray(next.series).map((series, index) => ({
          ...series,
          id: series.id ?? `runtime:${index}:${series.type}:${series.name ?? ""}`,
          ...(adaptive
            ? {
                animation: !motion.matches,
                animationDuration: 0,
                animationDurationUpdate: next.animationDurationUpdate,
                animationEasingUpdate: "cubicOut",
              }
            : motion.matches
              ? { animation: false }
              : {}),
        }));
        updateChart(chart, next, renderedOption, selectionChanged && !resized);
        width = nextWidth;
        height = nextHeight;
        renderedOption = currentOption.current;
        renderedSelection = selection.current;
        renderedReducedMotion = motion.matches;
        setError("");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    scheduleDraw.current = schedule;
    const observer = new ResizeObserver(schedule);
    motion.addEventListener("change", schedule);
    observer.observe(host);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", schedule);
      scheduleDraw.current = undefined;
      callbacks.current.onReady?.(undefined);
      chart.dispose();
    };
  }, [adaptive, compact]);
  useEffect(() => {
    scheduleDraw.current?.();
  }, [option, selectedName]);
  return (
    <>
      <div ref={target} className={className} role="img" aria-label={label}
        data-annotation-chart="" data-annotation-key="chart" />
      {error && (
        <p role="alert" className="p-3 text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
