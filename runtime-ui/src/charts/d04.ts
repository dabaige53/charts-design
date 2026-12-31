import { presetTable } from "./presentation";
// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import type { ChartDefinition } from "./types";
import { heatmapOption } from "./heatmap";

const definition: ChartDefinition = {
  code: "d04",
  optionBuilder: (d, _gran, tokens, cfg = {}) =>
    heatmapOption({
      columns: d.hours, rows: d.days, cells: d.data,
      heading: (hour, day) => `${day} · ${hour}`,
    }, tokens, cfg.presentation),
  tableDataExtractor: presetTable((d, gran) => {
    return {
      headers: ["纵向维度", "横向维度", "数值"],
      rows: d.data.map((cell: any) => [
        d.days[cell[1]],
        d.hours[cell[0]],
        cell[2],
      ]),
    };
  }),
};
export default definition;
