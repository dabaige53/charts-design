// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import {
  applyPresetPresentation,
  applyPresetTablePresentation,
  presetTooltipStyle,
  readPresetOptionPresentation,
  readPresetTablePresentation,
} from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "r04",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const { tooltipLabels, units } = settings;
    const option: Config = {
      tooltip: {
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params.name}</div><div class="text-xs text-ink-muted">${tooltipLabels[0]}${params.value == null ? "" : `: ${params.value}${units[0] || ""}`}</div>`,
      },
      series: [
        {
          type: "graph",
          layout: "force",
          force: { repulsion: 220, edgeLength: [60, 120] },
          data: d.nodes,
          links: d.links,
          roam: true,
          label: {
            show: true,
            position: "right",
            formatter: "{b}",
            color: tokens.palette.ink,
            fontSize: 10,
            fontWeight: 600,
          },
          lineStyle: { color: tokens.palette.primary, curveness: 0.2 },
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const { labels, thresholds } = settings;
    const table = {
      headers: ["枢纽机场节点", "辐射航线数", "节点等级"],
      rows: d.nodes.map((n: any) => [
        n.name,
        n.symbolSize > (thresholds.primaryNodeSize ?? Infinity)
          ? labels[0] || ""
          : labels[1] || "",
        n.symbolSize > (thresholds.primaryNodeSize ?? Infinity)
          ? labels[2] || ""
          : labels[3] || "",
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;
