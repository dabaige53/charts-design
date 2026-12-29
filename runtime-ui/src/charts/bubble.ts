import { registerLayout, registerUpdateLifecycle } from "echarts";
import type { Config } from "../types";

function weight(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Keep a common scale across color groups. A new callback per layout keeps
// charts that share an option independent when their grids resize.
function diameter(maximum: number, limit: number) {
  const size = (point: unknown[]) => {
    const ratio = maximum > 0 ? weight(point[2]) / maximum : 0;
    return Math.min(limit, Math.max(4, limit * Math.sqrt(ratio)));
  };
  return Object.assign(size, { bubbleMaximum: maximum });
}

export function bubbleSize(series: Config[]) {
  let maximum = 0;
  for (const group of series)
    for (const point of group.data)
      maximum = Math.max(maximum, weight((point.value ?? point)[2]));
  return diameter(maximum, 80);
}

// ECharts resolves the axes before evaluating symbolSize. Leave authored
// sizes and ordinary scatter plots untouched.
registerLayout({
  seriesType: "scatter",
  reset(series) {
    const option: Config = series.option;
    const maximum = option.symbolSize?.bubbleMaximum;
    const grid = series.coordinateSystem;
    if (maximum == null || grid?.type !== "cartesian2d" || !grid.getAxis) return;
    const span = (axis: string) => {
      const [start, end] = grid.getAxis!(axis).getExtent();
      return Math.abs(end - start);
    };
    option.symbolSize = diameter(maximum, Math.min(span("x"), span("y")) / 2);
  },
});

// Keep the data indices intact across color groups and reused symbols.
// Stay within one z2 level so labels and hover emphasis remain above the bubbles.
registerUpdateLifecycle("series:layoutlabels", model => {
  model.eachSeriesByType("scatter", series => {
    if ((series.option as Config).symbolSize?.bubbleMaximum == null) return;
    const data = series.getData();
    data.eachItemGraphicEl((element, index) => {
      const path = (element as Config).getSymbolPath?.();
      const size = data.getItemVisual(index, "symbolSize");
      if (path && typeof size === "number") path.z2 = 100 + 1 / (1 + size);
    });
  });
});
