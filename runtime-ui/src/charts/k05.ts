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
  code: "k05",
  optionBuilder: (d: any, gran: any, tokens: any, cfg: any = {}) => {
    const settings = readPresetOptionPresentation(cfg);
    const option: Config = {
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
          label: {
            show: true,
            position: "inside",
            formatter: "{b}\n{c}%",
            color: "#FFF",
            fontSize: 11,
            fontWeight: 600,
          },
          data: d.shares,
        },
      ],
    };
    return applyPresetPresentation(option, cfg, settings);
  },
  tableDataExtractor: (d: any, gran: any, cfg: any = {}) => {
    const settings = readPresetTablePresentation(cfg);
    const { units, totals } = settings;
    const table = {
      headers: ["市场航网类型", "客运收入配比", "年创收预估"],
      rows: d.shares.map((s: any) => [
        s.name.split(" ")[0],
        `${s.value}%`,
        `${((s.value / 100) * (Array.isArray(totals) ? totals[0] : (totals.value ?? 0))).toFixed(1)}${units[1] ? ` ${units[1]}` : ""}`,
      ]),
    };
    return applyPresetTablePresentation(table, settings);
  },
};
export default definition;
