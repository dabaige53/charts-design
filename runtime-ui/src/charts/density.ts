// Density along the category axis, in CSS pixels. A stack occupies one lane.
export const bandRules = {
  vertical: { single: 16, grouped: 10, maxBody: 64 },
  horizontal: { single: 12, grouped: 8, maxBody: 32 },
  minBox: 20,
  maxBox: 64,
  dot: { min: 12, max: 18 },
  overlayRatio: 16 / 26,
  betweenGroups: 0.28,
  withinGroup: 0.15,
} as const;

export function categoryDensity(length: number, total: number, lanes: number,
  horizontal: boolean, boxplot: boolean, visibleCount?: number,
  gap: number = bandRules.betweenGroups, minSize?: number) {
  const rules = horizontal ? bandRules.horizontal : bandRules.vertical;
  const occupied = lanes + (lanes - 1) * bandRules.withinGroup;
  const fraction = (1 - gap) / occupied;
  const minBody = minSize ?? (boxplot ? bandRules.minBox : lanes > 1 ? rules.grouped : rules.single);
  const minimum = minBody / fraction;
  return Math.min(total, Math.max(1, visibleCount ?? Math.floor(length / minimum)));
}
