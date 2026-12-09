// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "t04",
  optionBuilder: (d, gran, tokens) => {
    return {
      ...tokens.commonOption,
      tooltip: {
        trigger: "axis",
        ...presetTooltipStyle(tokens.palette.rule),
      },
      legend: {
        top: 0,
        right: 12,
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        data: ["两舱客票", "经济舱客票", "腹舱货运", "航空辅营"],
        textStyle: { fontSize: 10, color: tokens.palette.inkMuted },
      },
      xAxis: { type: "category", data: d.quarters, axisTick: { show: false } },
      yAxis: {
        type: "value",
        max: 9.0,
        name: "创收规模 (亿元)",
        nameLocation: "end",
        nameTextStyle: tokens.axisTitleStyleY,
        axisLabel: { formatter: "{value} 亿" },
        splitLine: { lineStyle: { color: tokens.palette.gridline } },
      },
      series: [
        {
          name: "两舱客票",
          type: "line",
          stack: "total",
          areaStyle: {},
          data: d.premium,
          itemStyle: { color: "#0B2A42" },
        },
        {
          name: "经济舱客票",
          type: "line",
          stack: "total",
          areaStyle: {},
          data: d.economy,
          itemStyle: { color: "#123B5D" },
        },
        {
          name: "腹舱货运",
          type: "line",
          stack: "total",
          areaStyle: {},
          data: d.cargo,
          itemStyle: { color: "#8EA4B8" },
        },
        {
          name: "航空辅营",
          type: "line",
          stack: "total",
          areaStyle: {},
          data: d.ancillary,
          itemStyle: { color: "#DCE8F0" },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran) => {
    return {
      headers: [
        "统计季度",
        "两舱客票 (亿元)",
        "经济舱客票 (亿元)",
        "腹舱货运 (亿元)",
        "航空辅营 (亿元)",
      ],
      rows: d.quarters.map((q: any, i: any) => [
        q,
        `¥${d.premium[i]} 亿`,
        `¥${d.economy[i]} 亿`,
        `¥${d.cargo[i]} 亿`,
        `¥${d.ancillary[i]} 亿`,
      ]),
    };
  },
});
