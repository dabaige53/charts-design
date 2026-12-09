// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "k03",
  optionBuilder: (d, gran, tokens) => {
    return {
      tooltip: {
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) =>
          `<div class="font-bold text-primary-strong mb-1">${params.name}</div><div class="flex items-center justify-between gap-4"><span class="text-ink-muted">机队估值净额:</span><span class="font-mono font-bold text-primary">¥${params.value} 亿元</span></div>`,
      },
      series: [
        {
          type: "treemap",
          width: "92%",
          height: "84%",
          top: 15,
          bottom: 15,
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          itemStyle: { borderColor: "#FFF", borderWidth: 2, gapWidth: 2 },
          color: [
            "#0B2A42",
            "#123B5D",
            "#2B5578",
            "#4A7296",
            "#6F91B0",
            "#9BB5CC",
          ],
          data: d.assets,
        },
      ],
    };
  },
  tableDataExtractor: (d, gran) => {
    return {
      headers: ["机型机队", "在册资产估值 (亿元)", "资产占比"],
      rows: d.assets.map((a: any) => {
        const total = d.assets.reduce(
          (sum: any, item: any) => sum + item.value,
          0,
        );
        return [
          a.name,
          a.value,
          total ? `${((a.value / total) * 100).toFixed(1)}%` : "0.0%",
        ];
      }),
    };
  },
});
