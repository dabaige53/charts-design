// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset } from "./presentation";
export default presentedPreset({
  code: "m04",
  optionBuilder: (d, gran, tokens) => {
    return {
      series: [
        {
          type: "gauge",
          startAngle: 180,
          endAngle: 0,
          min: 0,
          max: 100,
          radius: "100%",
          center: ["50%", "70%"],
          progress: {
            show: true,
            width: 18,
            itemStyle: { color: tokens.palette.primary },
          },
          axisLine: { lineStyle: { width: 18, color: [[1, "#EEF2F5"]] } },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          pointer: { show: false },
          title: {
            show: true,
            offsetCenter: [0, "25%"],
            fontSize: 11,
            color: tokens.palette.inkSubtle,
          },
          detail: {
            valueAnimation: false,
            offsetCenter: [0, "-10%"],
            fontSize: 28,
            fontWeight: "bold",
            formatter: "{value}%",
            color: tokens.palette.ink,
          },
          data: [{ value: d.rate, name: "年度目标综合完成率" }],
        },
      ],
    };
  },
  tableDataExtractor: (d, gran, settings) => {
    const { units, labels, totals } = settings;
    return {
      headers: ["考核指标", "当前完成率", "基准目标", "考核判定"],
      rows: [
        [
          labels[0] || "",
          `${d.rate}${units[0] || ""}`,
          totals.target ?? d.target,
          labels[1] || "",
        ],
      ],
    };
  },
});
