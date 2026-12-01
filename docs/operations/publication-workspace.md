# 发布到指定工作区

在原项目维护看板、SQL 和采集脚本。编辑器中打开工作区发布入口，选择目标，预览并确认发布。线上读者使用回执中的固定链接，打开、筛选和翻页均使用已发布的数据。每张看板在一个工作区占用一个位置。服务成功接收整张看板后替换该位置的当前内容。历史文件由原项目自行保存。

## 配置作者端

在作者 MCP 进程设置 `CHARTS_PUBLICATION_TARGETS`，值为可信配置文件的绝对路径。管理令牌由进程环境提供。本机和远端工作区使用同一接口。远端使用 HTTPS，本机回环地址可以使用 HTTP。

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

以独立的非 root 系统账户启动发布服务。作者、Agent 和原项目服务使用其他账户。正式区与运行区各使用一个空的专用目录，均由发布服务账户持有，权限为 `0700`。服务按 `serviceUid` 核对运行身份和目录所有者。正式区内只有发布服务写入的当前数据，管理 API 使用服务令牌，读者链接只授予对应单张看板的读取权限。反向代理应避免记录含读者访问密钥的 URL。部署多个目标时，为它们配置独立的目录、端口和凭据。

以下示例使用服务账户 UID 10001。将配置保存为服务账户可读的 JSON，设置其中列出的令牌环境变量，每个令牌至少 24 个字符。单独启动服务：

```sh
charts-design-runtime publication-server --config /etc/charts-design/publication.json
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

服务使用随程序安装的共享 UI 资源。开发部署先准备同一构建的 UI。采集需要工作区主机可用的 Docker CLI、同机 Docker 引擎和包含项目依赖的可信镜像。推荐给发布账户配置专用的 rootless Docker，引擎须能挂载该运行目录。运行账户、镜像和网络需要具备读取指定数据源的权限。采集容器以非 root 用户运行，仅挂载本次输入文件和临时输出目录。仅发布静态内容时可省略 `runner`。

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

`files` 列出需要随看板发布的文本文件，路径相对于此目录。依赖由工作区配置的镜像提供。省略 `intervalSeconds` 时，仅在有权限的人触发更新时采集。无需采集的看板可以省略整个采集声明。原项目先准备可预览的数据；发布时使用已确认的数据。

脚本的当前目录为 `/workspace`。把结果写入 `/output/datasets.json`，键为看板声明的全部数据集 ID，值为完整业务行数组。每行字段和类型必须符合项目内声明。下面是只用于试接的合成示例：

```sh
set -eu
printf '%s\n' '{"sales":[{"amount":23}]}' > /output/datasets.json
```

脚本正常退出且数据通过完整看板检查后，服务一次替换当前内容。失败时原链接继续提供上次成功发布的数据。脚本运行期间若另一次发布成功，本次采集结果作废。操作日志保存开始时间、耗时、结果和错误码，管理入口返回最近 100 条。日志不含脚本输出、数据库凭据或历史业务行。单次发布请求和采集输出上限为 256 MiB，以目标实际可用内存为限。

## 页面刷新与数据时间

已发布看板和报告显示当前数据的更新时间，按读者设备的时区展示。首次发布使用草稿中这份数据的更新时间，成功采集后与新数据一起切换。浏览预览页只读取当前内容。

在原项目编辑页右上角打开「数据更新」。面板按原项目和看板身份找到默认工作区内的发布包，展示采集脚本、已发布数据的时间和下一次调度时间。有管理权限的作者可以立即采集、打开或关闭定时采集、更改间隔。日志默认折叠，展开后可以查看最近 100 次运行的时间、触发方式、耗时及错误码。尚未发布的脚本显示草稿配置，发布后由工作区运行。首次发布使用原项目声明的间隔。管理员保存的间隔仅作用于该工作区的该看板，重新发布后继续生效。发布时移除采集器将同时清除该设置。

## MCP 入口

| 工具 | 输入与结果 |
| --- | --- |
| `workspace_targets` | 读取作者端可选工作区和项目默认目标 |
| `workspace_preview` | 传原项目、看板 ID 和当前草稿修订。完整验证页面及数据，返回可读预览、声明文件和确认令牌 |
| `workspace_publish` | 传同一草稿修订、确认令牌和可选目标。验证内容相符后发布，返回工作区内的稳定看板 ID 和只读链接 |
| `workspace_catalog` | 汇总已配置工作区的发布目录，可在作者界面按工作区和产品浏览 |
| `workspace_inspect` | 传目标工作区和该工作区返回的稳定看板 ID，以管理权限查看当前来源、脚本、SQL 和运行记录 |
| `workspace_collection_status` | 传原项目的看板 ID，返回默认工作区的采集配置、下一次运行时间与日志 |
| `workspace_schedule` | 传目标工作区、稳定看板 ID 和 `intervalSeconds`。正整数设置定时刷新间隔，0 关闭 |
| `workspace_collect` | 传相同目标和稳定 ID，以管理权限立即更新数据。定时采集走同一个执行入口 |

工作区内的稳定 ID 由原项目身份和原看板 ID 决定，因此两个原项目可以使用相同的看板名称和本地 ID。维护数据源或脚本后需要在原项目重新预览并发布。产品可使用既有的固定链接，产品侧部署由产品维护者负责。
