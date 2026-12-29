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
        if (/\d\s*[%％]\s*[)）]?\s*$/.test(name)) return name;
        const share = useShareValue ? value : percent;
        return share == null ? name : `${name} ${share}%`.trim();
      },
    },
  };
}
