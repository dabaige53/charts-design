import { color } from "echarts";
import type { Config } from "../types";

const shared = {
  ink: "#17212B", inkMuted: "#52606D", inkSubtle: "#52606D",
  canvas: "#FFFFFF", surfaceGround: "#F8FAFC", gridline: "#E6EAED", rule: "#C9D1D8",
};

// Preserve both role links and independent swatches when reordering categories.
function definePalette<T extends Record<string, string | string[]>>(p: T, order: (keyof T & string | `#${string}`)[]) {
  const colors = order.map(key => key.startsWith("#") ? key : String(p[key]));
  return { ...shared, ...p, colors };
}

const palettes = {
  default: definePalette({
    primaryStrong: "#0B2A42",
    primary: "#123B5D",
    secondary: "#2C6485",
    primarySoft: "#DCE8F0",
    muted: "#8C9DAE",
    positive: "#BE5950",
    negative: "#2C6485",
    attention: "#A4453C",
    sequential: ["#F0F5F9", "#8EA4B8", "#2C6485", "#123B5D", "#0B2A42"],
    diverging: ["#123B5D", "#2C6485", "#628EA8", "#BDD0DC", "#DCE8F0", "#F7F7F7", "#F5E5E7", "#D2A29D", "#BF7E78", "#A4453C", "#7A3029"],
  }, ["primary", "#628EA8", "#8EA4B8", "primarySoft", "attention", "secondary", "primaryStrong", "#BDD0DC", "#BF7E78", "muted", "#F5E5E7", "#7A3029"]),
  RdBu: definePalette({
    primaryStrong: "#053061",
    primary: "#2166AC",
    secondary: "#4393C3",
    primarySoft: "#D1E5F0",
    muted: "#8C9DAE",
    positive: "#D6604D",
    negative: "#4393C3",
    attention: "#B2182B",
    sequential: ["#F7F7F7", "#D1E5F0", "#92C5DE", "#4393C3", "#306BA6", "#053061"],
    diverging: ["#053061", "#2166AC", "#4393C3", "#92C5DE", "#D1E5F0", "#F7F7F7", "#FDDBC7", "#F4A582", "#D6604D", "#B2182B", "#67001F"],
  }, ["primary", "secondary", "#92C5DE", "#D1E5F0", "#FDDBC7", "#F4A582", "#D6604D", "#B2182B", "#67001F", "#053061", "muted", "#306BA6"]),
  BrBG: definePalette({
    primaryStrong: "#003C30",
    primary: "#01665E",
    secondary: "#35978F",
    primarySoft: "#C7EAE5",
    muted: "#8C9DAE",
    positive: "#BF812D",
    negative: "#35978F",
    attention: "#8C510A",
    sequential: ["#F5F5F5", "#C7EAE5", "#80CDC1", "#35978F", "#01665E", "#003C30"],
    diverging: ["#003C30", "#01665E", "#35978F", "#80CDC1", "#C7EAE5", "#F5F5F5", "#F6E8C3", "#DFC27D", "#BF812D", "#8C510A", "#543005"],
  }, ["primary", "secondary", "#80CDC1", "#C7EAE5", "#F6E8C3", "#DFC27D", "#BF812D", "#8C510A", "#543005", "muted", "#003C30", "#F5F5F5"]),
  PuPk: definePalette({
    primaryStrong: "#574F72",
    primary: "#8074A8",
    secondary: "#C46487",
    primarySoft: "#EDECF3",
    muted: "#9C9290",
    positive: "#C46487",
    negative: "#7C7270",
    attention: "#C799BC",
    sequential: ["#EDECF3", "#C6C1F0", "#9B93C9", "#8074A8", "#574F72"],
    diverging: ["#7C7270", "#C4C0BF", "#F7F7F7", "#E4B9C9", "#C46487"],
  }, ["primary", "secondary", "#C6C1F0", "#F498B6", "#B173A0", "#9B93C9", "#FFBED1", "#C799BC", "#DDB5D5", "#7C7270", "muted", "#C5BFBE"]),
  BuCo: definePalette({
    primaryStrong: "#304B6B",
    primary: "#466F9D",
    secondary: "#EE5358",
    primarySoft: "#E5EBF1",
    muted: "#D7B5A6",
    positive: "#EE5358",
    negative: "#3896C4",
    attention: "#C8133B",
    sequential: ["#E5EBF1", "#D1E5F0", "#92C5DE", "#3896C4", "#466F9D", "#304B6B"],
    diverging: ["#3896C4", "#A5D0E4", "#F7F7F7", "#E695A7", "#C8133B"],
  }, ["primary", "secondary", "#91B3D7", "muted", "#3896C4", "#9D7660", "#FEB5A2", "#A0D4EE", "#E9B87F", "#C8133B", "#EA8783", "#D1E5F0"]),
  GnYl: definePalette({
    primaryStrong: "#116947",
    primary: "#48924A",
    secondary: "#EF8A0C",
    primarySoft: "#E6F2E6",
    muted: "#8DBFA8",
    positive: "#FCC66D",
    negative: "#26897E",
    attention: "#EF8A0C",
    sequential: ["#EFF6EF", "#BCE1C4", "#88D180", "#54A057", "#1B7469"],
    diverging: ["#26897E", "#9DCAC5", "#F7F7F7", "#F8CA92", "#EF8A0C"],
  }, ["primary", "secondary", "#3CA8BC", "muted", "#94A323", "#88D180", "#FCC66D", "#98D9E4", "#C3CE3D", "#F7D42A", "#26897E", "#F8CA92"]),
};

export const defaultPalette = palettes.default;
export function chartPalette(id?: string) {
  if (id === undefined) return defaultPalette;
  if (typeof id !== "string" || !Object.hasOwn(palettes, id))
    throw Error(`未知图表色盘 ${id}`);
  return palettes[id as keyof typeof palettes];
}
type Palette = ReturnType<typeof chartPalette>;

function luminance(fill: string) {
  const [r, g, b] = color.parse(fill)!.slice(0, 3).map(channel => {
    const v = channel / 255;
    return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}
// Prefer white inside labels down to 3.5:1 contrast against the fill.
const blackLabelThreshold = 0.25;
export const readable = (fill: string) => luminance(fill) > blackLabelThreshold ? "#000000" : "#FFFFFF";

// Keep thin lines distinguishable against white without changing the filled swatches.
export function lineTone(fill: string) {
  while (1.05 / (luminance(fill) + .05) < 3.05)
    fill = color.lerp(.08, [fill, "#000000"])!;
  return fill;
}
function style(node: Config, key: string, values: Config) {
  node[key] = { ...node[key], ...values };
}

function paintNodes(s: Config, p: Palette) {
  const nodes = (data: Config[], start = 0): Config[] => data.map((node, j) => {
    const fill = p.colors[(start + j) % p.colors.length];
    const result: Config = { ...node, itemStyle: { ...node.itemStyle, color: fill } };
    if (s.type === "treemap" || s.type === "sunburst")
      style(result, "label", { color: readable(fill), textBorderWidth: 0 });
    if (node.children) result.children = nodes(node.children, j + 1);
    if (s.type === "radar") {
      style(result, "lineStyle", { color: fill });
      if (node.areaStyle) style(result, "areaStyle", { color: fill, opacity: .16 });
    }
    return result;
  });
  s.data = nodes(s.data);
  if (s.type === "sankey") {
    const links: Config[] = s.links;
    const sources = new Set(links.map(e => e.source));
    const targets = new Set(links.map(e => e.target));
    const hub = s.data.find((n: Config) => sources.has(n.name) && targets.has(n.name));
    const tones = new Map<string, string>();
    for (const n of s.data) {
      n.itemStyle.color = n === hub ? p.primaryStrong : lineTone(n.itemStyle.color);
      tones.set(n.name, n.itemStyle.color);
    }
    s.links = links.map(e => {
      const tone = tones.get(e.source === hub?.name ? e.target : e.source) ?? p.primary;
      return { ...e, lineStyle: { ...e.lineStyle, color: lineTone(color.lerp(.18, [tone, "#ffffff"])!), opacity: 1 } };
    });
  }
  if (s.type === "treemap") s.color = p.colors;
  if (s.type === "graph") style(s, "lineStyle", { color: p.primary });
  if (s.labelLine) style(s.labelLine, "lineStyle", { color: "#667989" });
}

// Apply defaults only to generated presets, before merging user ECharts overrides.
export function paintPreset(option: Config, code: string, p: Palette) {
  option.color = p.colors;
  // These presets assign colors by scenario or combination role, not series position.
  if (code === "k04" || code === "t06" || code === "m02") return;
  option.series.forEach((s: Config, i: number) => {
    if (code === "fn01" && !i) return; // Transparent waterfall offset.
    let hue = p.colors[i % p.colors.length];
    switch (code) {
      case "fn03": hue = i ? p.positive : p.negative; break;
      case "c07": hue = i ? p.primary : p.primarySoft; break;
      case "c05": hue = i ? p.primary : lineTone(p.secondary); break;
    }
    if (s.type === "line")
      hue = lineTone(hue);
    if (code === "c07" && !i) style(s, "itemStyle", { borderWidth: 1, borderColor: lineTone(p.secondary) });
    if (s.label && ["k02", "c08", "fn03"].includes(code)) style(s, "label", { color: readable(hue) });
    if (s.markLine) {
      const alert = lineTone(p.attention);
      style(s.markLine, "lineStyle", { color: alert });
      style(s.markLine, "label", { color: "#17212B" });
      for (const item of s.markLine.data ?? []) {
        if (item.lineStyle) style(item, "lineStyle", { color: alert });
        if (item.label) style(item, "label", { color: "#17212B", ...(item.label.borderColor ? { borderColor: alert } : {}) });
      }
    }
    if (["bar", "line", "scatter"].includes(s.type)) style(s, "itemStyle", { color: hue });
    if (s.type === "line") {
      style(s, "lineStyle", { color: hue });
      if (s.areaStyle) style(s, "areaStyle", { color: hue, opacity: code === "t04" ? .65 : .18 });
    }
    if (s.type === "boxplot") style(s, "itemStyle", { color: p.primarySoft, borderColor: p.primary });
    if (s.type === "heatmap") {
      const v = option.visualMap;
      // Without an explicit domain, avoid collapsing small ratios into one color.
      if (v.min == null && v.max == null) {
        let low = 0, high = 0;
        for (const cell of s.data) {
          if (!Number.isFinite(cell[2])) continue;
          low = Math.min(low, cell[2]);
          high = Math.max(high, cell[2]);
        }
        if (low < 0 && high > 0) {
          high = Math.max(-low, high);
          low = -high;
        }
        v.min = low;
        v.max = high === low ? low + 1 : high;
      }
      const { min, max } = v;
      const stops = min < 0 && max > 0 ? p.diverging : p.sequential;
      v.inRange.color = stops;
    }
    if (["funnel", "graph", "sankey", "sunburst", "treemap", "radar"].includes(s.type))
      paintNodes(s, p);
    if (s.type === "gauge") {
      style(s.progress, "itemStyle", { color: p.primary });
      s.axisLine.lineStyle.color = [[1, p.primarySoft]];
      style(s, "detail", { color: p.primaryStrong });
    }
  });
}

// Compute contrast only after the author's domain, stops and series style are final.
export function heatmapLabels(option: Config) {
  const v = [option.visualMap].flat()[0];
  const stops = v?.inRange?.color;
  if (!Array.isArray(stops) || !stops.length || !stops.every(c => typeof c === "string" && color.parse(c))) return;
  for (const s of [option.series].flat()) {
    if (s?.type !== "heatmap" || s.label?.color != null || !Array.isArray(s.data)) continue;
    s.data = s.data.map((cell: Config | number[]) => {
      const item = Array.isArray(cell) ? { value: cell } as Config : cell;
      if (!item?.value || item.label?.color != null) return cell;
      const t = v.max === v.min ? .5 : (item.value[2] - v.min) / (v.max - v.min);
      const fill = color.lerp(Number.isFinite(t) ? Math.min(1, Math.max(0, t)) : 0, stops);
      return fill ? { ...item, label: { ...item.label, color: readable(fill) } } : cell;
    });
  }
}
