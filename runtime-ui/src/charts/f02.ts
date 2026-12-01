// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import {
  applyPresetPresentation,
  applyPresetTablePresentation,
  presetTooltipStyle,
} from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "f02",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const domains = presentation.domains || {};
    const option: Config = {
      tooltip: {
        trigger: "item",
        triggerOn: "mousemove",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params.data.source ? params.data.source + " ➔ " + params.data.target : params.name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">${tooltipLabels[0]}:</span><span class="font-mono font-bold text-primary">${params.value ?? "-"}${units[0] || ""}</span></div>`,
      },
      series: [
        {
          type: "sankey",
          left: "8%",
          right: "12%",
          top: 25,
          bottom: 25,
          nodeWidth: 16,
          nodeGap: 14,
          emphasis: { focus: "adjacency" },
          data: d.nodes,
          links: d.links,
          lineStyle: { color: "source", curveness: 0.5, opacity: 0.18 },
          label: { color: tokens.palette.ink, fontSize: 11, fontWeight: 700 },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, presentation, {
      axisLabels, seriesLabels, tooltipLabels, units, labels, domains,
    });
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const thresholds = presentation.thresholds || {};
    const totals = presentation.totals || {};
    const table = {
      headers: ["资金流入源", "资金流向端", "金额体量 (亿元)"],
      rows: d.links.map((l: any) => [l.source, l.target, `¥${l.value} 亿`]),
    };
    return applyPresetTablePresentation(table, presentation, {
      axisLabels, seriesLabels, tooltipLabels, units,
    });
  },
};
export default definition;
