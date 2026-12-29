// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presetCategoryValueAxes, presetValueTooltip } from "./presentation";
import type { ChartDefinition } from "./types";
const definition: ChartDefinition = {
  code: "c01",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabel = (presentation.seriesLabels || ["数值"])[0];
    const tooltipLabel = (presentation.tooltipValueLabels || [seriesLabel])[0];
    const detailUnit = (presentation.units || [cfg.unit || ""])[0];
    const yDomain = (presentation.domains || {}).y || {};
    return {
      ...tokens.commonOption,
      tooltip: presetValueTooltip(tokens.palette.rule, tooltipLabel, detailUnit),
      ...presetCategoryValueAxes(d, tokens, { axisLabels, yDomain, seriesLabel }),
      series: [
        {
          name: seriesLabel,
          type: "bar",
          data: d.values,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "top",
            distance: 6,
            formatter: (params: any) =>
              `${params.value}`,
            color: tokens.palette.ink,
          },
        },
      ],
    };
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabel = (presentation.seriesLabels || ["数值"])[0];
    const unit = (presentation.units || [cfg.unit || ""])[0];
    return {
      headers: presentation.tableHeaders || [
        axisLabels.x || "类别",
        `${seriesLabel}${unit ? ` (${unit})` : ""}`,
      ],
      rows: d.categories.map((c: any, i: any) => [
        c,
        `${d.values[i]}${unit ? ` ${unit}` : ""}`,
      ]),
    };
  },
};
export default definition;
