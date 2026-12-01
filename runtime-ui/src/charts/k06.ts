// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import {
  applyPresetPresentation,
  applyPresetTablePresentation,
  presetTooltipStyle,
} from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "k06",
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
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: "{b}: {c}% 航网体量",
      },
      series: [
        {
          type: "sunburst",
          radius: ["15%", "85%"],
          center: ["50%", "52%"],
          data: d.hierarchy,
          label: { rotate: "radial", fontSize: 10, color: "#FFF" },
          itemStyle: { borderColor: "#FFF", borderWidth: 2 },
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
      headers: ["父级", "节点", "层级", "数值"],
      rows: (() => {
        const rows: any[][] = [];
        const visit = (nodes: any, parent: any = "", depth: any = 0) =>
          nodes.forEach((node: any) => {
            if (Array.isArray(node.children) && node.children.length)
              visit(node.children, node.name, depth + 1);
            else rows.push([parent, node.name, depth, node.value]);
          });
        visit(d.hierarchy);
        return rows;
      })(),
    };
    return applyPresetTablePresentation(table, presentation, {
      axisLabels, seriesLabels, tooltipLabels, units,
    });
  },
};
export default definition;
