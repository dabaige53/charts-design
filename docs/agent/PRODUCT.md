# Charts Design 产品上下文

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

经营分析师用 Charts Design MCP 创建和更新看板及分析报告。高管和业务人员通过预览查看指标、筛选数据、比较结果并追溯明细。

## Product Purpose

把业务问题、数据来源、指标定义和图表组织成可阅读、可交互的成果。看板用于查阅指标和明细，报告以 Markdown 论证结论，两者共用数据、指标和图表。

## Positioning

一个 MCP 负责创作，原项目保存草稿和历史，发布工作区提供固定预览链接。航空数据用于示例，产品面向通用经营分析。

## Operating Context

- 作者在原项目批量保存同一次改动。局部文案直接用保存回执交付，计算、筛选或展示变化检查对应结果。
- 保存、临时预览、导出与发布按用户需要执行。发布面板在同一页显示目标工作区、同步清单和已发布页面目录，确认后返回固定链接。每个工作区为每张看板保留当前包，可选采集在原链接更新数据。
- 读者可筛选、查看图表和明细，并添加位置批注。编辑、配置和发布由作者操作。筛选、分页、排序和粒度切换属于查看状态。

## Capabilities and Constraints

- 保存保留项目数据、稳定组件 ID、统计口径和修订。真实成果标明来源，未知指标定义、基期和目标留待确认，示例数据明确标记。
- 图表可使用预设、原生 ECharts 或 [HTML/CSS/JavaScript 自由组件](../implementation/echarts-options.md)。每张图表声明实际可用的渲染入口，图表卡型和布局按问题选用。
- KPI 卡面保留名称、数值、单位、比较值和必要图形，业务定义及范围放详情。只有 `narrative` 看板可新增一张独立文字卡，搭配图表或表格。
- [共享设计规范](../reference/DESIGN.md)负责界面与保真约定，[组件清单](../implementation/ui-component-inventory.md)负责实际组件与能力。

## Brand Commitments

产品名称为 Charts Design，项目标识为 `charts-design`。产品说明使用简体中文，保留准确的业务名称、单位和统计口径。
