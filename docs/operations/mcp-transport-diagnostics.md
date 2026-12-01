# MCP 大响应与诊断

## 预览资源

界面更新后，调用工具列表中的固定入口 `dashboard_preview`。工具的 `_meta.ui.resourceUri` 带当前运行版本和 UI 构建标识；不注册 `dashboard_preview_<uiBuildId>` 这样的独立工具名。

过期 UI 资源 URI 返回 `UI_BUILD_EXPIRED`，需要重新调用当前预览。宿主已保存的历史页面不会被服务端直接替换；应使用本次调用生成的新预览。“刷新报表”只更新数据，不替换界面代码。


## 大响应

写入工具默认先生成摘要，再进入以下传输流程；完整文档不会随摘要被缓存为隐藏分块。需要完整写入结果时显式指定 `responseMode=full`，或另读 `dashboard_get`。编辑器在 MCP 调用中显式使用 full。摘要模式与完整结果的字段约定见 [Runtime 编辑与结果确认](../implementation/dashboard-runtime.md#编辑与结果确认)。

超过 48,000 字节的 MCP 工具结果返回 `transport` 描述。Agent 可通过 `resources/read` 一次读取返回的 `transport.resourceUri`，取得原项目的完整 JSON。网页和传输客户端继续按 `requestId`、`chunks`、`bytes` 和 `base64-json-v1` 协议自动读取分片；不需要 Agent 拼接。如果宿主限制单份资源大小，使用下方完整配置下载入口，不截断内容。

结构化结果和纯文本回退路径使用相同的小结果。不得从损坏的 JSON 截取前缀、跳过坏行，或用减少业务行数的方法隐藏传输失败。单次响应保留完整数据语义；本地 transport-results.sqlite3 保存完整响应 24 小时，同一运行目录的进程共享，进程重启不丢失；每次写入清理到期响应。超过 24 小时返回 RESULT_EXPIRED，需重新发起原读取。修改操作不能因响应过期而自动重放。

## 完整配置下载

需要把大型看板的完整 `dashboard_get` 结果保存到文件时，在原项目运行：

```sh
charts-design-runtime --project-root /absolute/path/project get overview \
  > /private/tmp/dashboard-current.json
```

结果的 `document` 包含可编辑配置。提交修改时使用当前修订。

### 既有远程作者服务器

维护仍在使用远程作者服务器的项目时，可通过原生远程客户端保存完整结果。

```sh
charts-design-runtime remote read \
  --project <远程项目名> --dashboard <页面ID> \
  --output /private/tmp/dashboard-current.json
```

连接由 `CHARTS_MCP_URL` 和 `CHARTS_SERVER_TOKENS` 环境变量提供。客户端自动读取全部响应分块，检查请求编号、索引、编码和总字节数；失败时不保存本次结果。完整配置位于输出 JSON 的 `document` 中，终端只输出文件位置、修订号和组件 ID。文件仅当前用户可读写。

自定义消费者复用原生远程客户端；上传和页面读取使用同一解析逻辑。读取结果过期时重新执行 read。修改仍通过正常的编辑批次和最新修订号提交，完整下载不自动修改页面。

## 查询日志

- `runtime_diagnostics({limit:30})`：最近记录。
- `runtime_diagnostics({requestId:"报错中的请求编号",limit:100})`：定位同一响应的序列化字节数、分块、首块和末块读取及客户端失败。
- `runtime_report_error`：App 专用，客户端上报解码、渲染失败或完成时序事件，不上传原始响应或业务字段；Agent 通过诊断工具读取结果，不代替客户端生成事件。

日志存于运行目录 transport-diagnostics.sqlite3，保留最近 2,000 条。记录时间、请求编号、工具、阶段、错误码及响应字节数，不记录工具参数、业务记录和凭据。
