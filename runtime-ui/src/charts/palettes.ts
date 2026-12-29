import { color } from "echarts";
import type { Config } from "../types";

const palettes = {
  RdBu: {
    primaryStrong: "#053061",
    primary: "#2166AC",
    secondary: "#4393C3",
    tertiary: "#92C5DE",
    primarySoft: "#D1E5F0",
    slate: "#8C9DAE",
    accent: "#D6604D",
    brown: "#67001F",
    accentSoft: "#F4A582",
    positive: "#B2182B",
    negative: "#4393C3",
    attention: "#D6604D",
    extra: [],
    heat: ["#F7F7F7", "#D1E5F0", "#92C5DE", "#4393C3", "#2166AC", "#053061"],
    divergent: ["#053061", "#2166AC", "#4393C3", "#92C5DE", "#D1E5F0", "#F7F7F7", "#FDDBC7", "#F4A582", "#D6604D", "#B2182B", "#67001F"],
  },
  BrBG: {
    primaryStrong: "#003C30",
    primary: "#01665E",
    secondary: "#35978F",
    tertiary: "#80CDC1",
    primarySoft: "#C7EAE5",
    slate: "#8C9DAE",
    accent: "#BF812D",
    brown: "#543005",
    accentSoft: "#DFC27D",
    positive: "#8C510A",
    negative: "#35978F",
    attention: "#BF812D",
    extra: [],
    heat: ["#F5F5F5", "#C7EAE5", "#80CDC1", "#35978F", "#01665E", "#003C30"],
    divergent: ["#003C30", "#01665E", "#35978F", "#80CDC1", "#C7EAE5", "#F5F5F5", "#F6E8C3", "#DFC27D", "#BF812D", "#8C510A", "#543005"],
  },
  PuPk: {
    primaryStrong: "#574F72",
    primary: "#8074A8",
    secondary: "#C46487",
    tertiary: "#C6C1F0",
    primarySoft: "#EDECF3",
    slate: "#9C9290",
    accent: "#B173A0",
    brown: "#9B93C9",
    accentSoft: "#FFBED1",
    positive: "#C46487",
    negative: "#7C7270",
    attention: "#C46487",
    extra: ["#C5BFBE", "#DDB5D5", "#7C7270", "#F498B6", "#C799BC"],
    heat: ["#EDECF3", "#C6C1F0", "#9B93C9", "#8074A8", "#574F72"],
    divergent: ["#7C7270", "#C4C0BF", "#F7F7F7", "#E4B9C9", "#C46487"],
  },
  BuCo: {
    primaryStrong: "#304B6B",
    primary: "#466F9D",
    secondary: "#ED444A",
    tertiary: "#91B3D7",
    primarySoft: "#E5EBF1",
    slate: "#D7B5A6",
    accent: "#3896C4",
    brown: "#9D7660",
    accentSoft: "#FEB5A2",
    positive: "#C8133B",
    negative: "#3896C4",
    attention: "#ED444A",
    extra: ["#A0D4EE", "#E9B87F", "#C8133B", "#EA8783"],
    heat: ["#E5EBF1", "#A0D4EE", "#91B3D7", "#3896C4", "#466F9D", "#304B6B"],
    divergent: ["#3896C4", "#A5D0E4", "#F7F7F7", "#E695A7", "#C8133B"],
  },
  GnYl: {
    primaryStrong: "#26897E",
    primary: "#48924A",
    secondary: "#EF8A0C",
    tertiary: "#3CA8BC",
    primarySoft: "#E6F2E6",
    slate: "#8DBFA8",
    accent: "#94A323",
    brown: "#88D180",
    accentSoft: "#FCC66D",
    positive: "#EF8A0C",
    negative: "#26897E",
    attention: "#EF8A0C",
    extra: ["#98D9E4", "#C3CE3D", "#F7D42A", "#26897E"],
    heat: ["#E6F2E6", "#98D9E4", "#88D180", "#48924A", "#26897E"],
    divergent: ["#26897E", "#9DCAC5", "#F7F7F7", "#F8CA92", "#EF8A0C"],
  },
};

export function chartPalette(id?: string) {
  if (id === undefined) return;
  if (typeof id !== "string" || !Object.hasOwn(palettes, id))
    throw Error(`未知图表色盘 ${id}`);
  const p = palettes[id as keyof typeof palettes];
  return {
    ...p,
    colors: [p.primary, p.secondary, p.tertiary, p.slate,
      p.accent, p.brown, p.accentSoft, ...p.extra],
  };
}
type Palette = NonNullable<ReturnType<typeof chartPalette>>;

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
    const fill = s.type === "radar" && j === 1 ? p.accent : p.colors[(start + j) % p.colors.length];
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
  const lines = [p.primary, p.accent, p.secondary, p.primaryStrong, p.slate, p.tertiary, p.accentSoft];
  option.color = p.colors;
  // Combination presets already use the scoped primary and warning tokens.
  if (code === "k04" || code === "t06") return;
  option.series.forEach((s: Config, i: number) => {
    if (code === "fn01" && !i) return; // Transparent waterfall offset.
    let hue = p.colors[i % p.colors.length];
    switch (code) {
      case "k02": hue = [p.primaryStrong, p.primary, p.tertiary][i]; break;
      case "c08": hue = i ? p.secondary : p.primaryStrong; break;
      case "fn03": hue = i ? p.positive : p.negative; break;
      case "m02": hue = [p.positive, p.primaryStrong, p.negative][i]; break;
      case "c07": hue = i ? p.primary : p.primarySoft; break;
      case "c05": hue = i ? p.primary : lineTone(p.secondary); break;
    }
    if (s.type === "line" && code !== "m02")
      hue = lineTone(lines[i % lines.length]);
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
      const stops = min < 0 && max > 0 ? p.divergent : p.heat;
      v.inRange.color = stops;
      s.data = s.data.map((value: number[]) => {
        const t = max === min ? .5 : Math.min(1, Math.max(0, (value[2] - min) / (max - min)));
        return { value, label: { color: readable(color.lerp(Number.isFinite(t) ? t : 0, stops)!) } };
      });
    }
    if (["pie", "funnel", "graph", "sankey", "sunburst", "treemap", "radar"].includes(s.type))
      paintNodes(s, p);
    if (s.type === "gauge") {
      style(s.progress, "itemStyle", { color: p.primary });
      s.axisLine.lineStyle.color = [[1, p.primarySoft]];
      style(s, "detail", { color: p.primaryStrong });
    }
  });
}
