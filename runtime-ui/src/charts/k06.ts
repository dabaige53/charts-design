// Migrated from aefb7e857663a42a6bb426f8b5ba3eca48cb950e; business data comes through props.
import { presentedPreset, presetTooltipStyle } from "./presentation";
export default presentedPreset({
  code: "k06",
  optionBuilder: (d, gran, tokens) => {
    return {
      tooltip: {
        ...presetTooltipStyle(tokens.palette.rule),
        formatter: "{b}: {c}% 航网体量",
      },
      series: [
        {
          type: "sunburst",
          radius: ["15%", "85%"],
          center: ["50%", "52%"],
          data: d.hierarchy,
          label: { rotate: "radial", fontSize: 10, color: "#FFF" },
          itemStyle: { borderColor: "#FFF", borderWidth: 2 },
        },
      ],
    };
  },
  tableDataExtractor: (d, gran) => {
    return {
      headers: ["父级", "节点", "层级", "数值"],
      rows: (() => {
        const rows: any[][] = [];
        const visit = (nodes: any, parent: any = "", depth: any = 0) =>
          nodes.forEach((node: any) => {
            if (Array.isArray(node.children) && node.children.length)
              visit(node.children, node.name, depth + 1);
            else rows.push([parent, node.name, depth, node.value]);
          });
        visit(d.hierarchy);
        return rows;
      })(),
    };
  },
});
