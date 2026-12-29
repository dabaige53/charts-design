import { presetTable } from "./presentation";
// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import type { ChartDefinition } from "./types";
import { heatmapOption } from "./heatmap";

const definition: ChartDefinition = {
  code: "r03",
  optionBuilder: (d, _gran, tokens, cfg = {}) =>
    heatmapOption({
      columns: d.dimensions, rows: d.dimensions, cells: d.matrix,
      heading: (x, y) => `${x} ✕ ${y}`,
      format: value => value.toFixed(2),
    }, tokens, cfg.presentation),
  tableDataExtractor: presetTable((d, gran) => {
    return {
      headers: ["行维度", "列维度", "数值"],
      rows: d.matrix.map((cell: any) => [
        d.dimensions[cell[1]],
        d.dimensions[cell[0]],
        cell[2],
      ]),
    };
  }),
};
export default definition;
