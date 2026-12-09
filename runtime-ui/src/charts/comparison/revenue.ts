import {
  applyPresetPresentation,
  applyPresetTablePresentation,
  presetTooltipStyle,
  readPresetOptionPresentation,
  readPresetTablePresentation,
} from "../presentation";
import type { ChartDefinition } from "../types";
import type { Config } from "../../types";

type RevenueComparison = {
  code: string;
  fields: [string, string];
  labels: [string, string];
  axisTitle: string;
  max: number;
  baselineStyle: (tokens: Config) => Config;
  differenceHeader: string;
  percentHeader: string;
  percent: (baseline: number, current: number) => number;
  tooltipSummary: (baseline: number, current: number) => [string, string];
};

export function revenueComparison(chart: RevenueComparison): ChartDefinition {
  const [baselineField, currentField] = chart.fields;
  const [baselineLabel, currentLabel] = chart.labels;
  return {
    code: chart.code,
    optionBuilder: (data, _grain, tokens, config = {}) => {
      const option: Config = {
        ...tokens.commonOption,
        tooltip: {
          trigger: "axis",
          ...presetTooltipStyle(tokens.palette.rule),
          formatter: (params: any) => {
            const [summaryLabel, summaryValue] = chart.tooltipSummary(params[0].value, params[1].value);
            let res = `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div>`;
            res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">${baselineLabel}:</span><span class="font-mono font-bold text-ink-muted">¥${params[0].value} 亿</span></div>`;
            res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">${currentLabel}:</span><span class="font-mono font-bold text-primary">¥${params[1].value} 亿</span></div>`;
            res += `<div class="flex items-center justify-between gap-4 py-0.5 border-t border-slate-100 mt-1 pt-1"><span class="text-ink-muted">${summaryLabel}:</span><span class="font-mono font-bold text-positive">${summaryValue}</span></div>`;
            return res;
          },
        },
        legend: {
          top: 0,
          right: 12,
          orient: "horizontal",
          icon: "rect",
          itemWidth: 10,
          itemHeight: 10,
          itemGap: 14,
          data: [...chart.labels],
          textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
        },
        xAxis: { type: "category", data: data.clusters, axisTick: { show: false } },
        yAxis: {
          type: "value",
          max: chart.max,
          name: chart.axisTitle,
          nameLocation: "end",
          nameTextStyle: tokens.axisTitleStyleY,
          axisLabel: { formatter: "{value} 亿" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
        series: [
          {
            name: baselineLabel,
            type: "bar",
            data: data[baselineField],
            ...chart.baselineStyle(tokens),
          },
          {
            name: currentLabel,
            type: "bar",
            barWidth: 16,
            data: data[currentField],
            itemStyle: { color: tokens.palette.primary },
            label: {
              show: true,
              position: "top",
              distance: 6,
              formatter: "¥{c}亿",
              color: tokens.palette.ink,
              fontSize: 10,
              fontWeight: 600,
            },
          },
        ],
      };
      return applyPresetPresentation(option, config, readPresetOptionPresentation(config));
    },
    tableDataExtractor: (data, _grain, config = {}) => {
      const table = {
        headers: [
          "航线集群", `${baselineLabel} (亿元)`, `${currentLabel} (亿元)`,
          chart.differenceHeader, chart.percentHeader,
        ],
        rows: data.clusters.map((cluster: string, index: number) => {
          const baseline = data[baselineField][index];
          const current = data[currentField][index];
          const percent = baseline ? `${chart.percent(baseline, current).toFixed(1)}%` : "0.0%";
          return [cluster, baseline, current, current - baseline, percent];
        }),
      };
      return applyPresetTablePresentation(table, readPresetTablePresentation(config));
    },
  };
}
