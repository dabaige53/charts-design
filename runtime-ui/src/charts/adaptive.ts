// Preserved chart behavior migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e.
/* Width-aware presentation fixes applied after every original option builder.
 *
 * The 40 original builders were tuned for wide two-column cards. Layout
 * templates now place charts in 4-, 6-, 8- and 12-column cells and on phones,
 * so each option is adjusted to its actual canvas width. Adjustments only
 * trigger when content would not fit, and never change data or series. */
import { chartFontFamily, createTextMeasure, fitTypography, plainValueLabel, type MeasureText } from "./typography";
import "./scatter";
import { prepareBars } from "./bar-layout";

const list: any = (value: any) =>
  value == null ? [] : Array.isArray(value) ? value : [value];

// Only layout-owned components are writable. Keep payloads shared until an
// individual item needs a new label or graph coordinates.
function copyForLayout(source: any) {
  const option = { ...source };
  const copy = (item: any) => item && { ...item };
  for (const key of ["xAxis", "yAxis", "radar", "legend", "tooltip", "grid", "series"]) {
    const value = source[key];
    if (value) option[key] = Array.isArray(value) ? value.map(copy) : copy(value);
  }
  return option;
}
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
function fitPresentation(option: any, scale: number) {
  // Keep horizontal charts' category axes at the grid edge when values cross zero.
  const xs = list(option.xAxis);
  const ys = list(option.yAxis);
  for (const y of ys) {
    if (y.type !== "category" || y.axisLine?.onZero != null) continue;
    if (xs.some((x: any) => x.type === "value" && (x.gridIndex ?? 0) === (y.gridIndex ?? 0)))
      y.axisLine = { ...y.axisLine, onZero: false };
  }
  for (const axis of [...xs, ...ys]) {
    axis.axisLabel.hideOverlap ??= true;
    axis.nameGap = (axis.nameGap ?? 15) * scale;
    if (axis.type === "category")
      axis.axisLabel = { width: null, overflow: "none", rotate: 0, ...axis.axisLabel };
  }
  for (const legend of list(option.legend)) {
    legend.type ||= "plain";
    legend.itemWidth = (legend.itemWidth ?? 25) * scale;
    legend.itemHeight = (legend.itemHeight ?? 14) * scale;
    legend.itemGap = (legend.itemGap ?? 10) * scale;
  }
  for (const series of list(option.series)) {
    if (series.type === "line") {
      series.showSymbol ??= true;
      series.showAllSymbol ??= "auto";
      for (const axis of [xs[series.xAxisIndex ?? 0], ys[series.yAxisIndex ?? 0]])
        if (axis?.type === "category")
          axis.axisTick = { show: true, interval: "auto", ...axis.axisTick };
    }
    for (const key of ["barWidth", "barMaxWidth", "barMinWidth"])
      if (typeof series[key] === "number") series[key] = Math.max(1, series[key] * scale);
    if (series.autoScatter) {
      series.autoScatter = series.symbolSize == null;
      series.autoScatterBorder = series.itemStyle?.borderWidth == null;
    } else if (typeof series.symbolSize === "number")
      series.symbolSize = Math.max(2, series.symbolSize * scale);
    if (typeof series.lineStyle?.width === "number")
      series.lineStyle = { ...series.lineStyle, width: Math.max(1, series.lineStyle.width * scale) };
  }
  for (const grid of list(option.grid)) {
    if (grid.outerBoundsMode === "same") continue;
    for (const side of ["left", "right", "top", "bottom"])
      if (typeof grid[side] === "number") grid[side] *= scale;
  }
}

function measureLegend(option: any, width: number, height: number, measure: MeasureText) {
  const space = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const legend of list(option.legend)) {
    if (!legend || legend.show === false) continue;
    const series = list(option.series);
    const source = legend.data ?? (series.length === 1 && ["pie", "funnel"].includes(series[0]?.type)
      ? list(series[0].data) : series);
    const names = source.map((item: any) => typeof item === "object" ? item?.name : item).filter(Boolean);
    const padding = legend.padding ?? 5;
    let total = 0, longest = 0;
    for (const name of names) {
      const length = measure(name, legend.textStyle) + legend.itemWidth + 5;
      total += length + legend.itemGap;
      longest = Math.max(longest, length);
    }
    if (legend.orient === "vertical") {
      const side = legend.right != null || legend.left === "right" ? "right" : "left";
      const pad = Array.isArray(padding) ? padding[1] + (padding[3] ?? padding[1]) : 2 * padding;
      space[side] = Math.max(space[side], margin(legend[side], width, 0) + longest + pad);
      continue;
    }
    if (legend.type !== "scroll" && total > width - 24)
      Object.assign(legend, { type: "scroll", pageIconSize: 10 });
    const side = legend.bottom != null || legend.top === "bottom" ? "bottom" : "top";
    const pad = Array.isArray(padding) ? padding[0] + (padding[2] ?? padding[0]) : 2 * padding;
    const row = Math.max(legend.itemHeight, legend.textStyle.lineHeight ?? legend.textStyle.fontSize,
      legend.type === "scroll" ? legend.pageIconSize ?? 15 : 0);
    space[side] = Math.max(space[side], margin(legend[side], height, 0) + pad + row);
  }
  return space;
}

function measureOutside(option: any, width: number, measure: MeasureText) {
  const outside = { top: 0, bottom: 0, left: 0, right: 0 };
  for (const series of list(option.series)) {
    const style = series.label;
    if (!style?.show) continue;
    const side: string = style.position;
    const gap = style.distance ?? 5;
    if (side === "top" || side === "bottom") {
      outside[side] = Math.max(outside[side], (style.lineHeight ?? style.fontSize) + gap);
    } else if (side === "left" || side === "right") {
      let longest = 0;
      // The preset font uses equal-width digits. Keep signs separate and
      // measure unknown formatters and non-integer values exactly.
      const plain = (style.formatter == null || style.formatter === "{c}" || style.formatter === plainValueLabel)
        && (style.fontFamily ?? option.textStyle.fontFamily) === chartFontFamily;
      let positive = -Infinity, negative = Infinity;
      const items = series.data ?? [];
      for (let dataIndex = 0; dataIndex < items.length; dataIndex++) {
        const data = items[dataIndex];
        const value = label(data);
        if (value == null) continue;
        if (plain && Number.isSafeInteger(value)) {
          if (value < 0) negative = Math.min(negative, value);
          else positive = Math.max(positive, value);
          continue;
        }
        const text = typeof style.formatter === "function"
          ? style.formatter({ value, data, dataIndex, seriesName: series.name })
          : String(style.formatter ?? "{c}").replaceAll("{c}", String(value));
        longest = Math.max(longest, measure(text, style));
      }
      if (positive >= 0) longest = Math.max(longest, measure(positive, style));
      if (negative < 0) longest = Math.max(longest, measure(negative, style));
      outside[side] = Math.max(outside[side], Math.min(width * 0.32, Math.ceil(longest) + gap));
    }
  }
  return outside;
}

function categoryWidth(axis: any, measure: MeasureText, limit = Infinity) {
  if (axis?.type !== "category" || axis.axisLabel.show === false) return 0;
  let longest = 0;
  for (const item of axis.data ?? []) {
    longest = Math.max(longest, measure(label(item), axis.axisLabel));
    if (longest >= limit) break;
  }
  return longest;
}

// Reserve only components outside native axis bounds. Both candidate grids
// use the same text measurements and respect explicitly configured margins.
function resolveGrid(option: any, width: number, height: number, legend: ReturnType<typeof measureLegend>,
  outside: ReturnType<typeof measureOutside>, safety: number, zoom: any) {
  if (!option.grid || option.grid.outerBoundsMode !== "same" || !option.xAxis || !option.yAxis) return option.grid;
  const grid = { ...option.grid };
  const edge = 4;
  const space = { ...legend };
  for (const slider of list(zoom)) {
    if (slider.type !== "slider" || slider.show === false) continue;
    if (slider.orient === "vertical" || slider.yAxisIndex != null) {
      space.right = Math.max(space.right, margin(slider.right, width, 0) + margin(slider.width, width, 30) + edge);
    } else {
      if (slider.id === "category-window") space.right = Math.max(space.right, safety);
      space.bottom = Math.max(space.bottom, margin(slider.bottom, height, 0) + margin(slider.height, height, 30) + edge);
    }
  }
  const toolbox = option.toolbox;
  if (toolbox?.show && toolbox.right != null) {
    const padding = typeof toolbox.padding === "number" ? toolbox.padding : 5;
    space.right = Math.max(space.right, margin(toolbox.right, width, 0) + (toolbox.itemSize ?? 15) + 2 * padding);
  }

  for (const side of ["top", "bottom", "left", "right"] as const)
    grid[side] ??= edge + space[side] + outside[side];
  return grid;
}

function containAxisNames(option: any) {
  for (const axis of list(option.xAxis)) {
    if (axis.show === false || !axis.name) continue;
    axis.nameLocation = "middle";
    axis.nameTextStyle.textMargin ??= [5, 3];
  }
  // Keep dedicated multi-panel and heatmap geometry.
  for (const grid of list(option.grid)) {
    if (grid.containLabel !== true || !list(option.xAxis).some((axis: any) => axis.name)) continue;
    grid.containLabel = false;
    grid.outerBoundsMode = "same";
    grid.outerBoundsContain = "all";
  }
}

// splitNumber is a target, not an exact tick count. ECharts rounds intervals
// and hides any remaining collisions using the final text bounds.
function fitValueTicks(option: any, width: number, height: number) {
  const grid = option.grid;
  if (!grid || Array.isArray(grid)) return;
  const xs = list(option.xAxis).filter((a: any) => a.show !== false);
  const ys = list(option.yAxis).filter((a: any) => a.show !== false);
  if (!xs.length || !ys.length) return;
  const nameHeight = (a: any) => a.name ? a.nameTextStyle.fontSize + a.nameGap : 0;
  const tickHeight = (a: any) => a.axisLabel.show === false ? 0 :
    (a.axisLabel.lineHeight ?? a.axisLabel.fontSize) + (a.axisLabel.margin ?? 8);
  const vertical = height - margin(grid.top, height, 0) - margin(grid.bottom, height, 0)
    - Math.max(...xs.map((a: any) => tickHeight(a) + nameHeight(a)))
    - Math.max(...ys.map(nameHeight));
  const horizontal = width - margin(grid.left, width, 0) - margin(grid.right, width, 0)
    - Math.max(...ys.map((a: any) => a.type === "category"
      ? margin(a.axisLabel.width, width, 0) : 0));
  function fit(axis: any, span: number, spacing: number) {
    if ((axis.type ?? "value") !== "value" || axis.interval != null ||
        axis.axisLabel.show === false || axis.alignTicks) return;
    axis.splitNumber = Math.min(axis.splitNumber ?? 5, Math.max(2, Math.floor(span / spacing)));
    if (axis.splitNumber <= 2 && span >= spacing) {
      axis.axisLabel.showMinLabel ??= true;
      axis.axisLabel.showMaxLabel ??= true;
    }
  }
  for (const axis of ys) fit(axis, vertical, (axis.axisLabel.lineHeight ?? axis.axisLabel.fontSize) + 6);
  for (const axis of xs) fit(axis, horizontal, axis.axisLabel.fontSize * 5);
}

export function adaptOption(source: any, width: any, height = 320, compact = false) {
  if (!source || typeof source !== "object" || !(width > 0)) return source;
  const option = copyForLayout(source);
  // 1. Resolve styles from the canvas alone.
  const lines = list(option.series).filter((series: any) => series.type === "line");
  for (const series of lines) {
    series.label = { show: lines.length === 1, ...series.label };
  }
  fitTypography(option, width, height);
  for (const series of list(option.series))
    if (series.type === "heatmap") {
      series.fitCellLabels = series.label.show === true;
      series.cellLabelEmphasis = series.emphasis?.label?.show ?? series.label.show;
    }
  fitPresentation(option, Math.max(0.4, Math.min(compact ? 1 : 2.5, width / 560, height / 320)));
  const bars = prepareBars(source, option, width);

  // 2. Measure formatted text before choosing a window.
  const measure = createTextMeasure(option.textStyle);
  const legend = measureLegend(option, width, height, measure);
  // Estimate both mirrored panels against one frame so they share a single window.
  const frame = bars?.mirrored ? { ...option, grid: { outerBoundsMode: "same" } } : option;
  const outside = frame.grid?.outerBoundsMode === "same" ? measureOutside(option, width, measure) : null;
  const axes = bars?.measureAxes(measure) ?? 0;
  const xAxes = list(option.xAxis);
  const category = xAxes[0];
  const size = category?.axisLabel?.fontSize ?? 0;
  const widths = new Map<object, number>();
  if (!bars && !option.dataZoom)
    for (const axis of xAxes)
      if (axis?.type === "category" && !axis.axisLabel.rotate) widths.set(axis, categoryWidth(axis, measure));
  const longest = bars && !bars.horizontal ? categoryWidth(category, measure, 5 * size) : 0;

  // 3. Estimate space with and without a slider. Never render a probe chart.
  const safety = Math.min(2 * size, Math.max(0, (longest - size) / 2));
  const gridFor = (zoom: any) => outside ? resolveGrid(frame, width, height, legend, outside, safety, zoom) : option.grid;
  const grid = gridFor(bars ? [] : option.dataZoom);

  // 4. Choose the window before rendering, accounting for the slider only if needed.
  if (bars) {
    const span = bars.horizontal
      ? height - margin(grid.top, height, 0) - margin(grid.bottom, height, 0) - axes
      : width - margin(grid.left, width, 0) - margin(grid.right, width, 0) - axes;
    option.dataZoom = bars.zoom(span);
    const bounds = option.dataZoom.length ? gridFor(option.dataZoom) : grid;
    if (!bars.horizontal && option.dataZoom.length) {
      const extra = margin(bounds.right, width, 0) - margin(grid.right, width, 0);
      if (extra > 0) option.dataZoom = bars.zoom(span - extra);
    }
    if (bars.mirrored) {
      const panelWidth = (width - bounds.left - bounds.right) / 2;
      const authored = list(bars.gridOverrides);
      option.grid = option.grid.map((panel: any, i: number) => ({
        ...panel, top: bounds.top, bottom: bounds.bottom, width: panelWidth,
        ...(i ? { right: bounds.right } : { left: bounds.left }), ...authored[i],
      }));
    } else option.grid = bounds;
  } else if (option.grid) option.grid = grid;
  containAxisNames(option);
  fitValueTicks(option, width, height);
  const grids = list(option.grid);
  for (const series of list(option.series)) {
    if (series?.type === "funnel" && series.orient !== "horizontal") {
      if (series.label?.position === "right" && series.width == null) {
        series.left ??= Math.max(8, width * 0.06);
        series.right ??= Math.min(width * 0.6, Math.max(116, width * 0.22));
      }
      // Cap the widest stage, excluding the gutter for the outside labels.
      const bodyHeight = margin(series.height, height,
        height - margin(series.top, height, 0) - margin(series.bottom, height, 0));
      const bodyWidth = margin(series.width, width,
        width - margin(series.left, width, 0) - margin(series.right, width, 0));
      series.maxSize = Math.max(0, Math.min(bodyHeight, margin(series.maxSize, bodyWidth, bodyWidth)));
    }
    if (series?.type !== "graph" || !series.data?.length) continue;
    if (series.layout === "force" && series.zoom == null) {
      // Estimate the network footprint before force iteration. Reserve room for right-hand labels.
      const available = Math.max(1, Math.min(width - 96, height - 40));
      series.zoom = Math.min(1, available / (100 * Math.sqrt(series.data.length)));
    }
    // Ordered flow nodes wrap into a readable snake on narrower cards.
    if (series.layout === "none") {
      const columns: any = Math.max(
          1,
          Math.min(series.data.length, Math.floor(width / 190)),
        ),
        rows: any = Math.ceil(series.data.length / columns);
      series.data = series.data.map((item: any, i: number) => {
        const row: any = Math.floor(i / columns),
          col: any = i % columns;
        return { ...item, x: (row % 2 ? columns - 1 - col : col) * 210,
          y: row * 160, symbolSize: [Math.min(150, width - 36), 100] };
      });
      Object.assign(series, {
        left: columns === 1 ? "50%" : 82,
        right: columns === 1 ? "50%" : 82,
        top: rows === 1 ? "45%" : 65,
        bottom: rows === 1 ? "45%" : 65,
      });
    }
  }
  // Keep crowded category labels centered on their ticks, including the endpoints.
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
      const slot = plot / axis.data.length;
      const longest = widths.get(axis) ?? 0;
      if (longest <= slot - 6) continue;
      Object.assign(axis.axisLabel, {
        align: "center", alignMinLabel: "center", alignMaxLabel: "center",
        width: axis.axisLabel.width ?? Math.min(Math.ceil(longest), Math.floor(plot * 0.4), 120),
        overflow: "truncate", ellipsis: "…", hideOverlap: true,
        interval: axis.axisLabel.interval ?? "auto",
      });
    }
  // ECharts owns label collisions, including series with per-item labels.
  for (const series of list(option.series)) series.labelLayout ??= { hideOverlap: true };
  return option;
}
