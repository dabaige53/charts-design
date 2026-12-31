import type { Config } from "../types";

// k05 stores percentage points. Rings can also receive raw counts.
export function outsidePieLabels(color: string, useShareValue = false) {
  return {
    itemStyle: { borderColor: "#FFFFFF", borderWidth: 1 },
    avoidLabelOverlap: true,
    labelLayout: { hideOverlap: true },
    labelLine: { show: true, length: 10, length2: 10 },
    label: {
      show: true,
      position: "outside",
      color,
      formatter: ({ name, value, percent }: Config) => {
        const share = useShareValue ? value : percent;
        const suffix = name?.match(/(?:^|[\s(（])(\d+(?:\.\d+)?)\s*[%％]\s*[)）]?\s*$/);
        if (suffix && Number(suffix[1]) === share) return name;
        return share == null ? name : `${name} ${share}%`.trim();
      },
    },
  };
}
