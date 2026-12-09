import type { Config } from "../types";
import type { ChartDefinition } from "./types";

type PresetPresentation = {
  presentation: Config;
  axisLabels: Config;
  seriesLabels: string[];
  tooltipLabels: string[];
  units: string[];
  labels: string[];
};

function readPresetPresentation(cfg: Config): PresetPresentation {
  const presentation = cfg.presentation || {};
  const axisLabels = presentation.axisLabels || {};
  const seriesLabels = presentation.seriesLabels || [];
  const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
  const units = presentation.units || [];
  const labels = presentation.labels || [];
  return { presentation, axisLabels, seriesLabels, tooltipLabels, units, labels };
}

export function readPresetOptionPresentation(cfg: Config) {
  const settings = readPresetPresentation(cfg);
  const domains = settings.presentation.domains || {};
  return { ...settings, domains };
}

export function readPresetTablePresentation(cfg: Config) {
  const settings = readPresetPresentation(cfg);
  const thresholds = settings.presentation.thresholds || {};
  const totals = settings.presentation.totals || {};
  return { ...settings, thresholds, totals };
}

type PresentedPreset = Omit<ChartDefinition, "optionBuilder" | "tableDataExtractor"> & {
  optionBuilder(data: Config, grain: string, tokens: Config, settings: ReturnType<typeof readPresetOptionPresentation>): Config;
  tableDataExtractor(data: Config, grain: string, settings: ReturnType<typeof readPresetTablePresentation>): ReturnType<ChartDefinition["tableDataExtractor"]>;
};

export function presentedPreset(preset: PresentedPreset): ChartDefinition {
  return {
    ...preset,
    optionBuilder(data, grain, tokens, cfg = {}) {
      const settings = readPresetOptionPresentation(cfg);
      return applyPresetPresentation(preset.optionBuilder(data, grain, tokens, settings), cfg, settings);
    },
    tableDataExtractor(data, grain, cfg = {}) {
      const settings = readPresetTablePresentation(cfg);
      return applyPresetTablePresentation(preset.tableDataExtractor(data, grain, settings), settings);
    },
  };
}

export function applyPresetPresentation(
  option: Config,
  cfg: Config,
  { presentation, axisLabels, seriesLabels, tooltipLabels, units, labels, domains }:
    ReturnType<typeof readPresetOptionPresentation>,
) {
  [
    ["x", option.xAxis],
    ["y", option.yAxis],
  ].forEach(([key, axisOption]: any) => {
    const domain = domains[key];
    [axisOption]
      .flat()
      .filter(Boolean)
      .forEach((axis: any, index: any) => {
        if (axisLabels[key]) axis.name = axisLabels[key];
        delete axis.min;
        delete axis.max;
        const axisDomain = Array.isArray(domain && domain[0])
          ? domain[index]
          : domain;
        if (Array.isArray(axisDomain)) [axis.min, axis.max] = axisDomain;
        if (axis.type === "value")
          axis.axisLabel = {
            ...(axis.axisLabel || {}),
            formatter: (value: any) =>
              `${value}${units[index] || units[0] || ""}`,
          };
      });
  });
  if (option.visualMap) {
    delete option.visualMap.min;
    delete option.visualMap.max;
    if (Array.isArray(domains.visualMap))
      [option.visualMap.min, option.visualMap.max] = domains.visualMap;
  }
  if (option.radar && Array.isArray(option.radar.indicator))
    option.radar.indicator = option.radar.indicator.map(
      (indicator: any, index: any) => {
        const configuredDomain = Array.isArray(domains.indicators)
          ? domains.indicators[index]
          : domains.value;
        const { min, max, ...semanticIndicator } = indicator;
        return {
          ...semanticIndicator,
          name: labels[index] || indicator.name,
          ...(Array.isArray(configuredDomain)
            ? { min: configuredDomain[0], max: configuredDomain[1] }
            : {}),
        };
      },
    );
  const thresholdValues = Object.values(presentation.thresholds || {}).filter(
    (value: any) => typeof value === "number",
  );
  const optionSeries = Array.isArray(option.series) ? option.series : [];
  optionSeries.forEach((series: any, index: any) => {
    if (seriesLabels[index]) series.name = seriesLabels[index];
    if (series.label && units[index] && cfg.code !== "r02")
      series.label.formatter = (params: any) =>
        `${params.value}${units[index]}`;
    if (series.type === "pie" && Array.isArray(series.data))
      series.data = series.data.map((item: any, itemIndex: any) => ({
        ...item,
        name: labels[itemIndex] || item.name,
      }));
    if (series.type === "radar" && Array.isArray(series.data))
      series.data = series.data.map((item: any, itemIndex: any) => ({
        ...item,
        name: seriesLabels[itemIndex] || item.name,
      }));
    if (series.type === "gauge") {
      delete series.min;
      delete series.max;
      if (Array.isArray(domains.value))
        [series.min, series.max] = domains.value;
      if (series.detail)
        series.detail.formatter = (value: any) => `${value}${units[0] || ""}`;
      if (Array.isArray(series.data) && series.data[0])
        series.data[0].name =
          tooltipLabels[0] || seriesLabels[0] || labels[0] || "";
    }
    if (series.markLine && thresholdValues.length)
      series.markLine.data = thresholdValues.map(
        (value: any, thresholdIndex: any) => {
          const original =
            (series.markLine.data && series.markLine.data[thresholdIndex]) ||
            {};
          const key = Object.prototype.hasOwnProperty.call(original, "xAxis")
            ? "xAxis"
            : "yAxis";
          return {
            ...original,
            [key]: value,
            label: {
              ...(original.label || {}),
              formatter:
                labels[thresholdIndex] ||
                `${value}${units[index] || units[0] || ""}`,
            },
          };
        },
      );
    if (!thresholdValues.length && series.markLine) delete series.markLine;
  });
  if (option.legend && seriesLabels.length) option.legend.data = seriesLabels;
  if (
    option.tooltip &&
    !["d02", "r02", "r03", "d04", "f02", "r04", "f03", "r05"].includes(
      cfg.code,
    )
  )
    option.tooltip.formatter = (params: any) => {
      const items = Array.isArray(params) ? params : [params];
      const heading =
        (items[0] && (items[0].axisValueLabel || items[0].name)) || "";
      return `${heading ? `<div class="font-bold text-primary-strong mb-1">${heading}</div>` : ""}${items.map((item: any, index: any) => `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">${tooltipLabels[index] || seriesLabels[index] || item.seriesName || "数值"}:</span><span class="font-mono font-bold text-primary">${item.value}${units[index] || units[0] || ""}</span></div>`).join("")}`;
    };
  return option;
}

export function applyPresetTablePresentation(
  table: ReturnType<ChartDefinition["tableDataExtractor"]>,
  { presentation, axisLabels, seriesLabels, tooltipLabels, units }: PresetPresentation,
) {
  const configuredHeaders = presentation.tableHeaders || [
    axisLabels.y || axisLabels.x,
    ...(tooltipLabels.length ? tooltipLabels : seriesLabels),
  ];
  table.headers = table.headers.map(
    (header: any, index: any) => configuredHeaders[index] || header,
  );
  table.rows = table.rows.map((row: any) =>
    row.map((value: any, index: any) => {
      if (!units[index - 1] || index === 0 || typeof value !== "string")
        return value;
      const numeric = value.match(/[+-]?(?:[0-9]+[.]?[0-9]*|[.][0-9]+)/);
      return numeric ? `${numeric[0]} ${units[index - 1]}`.trim() : value;
    }),
  );
  return table;
}

export function presetTooltipStyle(borderColor: string) {
  return {
    backgroundColor: "rgba(255, 255, 255, 0.98)",
    borderColor,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText:
      "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
  };
}

export function presetValueTooltip(borderColor: string, tooltipLabel: string, unit: string) {
  return {
    trigger: "axis",
    ...presetTooltipStyle(borderColor),
    formatter: (params: any) =>
      `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">${tooltipLabel}:</span><span class="font-mono font-bold text-primary">${params[0].value}${unit ? ` ${unit}` : ""}</span></div>`,
  };
}

export function presetCategoryValueAxes(
  d: Config,
  tokens: Config,
  { axisLabels, yDomain, seriesLabel, unit }: {
    axisLabels: Config;
    yDomain: Config;
    seriesLabel: string;
    unit: string;
  },
) {
  return {
    xAxis: {
      type: "category",
      name: axisLabels.x || "类别",
      nameLocation: "middle",
      nameGap: 20,
      nameTextStyle: tokens.axisTitleStyleX,
      data: d.categories,
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      ...yDomain,
      name: axisLabels.y || `${seriesLabel}${unit ? ` (${unit})` : ""}`,
      nameLocation: "end",
      nameTextStyle: tokens.axisTitleStyleY,
      axisLabel: {
        formatter: (value: any) => `${value}${unit ? ` ${unit}` : ""}`,
      },
      splitLine: { lineStyle: { color: tokens.palette.gridline } },
    },
  };
}
