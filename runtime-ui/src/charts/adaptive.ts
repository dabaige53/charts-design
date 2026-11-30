// Preserved chart behavior migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e.
/* Width-aware presentation fixes applied after every original option builder.
 *
 * The 40 original builders were tuned for wide two-column cards. Layout
 * templates now place charts in 4-, 6-, 8- and 12-column cells and on phones,
 * so each option is adjusted to its actual canvas width. Adjustments only
 * trigger when content would not fit, and never change data or series. */
let context: any = null;
export function textWidth(text: any, size: any = 12, weight: any = "normal") {
  const value: any = String(text ?? "");
  if (!context && typeof document !== "undefined")
    context = document.createElement("canvas").getContext("2d");
  if (!context)
    return [...value].reduce(
      (sum: any, ch: any) => sum + (ch.charCodeAt(0) > 255 ? size : size * 0.6),
      0,
    );
  context.font = `${weight} ${size}px Inter, "PingFang SC", "Segoe UI", sans-serif`;
  return context.measureText(value).width;
}
const list: any = (value: any) =>
  value == null ? [] : Array.isArray(value) ? value : [value];
function margin(value: any, width: any, fallback: any) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.endsWith("%"))
    return (width * parseFloat(value)) / 100;
  if (typeof value === "string" && Number.isFinite(Number(value)))
    return Number(value);
  return fallback;
}
function label(value: any) {
  return value && typeof value === "object"
    ? (value.value ?? value.name ?? "")
    : value;
}
export function widthBucket(width: any) {
  return width < 400 ? "xs" : width < 560 ? "sm" : width < 760 ? "md" : "lg";
}
function fitPresentation(option: any, scale: number) {
  option.textStyle = { fontSize: 12, ...option.textStyle };
  for (const axis of [...list(option.xAxis), ...list(option.yAxis)]) {
    axis.axisLabel = { fontSize: 12, ...axis.axisLabel };
    axis.nameTextStyle = { fontSize: 12, ...axis.nameTextStyle };
    axis.nameGap = (axis.nameGap ?? 15) * scale;
    if (axis.type === "category")
      axis.axisLabel = { width: null, overflow: "none", rotate: 0, hideOverlap: false, ...axis.axisLabel };
  }
  for (const legend of list(option.legend)) {
    legend.textStyle = { fontSize: 12, ...legend.textStyle };
    legend.type ||= "plain";
    legend.itemWidth = (legend.itemWidth ?? 25) * scale;
    legend.itemHeight = (legend.itemHeight ?? 14) * scale;
    legend.itemGap = (legend.itemGap ?? 10) * scale;
  }
  for (const series of list(option.series)) {
    if (series.label) series.label = { fontSize: 12, ...series.label };
    for (const key of ["barWidth", "barMaxWidth", "barMinWidth"])
      if (typeof series[key] === "number") series[key] = Math.max(1, series[key] * scale);
    if (typeof series.symbolSize === "number")
      series.symbolSize = Math.max(2, series.symbolSize * scale);
    if (typeof series.lineStyle?.width === "number")
      series.lineStyle.width = Math.max(1, series.lineStyle.width * scale);
  }
  for (const grid of list(option.grid))
    for (const side of ["left", "right", "top", "bottom"])
      if (typeof grid[side] === "number") grid[side] *= scale;
}

function containAxisNames(option: any, height: number) {
  const xAxes = list(option.xAxis).filter((axis: any) => axis.show !== false && axis.name);
  for (const axis of xAxes) {
    axis.nameLocation = "middle";
    axis.nameTextStyle.textMargin ??= [5, 3];
  }

  const grids = list(option.grid);
  for (const [index, grid] of grids.entries()) {
    if (grid.containLabel !== true) continue;
    const belongsToGrid = (axis: any) =>
      axis.gridId != null ? axis.gridId === grid.id : (axis.gridIndex ?? 0) === index;
    const positions = new Set<string>();
    const valueSides = new Set<string>();
    const yAxes = list(option.yAxis).filter(belongsToGrid);
    for (const axis of yAxes) {
      const side = axis.position ?? (positions.has("left") ? "right" : "left");
      positions.add(side);
      if (axis.show !== false && (axis.type ?? "value") === "value") valueSides.add(side);
    }
    const hasXName = xAxes.some(belongsToGrid);
    const hasDualAxisNames = valueSides.has("left") && valueSides.has("right") &&
      (hasXName || yAxes.some((axis: any) => axis.show !== false && axis.name));
    if (!hasXName && !hasDualAxisNames) continue;

    grid.containLabel = false;
    grid.outerBoundsMode = "same";
    grid.outerBoundsContain = "all";

    if (!hasDualAxisNames) continue;
    for (const legend of list(option.legend)) {
      if (legend.show === false || legend.orient === "vertical") continue;
      const top = legend.top === "top" ? 0 : margin(legend.top, height, NaN);
      if (!Number.isFinite(top)) continue;
      const padding = legend.padding ?? 5;
      const verticalPadding = Array.isArray(padding)
        ? padding[0] + (padding[2] ?? padding[0]) : 2 * padding;
      const textHeight = legend.textStyle?.lineHeight ?? (legend.textStyle?.fontSize ?? 12);
      const rowHeight = Math.max(legend.itemHeight ?? 14, textHeight, legend.pageIconSize ?? 15);
      const minTop = top + verticalPadding + rowHeight + 6;
      if (margin(grid.top, height, 65) < minTop) grid.top = minTop;
    }
  }
}

export function adaptOption(option: any, width: any, height = 320, compact = false) {
  if (!option || typeof option !== "object" || !(width > 0)) return option;
  fitPresentation(option, Math.max(0.4, Math.min(compact ? 1 : 2.5, width / 560, height / 320)));
  containAxisNames(option, height);
  const grids: any = list(option.grid),
    xAxes: any = list(option.xAxis);
  // Ordered flow nodes wrap into a readable snake on narrower cards.
  for (const series of list(option.series))
    if (
      series?.type === "graph" &&
      series.layout === "none" &&
      series.data?.length
    ) {
      const columns: any = Math.max(
          1,
          Math.min(series.data.length, Math.floor(width / 190)),
        ),
        rows: any = Math.ceil(series.data.length / columns);
      for (const [i, item] of series.data.entries()) {
        const row: any = Math.floor(i / columns),
          col: any = i % columns;
        item.x = (row % 2 ? columns - 1 - col : col) * 210;
        item.y = row * 160;
        item.symbolSize = [Math.min(150, width - 36), 100];
      }
      Object.assign(series, {
        left: columns === 1 ? "50%" : 82,
        right: columns === 1 ? "50%" : 82,
        top: rows === 1 ? "45%" : 65,
        bottom: rows === 1 ? "45%" : 65,
      });
    }
  // Crowded category labels truncate (or rotate on very narrow slots) instead of overlapping.
  if (!option.dataZoom)
    for (const axis of xAxes) {
      if (
        !axis ||
        axis.type !== "category" ||
        !Array.isArray(axis.data) ||
        !axis.data.length ||
        axis.axisLabel?.rotate
      )
        continue;
      const grid: any = grids[axis.gridIndex || 0] || {};
      const plot: any = Math.max(
        80,
        width -
          margin(grid.left, width, width * 0.1) -
          margin(grid.right, width, width * 0.1),
      );
      const slot: any = plot / axis.data.length,
        size: any = axis.axisLabel?.fontSize || 12;
      const longest: any = Math.max(
        ...axis.data.map((item: any) => textWidth(label(item), size)),
      );
      if (longest <= slot - 6) continue;
      const next: any = { ...axis.axisLabel };
      if (slot >= 44)
        Object.assign(next, {
          width: Math.floor(slot - 6),
          overflow: "truncate",
        });
      else
        Object.assign(next, {
          rotate: 30,
          width: 72,
          overflow: "truncate",
          hideOverlap: true,
          interval: "auto",
        });
      axis.axisLabel = next;
    }
  // Legends that cannot fit on one line scroll instead of covering the plot.
  for (const legend of list(option.legend)) {
    if (
      !legend ||
      legend.show === false ||
      legend.type === "scroll" ||
      legend.orient === "vertical"
    )
      continue;
    const series: any = list(option.series);
    const names: any =
      legend.data?.map((item: any) =>
        typeof item === "object" ? item?.name : item,
      ) ||
      (series.length === 1 && ["pie", "funnel"].includes(series[0]?.type)
        ? list(series[0].data).map((item: any) => item?.name)
        : series.map((item: any) => item?.name)
      ).filter(Boolean);
    const size: any = legend.textStyle?.fontSize || 12;
    const total: any = names.reduce(
      (sum: any, name: any) =>
        sum +
        textWidth(name, size) +
        (legend.itemWidth ?? 25) +
        (legend.itemGap ?? 10) +
        5,
      0,
    );
    if (total > width - 24)
      Object.assign(legend, {
        type: "scroll",
        pageIconSize: 10,
        pageTextStyle: { fontSize: 10 },
      });
  }
  // Value labels on narrow canvases hide when they would overlap.
  if (width < 560)
    for (const series of list(option.series))
      if (series?.label?.show && !series.labelLayout)
        series.labelLayout = { hideOverlap: true };
  return option;
}
