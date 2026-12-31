import { registerLayout } from "echarts";
import type { Config } from "../types";

// Color groups on the same axes share the available area and a single point size.
registerLayout({
  seriesType: "scatter",
  overallReset(model) {
    const plots = new Map<object, { width: number; height: number; count: number; groups: Config[] }>();
    model.eachSeriesByType("scatter", series => {
      const option: Config = series.option;
      const grid = series.coordinateSystem;
      if (!option.autoScatter || grid?.type !== "cartesian2d" || !grid.getAxis) return;
      let plot = plots.get(grid);
      if (!plot) {
        const [x0, x1] = grid.getAxis("x").getExtent();
        const [y0, y1] = grid.getAxis("y").getExtent();
        plot = { width: Math.abs(x1 - x0), height: Math.abs(y1 - y0), count: 0, groups: [] };
        plots.set(grid, plot);
      }
      plot.count += series.getData().count();
      plot.groups.push(option);
    });
    for (const { width, height, count, groups } of plots.values()) {
      const sizeLimit = Math.min(width, height) * 0.08;
      const densityLimit = Math.sqrt(width * height / Math.max(count, 1)) * 0.3;
      const size = Math.max(4, Math.min(14, sizeLimit, densityLimit));
      for (const option of groups) {
        option.symbolSize = size;
        if (option.autoScatterBorder)
          option.itemStyle.borderWidth = Math.max(0.5, Math.min(2, size * 0.15));
      }
    }
  },
});
