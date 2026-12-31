import { outsidePieLabels } from "./pie";
// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "k05",
  optionBuilder: (d, gran, tokens) => {
    return {
      color: tokens.commonOption.color,
      tooltip: {
        trigger: "item",
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: "{b}: {c}% 营收配比",
      },
      series: [
        {
          type: "pie",
          radius: "65%",
          center: ["50%", "52%"],
          ...outsidePieLabels(tokens.palette.ink, true),
          data: d.shares,
        },
      ],
    };
  },
  tableDataExtractor: (d, gran, settings) => {
    const { units, totals } = settings;
    return {
      headers: ["市场航网类型", "客运收入配比", "年创收预估"],
      rows: d.shares.map((s: any) => [
        s.name.split(" ")[0],
        `${s.value}%`,
        `${((s.value / 100) * (Array.isArray(totals) ? totals[0] : (totals.value ?? 0))).toFixed(1)}${units[1] ? ` ${units[1]}` : ""}`,
      ]),
    };
  },
});
