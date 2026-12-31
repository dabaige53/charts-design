import { presetTable } from "./presentation";
// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import type { ChartDefinition } from "./types";
import { heatmapOption } from "./heatmap";

const definition: ChartDefinition = {
  code: "f03",
  optionBuilder: (d, _gran, tokens, cfg = {}) =>
    heatmapOption({
      columns: d.months, rows: d.cohorts, cells: d.matrix,
      heading: (month, cohort) => `${cohort} ➔ ${month}`,
      suffix: "%",
      lowColor: "#DCE8F0",
    }, tokens, cfg.presentation),
  tableDataExtractor: presetTable((d, gran) => {
    return {
      headers: ["分组", ...d.months],
      rows: d.cohorts.map((cohort: any, rowIndex: any) => [
        cohort,
        ...d.months.map((month: any, columnIndex: any) => {
          const cell = d.matrix.find(
            (item: any) => item[0] === columnIndex && item[1] === rowIndex,
          );
          return cell ? cell[2] : null;
        }),
      ]),
    };
  }),
};
export default definition;
