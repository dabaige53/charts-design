// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { applyPresetPresentation } from "./presentation";
import type { ChartDefinition } from "./types";
import type { Config } from "../types";
const definition: ChartDefinition = {
  code: "k04",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const presentation = cfg.presentation || {};
    const axisLabels = presentation.axisLabels || {};
    const seriesLabels = presentation.seriesLabels || [];
    const tooltipLabels = presentation.tooltipValueLabels || seriesLabels;
    const units = presentation.units || [];
    const labels = presentation.labels || [];
    const domains = presentation.domains || {};
    const option: Config = {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        backgroundColor: "rgba(255, 255, 255, 0.98)",
        borderColor: tokens.palette.rule,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText:
          "box-shadow: 0 4px 14px rgba(18, 59, 93, 0.08); border-radius: 6px;",
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div><div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">延误频次:</span><span class="font-mono font-bold text-primary">${params[0].value} 架次</span></div><div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">累计贡献率:</span><span class="font-mono font-bold text-positive">${params[1].value}%</span></div>`,
      },
      legend: {
        top: 0,
        left: "center",
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 20,
        data: ["延误架次", "累计占比曲线"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      grid: { top: 52, bottom: 38, left: 10, right: 18, containLabel: true },
      xAxis: { type: "category", data: d.causes, axisTick: { show: false } },
      yAxis: [
        {
          type: "value",
          max: 600,
          name: "延误架次",
          nameLocation: "end",
          nameTextStyle: tokens.axisTitleStyleY,
          axisLabel: { formatter: "{value}" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
        {
          type: "value",
          min: 0,
          max: 115,
          name: "累计 (%)",
          nameLocation: "end",
          nameTextStyle: {
            color: tokens.palette.inkSubtle,
            fontSize: 10,
            align: "right",
            padding: [0, 0, 6, 0],
          },
          axisLabel: { formatter: "{value}%" },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "延误架次",
          type: "bar",
          barWidth: 22,
          data: d.counts,
          itemStyle: { color: tokens.palette.primary },
        },
        {
          name: "累计占比曲线",
          type: "line",
          yAxisIndex: 1,
          data: d.cumPercent,
          lineStyle: { color: tokens.palette.positive, width: 2.5 },
          itemStyle: {
            color: tokens.palette.positive,
            borderColor: "#FFF",
            borderWidth: 2,
          },
          label: {
            show: true,
            position: "top",
            formatter: "{c}%",
            color: tokens.palette.positive,
            fontSize: 10,
            fontWeight: 600,
          },
          markLine: {
            symbol: "none",
            lineStyle: {
              type: "dashed",
              color: tokens.palette.positive,
              width: 1.5,
            },
            data: [
              {
                yAxis: 80,
                label: {
                  formatter: "  80% 核心诱因界线",
                  position: "insideStartTop",
                  color: tokens.palette.positive,
                  fontSize: 10,
                  fontWeight: 600,
                  padding: [2, 6],
                  backgroundColor: "#FFFFFF",
                  borderColor: tokens.palette.positive,
                  borderWidth: 1,
                  borderRadius: 4,
                },
              },
            ],
          },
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
      headers: [
        "延误主因分类",
        "发生频次 (架次)",
        "累计占比 (%)",
        "帕累托判定",
      ],
      rows: d.causes.map((c: any, i: any) => [
        c,
        `${d.counts[i]} 架次`,
        `${d.cumPercent[i]}%`,
        d.cumPercent[i] <= (thresholds.primaryShare ?? -Infinity)
          ? labels[0] || ""
          : labels[1] || "",
      ]),
    };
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
  },
};
export default definition;
