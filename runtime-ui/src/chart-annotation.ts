import { getInstanceByDom, helper, registerPostUpdate, type ECharts, type List, type SeriesModel } from "echarts";

export type ChartPointTarget = { type: "chart-point"; series: string; item: string };

const chartSurface = "[data-annotation-chart]";
export const chartAnnotationRendered = "annotation-chart-rendered";
const chartSeries = new WeakMap<HTMLElement, { chartId: string; visible: SeriesModel[] }>();

registerPostUpdate((model, api) => {
  const host = api.getDom();
  if (!host?.matches(chartSurface)) return;
  const series: SeriesModel[] = [];
  model.eachSeries((item) => series.push(item));
  chartSeries.set(host, { chartId: api.getId(), visible: series });
});

function seriesKey(series: SeriesModel) {
  if (!series.id.startsWith("runtime:")) return `id:${series.id}`;
  const name = series.name;
  return name && !name.startsWith("series\0") ? `name:${name}` : `type:${series.subType}`;
}

function itemKey(data: List, index: number) {
  const raw = data.getRawDataItem(index);
  if (raw && typeof raw === "object" && "id" in raw && raw.id != null && String(raw.id)) return `id:${raw.id}`;
  const name = data.getName(index);
  return name ? `name:${name}` : null;
}

function visibleSeries(chart: ECharts) {
  const state = chartSeries.get(chart.getDom());
  return state?.chartId === chart.getId() ? state.visible : [];
}

function findItem(data: List, key: string) {
  let match = -1;
  for (let index = 0; index < data.count(); index++) {
    if (itemKey(data, index) !== key) continue;
    if (match !== -1) return -1;
    match = index;
  }
  return match;
}

export function locateChartPoint(host: HTMLElement, target: ChartPointTarget) {
  const chart = getInstanceByDom(host);
  if (!chart) return null;
  const matches = visibleSeries(chart).filter((series) => seriesKey(series) === target.series);
  if (matches.length !== 1) return null;
  const data = matches[0].getData();
  const index = findItem(data, target.item);
  const graphic = index < 0 ? null : data.getItemGraphicEl(index);
  if (!graphic || graphic.ignore || ("invisible" in graphic && graphic.invisible)) return null;
  const bounds = graphic.getBoundingRect().clone();
  bounds.applyTransform(graphic.getComputedTransform());
  const surface = chart.getDom().getBoundingClientRect();
  if (!surface.width || !surface.height || !chart.getWidth() || !chart.getHeight()) return null;
  const scaleX = surface.width / chart.getWidth(), scaleY = surface.height / chart.getHeight();
  return { x: surface.x + bounds.x * scaleX, y: surface.y + bounds.y * scaleY,
    width: bounds.width * scaleX, height: bounds.height * scaleY };
}

export function pickChartPoint(element: Element, x: number, y: number) {
  const host = element.closest<HTMLElement>(chartSurface);
  const chart: ECharts | undefined = host ? getInstanceByDom(host) : undefined;
  if (!host || !chart) return null;
  const surface = host.getBoundingClientRect();
  if (!surface.width || !surface.height) return null;
  const hit = chart.getZr().findHover((x - surface.x) * chart.getWidth() / surface.width,
    (y - surface.y) * chart.getHeight() / surface.height);
  for (let graphic: Parameters<typeof helper.getECData>[0] | undefined = hit?.target;
    graphic; graphic = graphic.parent ?? undefined) {
    const { seriesIndex, dataIndex, dataType } = helper.getECData(graphic);
    if (seriesIndex == null || dataIndex == null || dataType != null) continue;
    const series = visibleSeries(chart).find((item) => item.seriesIndex === seriesIndex);
    if (!series) return null;
    const item = itemKey(series.getData(), dataIndex);
    const key = seriesKey(series);
    if (!item || item.length > 1000 || key.length > 1000) return null;
    const target: ChartPointTarget = { type: "chart-point", series: key, item };
    const rect = locateChartPoint(host, target);
    return rect ? { target, rect } : null;
  }
  return null;
}
