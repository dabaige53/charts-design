// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "c08",
  optionBuilder: (d, gran, tokens) => {
    return {
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: (params: any) => {
          let res = `<div class="font-bold text-primary-strong mb-1">${params[0].name}</div>`;
          params.forEach((p: any) => {
            res += `<div class="flex items-center justify-between gap-4 py-0.5"><span class="text-ink-muted">${p.seriesName}:</span><span class="font-mono font-bold text-primary">¥${Math.abs(p.value)} 亿元</span></div>`;
          });
          return res;
        },
      },
      legend: {
        top: 0,
        left: "center",
        orient: "horizontal",
        icon: "rect",
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 20,
        data: ["国内航线", "国际及地区航线"],
        textStyle: { color: tokens.palette.inkMuted },
      },
      grid: [
        { ...tokens.commonOption.grid, left: 4, width: "48%" },
        { ...tokens.commonOption.grid, right: 4, width: "48%" },
      ],
      xAxis: [
        {
          gridIndex: 0,
          type: "value",
          inverse: true,
          max: 6.0,
          axisLabel: { formatter: "¥{value}亿" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
        {
          gridIndex: 1,
          type: "value",
          max: 3.0,
          axisLabel: { formatter: "¥{value}亿" },
          splitLine: { lineStyle: { color: tokens.palette.gridline } },
        },
      ],
      yAxis: [
        {
          gridIndex: 0,
          type: "category",
          position: "right",
          data: d.categories,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { show: true, color: "#0F172A" },
        },
        {
          gridIndex: 1,
          type: "category",
          position: "left",
          data: d.categories,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { show: false },
        },
      ],
      series: [
        {
          name: "国内航线",
          type: "bar",
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: d.domestic,
          itemStyle: { color: tokens.palette.primary },
          label: {
            show: true,
            position: "insideLeft",
            formatter: "¥{c}亿",
            ...tokens.whiteInsideLabel,
          },
        },
        {
          name: "国际及地区航线",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: d.intl,
          itemStyle: { color: tokens.palette.inkMuted },
          label: {
            show: true,
            position: "insideRight",
            formatter: "¥{c}亿",
            ...tokens.whiteInsideLabel,
          },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran) => {
    return {
      headers: [
        "基地枢纽",
        "国内航线营收 (亿元)",
        "国际航线营收 (亿元)",
        "国际化占比",
      ],
      rows: d.categories.map((c: any, i: any) => [
        c,
        d.domestic[i],
        d.intl[i],
        d.domestic[i] + d.intl[i]
          ? `${((d.intl[i] / (d.domestic[i] + d.intl[i])) * 100).toFixed(1)}%`
          : "0.0%",
      ]),
    };
  },
});
