import type { Config } from "../types";

// A unit belongs to the value axis. Do not infer it from category text or
// change the metric used by tooltips and data exports.
export function axisTitle(title: string, unit?: string) {
  const suffix = unit?.trim();
  if (!suffix) return title;
  const name = title.trimEnd();
  const existing = name.match(/[（(]\s*([^()（）]+?)\s*[)）]$/);
  return existing?.[1] === suffix ? title : `${name}（${suffix}）`;
}

export function applyAxisUnits(option: Config, config: Config) {
  const presentation = config.presentation ?? {};
  const units: string[] = presentation.units ?? [config.unit];
  if (!units.some(Boolean)) return;
  const both = option.xAxis?.type === "value" && option.yAxis?.type === "value";
  for (const key of ["x", "y"]) {
    const axes = [option[key + "Axis"]].flat();
    axes.forEach((axis, i) => {
      if (axis?.type !== "value" || axis.show === false) return;
      const index = both && key === "y" ? 1 : i;
      const unit = units[index] ?? units[0];
      if (!unit) return;
      const titleKey = config.code === "t06" && key === "y" ? (i ? "rightY" : "leftY") : key;
      const provided = presentation.axisLabels?.[titleKey];
      // Some legacy examples include their own example unit in the fallback title.
      const fallback = presentation.seriesLabels?.includes(axis.name)
        ? axis.name : axis.name?.replace(/\s*[（(][^()（）]+[)）]$/, "");
      axis.name = axisTitle(provided || fallback || "数值", unit);
    });
  }
}
