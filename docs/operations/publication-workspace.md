# 发布到指定工作区

在原项目编辑看板或报告。打开发布面板，选择工作区，核对目标文件夹、写入文件和同步清单后点击「确认发布」。在弹窗内再次确认。发布成功后，回执显示固定链接和目标文件夹路径。同一发布面板显示所选工作区已发布的页面目录。每个工作区在原链接替换当前发布包，草稿、检查点与历史留在原项目。采集脚本和 SQL 文件也在原项目维护。

## 配置作者端

在作者 MCP 进程设置 `CHARTS_PUBLICATION_TARGETS`，值为可信配置文件的绝对路径。可从 [stdio MCP 模板](../../deploy/mcp.example.json) 开始配置。在 MCP 进程环境设置各目标 `tokenEnv` 指向的令牌变量。本机和远端工作区使用同一接口。远端使用 HTTPS，本机回环地址可以使用 HTTP。

```json
{
  "defaultWorkspace": "operations",
  "workspaces": {
    "operations": {"url": "https://charts.example.com", "tokenEnv": "OPERATIONS_PUBLISH_TOKEN"},
    "local": {"url": "http://127.0.0.1:8092", "tokenEnv": "LOCAL_PUBLISH_TOKEN"}
  }
}
```

项目可在 `charts-project.json` 中设置 `publication.targetWorkspace`，覆盖作者端默认值。每次调用显式传入的 `targetWorkspace` 优先。只需浏览某个工作区的作者端，可以为该目标配置读者令牌。目录列出可访问的当前看板，并单独报告暂时不可达的工作区。

## 配置发布服务

以独立的非 root 系统账户启动发布服务。作者、Agent 和原项目服务使用其他账户。首次初始化时，发布目录与运行目录各使用一个空的专用目录，均由发布服务账户持有，权限为 `0700`。服务按 `serviceUid` 核对运行身份和目录所有者。管理 API 使用服务令牌。读者链接允许查看对应看板、追加批注、查看运行日志和手动运行已配置的采集脚本。部署多个目标时，为它们配置独立的目录、端口和凭据。原生、容器和代理模板见[工作区预览服务](self-hosted-server.md)。

以下示例使用服务账户 UID 10001。将配置保存为服务账户可读的 JSON，设置其中列出的令牌环境变量，每个令牌至少 24 个字符。单独启动服务：

```sh
charts-design-core publication-server --config /etc/charts-design/publication.json
```

```json
{
  "serviceUid": 10001,
  "listen": "127.0.0.1:8092",
  "publicUrl": "https://charts.example.com",
  "root": "/srv/charts-published",
  "runRoot": "/srv/charts-collection",
  "managerTokenEnv": "OPERATIONS_PUBLISH_TOKEN",
  "readerTokenEnv": "OPERATIONS_CATALOG_TOKEN",
  "runner": {
    "image": "company/charts-collector:1",
    "runRoot": "/srv/charts-collection",
    "environment": ["REPORTING_DSN"],
    "interpreters": {"sh": ["/bin/sh"], "python": ["/usr/bin/python3"]},
    "timeoutSeconds": 120
  }
}
```

服务读取同一构建的预览 UI 资源。仅需展示发布时的数据时省略 `runner`。采集需要工作区主机可用的 Docker CLI、同机 Docker 引擎和包含项目依赖的可信镜像。推荐给发布账户配置专用的 rootless Docker，引擎须能挂载该运行目录。运行账户、镜像和网络需要具备读取指定数据源的权限。采集容器以非 root 用户运行，仅挂载本次输入文件和临时输出目录。

## 在原项目声明采集

在原项目创建 `publication/<dashboardId>/publication.json`。该目录同时保存本看板要发布的脚本、SQL 和依赖说明。示例：

```text
publication/sales/
  publication.json
  scripts/collect.sh
  sql/sales.sql
```

```json
{
  "product": "经营分析",
  "files": ["scripts/collect.sh", "sql/sales.sql"],
  "collector": {
    "entry": "scripts/collect.sh",
    "interpreter": "sh",
    "intervalSeconds": 3600
  }
}
```

`files` 列出需要随看板发布的文本文件，路径相对于此目录。依赖由工作区配置的镜像提供。定时采集可声明 `intervalSeconds`，也可以声明 `cron`。例如 `"cron": {"expression":"0 9 * * 1-5","timeZone":"Asia/Shanghai"}` 表示上海时间周一至周五上午 9 点。Cron 表达式使用五个字段，时区使用 IANA 名称。每张看板只声明一种规则。两项都省略时，采集由有权限的人手动触发。无需采集的看板可以省略整个采集声明。原项目先准备可预览的数据，发布时使用已确认的数据。

脚本的当前目录为 `/workspace`。将 `datasets.json` 写入容器的 `/output` 目录，键为看板声明的全部数据集 ID，值为完整业务行数组。每行字段和类型必须符合项目内声明。下面是只用于试接的合成示例：

```sh
set -eu
printf '%s\n' '{"sales":[{"amount":23}]}' > /output/datasets.json
```

脚本正常退出且数据通过完整看板检查后，服务一次替换当前内容。失败时原链接继续提供上次成功发布的数据。脚本运行期间若另一次发布成功，本次采集结果作废。操作日志保存开始时间、耗时、结果和错误码，管理入口返回最近 100 条。日志不含脚本输出、数据库凭据或历史业务行。单次发布请求和采集输出上限为 256 MiB，以目标实际可用内存为限。

## 页面刷新与数据时间

发布面板的工作区目录显示当前内容写入工作区的时间，精确到秒。每次确认发布成功或采集成功后都会更新这个时间。

已发布看板和报告显示「更新时间」，按读者设备的时区展示。首次发布使用草稿中这份数据的更新时间，成功采集后与新数据一起切换。读者可以全屏、筛选、放大图表、查看数值和明细，也可以查看或新增位置批注。支持联动和粒度切换的图表可在预览中使用这些能力。

读者页和工作区发布页都可以打开「采集配置」，查看当前看板的定时规则和运行日志。该看板发布了采集脚本后，读者可以点「立即更新」启动采集。成功后，工作区发布页加载新数据，读者可以继续查看本次运行结果。原项目读者页使用默认发布工作区的状态。打开页面或刷新浏览器只读取当前内容。定时规则只可在原项目编辑页修改。

在原项目编辑页右上角点击「采集配置」图标。面板按原项目和看板身份找到默认工作区内的发布包，展示采集脚本、已发布数据的时间和下一次调度时间。有管理权限的作者可以立即采集、启停定时采集，以及保存间隔或 Cron 规则。关闭定时采集后保留已保存的规则。面板显示最近 100 次运行的时间、触发方式、结果和耗时。尚未发布的脚本显示草稿配置，发布后由工作区运行。首次发布使用原项目声明的规则。作者保存的规则仅作用于该工作区的该看板，重新发布后继续生效。发布时移除采集器将同时清除该设置。

## MCP 入口

| 工具 | 输入与结果 |
| --- | --- |
| `workspace_targets` | 读取作者端可选工作区、连接地址和项目默认目标 |
| `workspace_preview` | 传原项目、看板 ID 和当前草稿修订。完整验证页面及数据。`summaryOnly: true` 返回同步清单和确认令牌。默认返回可读预览、声明文件和确认令牌 |
| `workspace_publish` | 传同一草稿修订、确认令牌和可选目标。验证内容相符后发布，返回工作区内的稳定看板 ID 和只读链接 |
| `workspace_catalog` | 汇总已配置工作区的发布目录。传 `targetWorkspace` 可读取单个工作区的目录。管理权限可读取该工作区的发布目录路径和数据库文件名 |
| `workspace_inspect` | 传目标工作区和该工作区返回的稳定看板 ID，以管理权限查看当前来源、脚本、SQL 和运行记录 |
| `workspace_collection_status` | 传原项目的看板 ID，返回默认工作区的采集配置、下一次运行时间与日志 |
| `workspace_schedule` | 传目标工作区、稳定看板 ID 和 `schedule`。用 `{mode:"cron",enabled:true,expression:"0 9 * * 1-5",timeZone:"Asia/Shanghai"}` 保存 Cron，或用 `{mode:"interval",enabled:true,intervalSeconds:3600}` 保存间隔。`enabled:false` 保留规则并暂停。旧参数 `intervalSeconds` 仍可用，0 表示暂停 |
| `workspace_collect` | 传相同目标和稳定 ID，以管理权限立即更新数据。定时采集走同一个执行入口 |

工作区内的稳定 ID 由原项目身份和原看板 ID 决定，因此两个原项目可以使用相同的看板名称和本地 ID。维护数据源或脚本后需要在原项目重新预览并发布。产品可使用既有的固定链接，产品侧部署由产品维护者负责。

## 工作区运维 Skill

使用 [工作区运维 Skill](../../skills/workspace-operations/SKILL.md) 查询工作区地址、已发布的项目和看板，以及固定预览链接。地址来自 `workspace_targets`，项目和预览链接来自 `workspace_catalog`。修改作者端连接地址时更新 `CHARTS_PUBLICATION_TARGETS` 指向的配置。已有预览链接在工作区 `publicUrl` 所配置的地址提供服务。
