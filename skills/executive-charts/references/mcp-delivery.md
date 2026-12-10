# 保存与交付

对目标保存修订执行调用项目规定的检查。Dashboard 项目使用同版 Doctor 回执。发布到原工作区时用 `workspace_preview` 取得预检令牌，再用 `workspace_publish` 提交同一修订或同组清单。正式入口保留发布 ID 和访问范围。仅更新数据时调用 `workspace_collect`，以采集回执为准。

明确需要固定导出时使用官方 `dashboard_export_site` 或导出工具。复用已有同版回执。写入结果不明时先回读原发布 ID，再决定是否重试。

禁止另跑数据核对、复算、浏览器复验、读者补丁或为日常发布调整运行配置。
