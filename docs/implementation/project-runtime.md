# 项目资产与渐进加载

## 存储

原项目默认使用本机 SQLite 和文件存储。项目内 `charts-project.json` 管理历史和加载参数；`dashboards/dashboards.sqlite3` 是事务索引与权威状态，`dashboards/<id>/draft.json`、`checkpoints/*.json`、`annotations.json` 和 `annotation-history.json` 是自动生成的可读镜像，由运行时维护。检查点写入后保持内容不变；迁移改写检查点时整体重写镜像。`data/data.sqlite3` 保存不可变数据版本。运行缓存与项目资产分开保存。

项目内的命名查询使用 `saved_queries` 表，随看板共享。发布预览使用自己的查看状态。

### 既有云存储兼容

以下配置用于维护既有项目。默认发布工作区使用其专用 SQLite 存储。

`CHARTS_STORAGE_BACKEND=postgres` 使用 `DATABASE_URL` 中的 PostgreSQL 保存原项目状态，私有数据包和查询缓存保存在原部署的持久卷。已有项目使用命名查询时，检查是否已应用 [共享查询迁移](../../cloudbase/migrations/20261130010000_saved_queries.sql)。

`CHARTS_STORAGE_BACKEND=cloudbase` 使用 原生云端 Store，以服务端 `CLOUDBASE_ENV_ID` 和 `CLOUDBASE_API_KEY` 调用 PostgreSQL HTTP RPC；适用于没有 TCP 直连入口的共享 PostgreSQL。先通过 CLI 应用 `cloudbase/migrations/` 中的迁移。RPC 在函数内部检查 `service_role`，不能只依赖函数执行授权；客户端和网页仍使用 MCP 自己的访问令牌。

云端存储按项目记录 `storageFormat`。尚未迁移的项目继续将完整配置和业务行分块保存在 PostgreSQL；`cos-v1` 项目把业务行、配置快照、首页计算结果和统计图产物保存在私有 COS。PostgreSQL 保留草稿与版本指针、数据元信息、批注、编辑批次、权限与分享状态、对象登记及删除任务。变更继续在项目级事务中检查修订号和批注状态。

`cloud_assets.rs` 保存不可变对象包，每次上传使用新的对象代次。同项目的可用数据版本复用已有对象包；新包包含有界 Parquet 行分片、单列 Parquet 候选项索引、内容校验值及预生成 SQLite 查询文件，旧压缩 JSON 包继续可读。原生程序直接读取本地已验证表，以 SQLite 去重生成候选项，全部文件上传成功后才登记 ready。项目可配置 `storage.partitionFields`；使用第一个匹配的字符串或日期字段，按字段值实际分片并建立索引，网页只读取所需分片，再对实际行执行筛选。分区文件同时保存原始行号，浏览器合并后恢复原始行序。没有可用分区条件时读取所需数据集的全部分片，不抽样。新包格式与单片限制见[静态部署](../operations/static-deployment.md)。

既有云项目的网页通过鉴权网关读取 COS 字节，使用共享查询 Worker 筛选。MCP 冷实例下载对应对象代次的 SQLite 查询文件并直接打开。

获得授权后，可在当前 MCP 连接调用 `dataset_repartition`，为已有 COS 数据集重建读取分区。传入看板 ID、当前草稿中的数据集 ID、预期数据版本，以及已声明的字符串或日期字段。服务端读取已有数据，保持行值和行序，并登记替换资产。验证返回的引用后，通过 `dashboard_submit` 提交 `put_dataset_ref`，使用看板当前修订号保存。先用一页确认筛选只读取所选分区，再处理其余页面。历史修订继续引用原资产。

配置保存先写 COS，再提交 PostgreSQL 指针；未被提交引用的上传包仍登记在对象清单，不能按年龄推断为可删除业务内容。未迁移项目仍使用原分块恢复路径。迁移和回退边界见 [COS 业务内容迁移与删除任务](#cos-业务内容迁移与删除任务)。

远程导出下载使用 COS 保存字节、PostgreSQL 保存文件引用；签名下载在新实例上可恢复文件。`CHARTS_COS_ASSET_PREFIX` 默认为 `charts-assets/`，不能与可过期分享的 `CHARTS_COS_SHARE_PREFIX` 重叠。项目资产不参与分享过期清理。本地 JSON 镜像不作为云端状态源。

既有 `dashboards/share-references.sqlite3` 保存旧分享的引用与回执，属于项目持久资产。

### 本地镜像

镜像按变更范围刷新：普通设计编辑只写草稿，批注修改只写批注及其事件记录，保存检查点只补充该版本和历史索引，命名只更新历史索引。普通编辑不再遍历全部检查点或重写批注历史。镜像在数据库事务提交后读取同一快照，用每看板文件锁串行更新，并通过独立临时文件原子替换；较慢的文件写入不占用 SQLite 写锁。批注历史仍完整保留，修改批注时刷新对应的完整事件镜像。

项目默认配置由 `runtime-core/src/runtime/store.rs` 的 `defaults()` 维护。`loading.pageSize` 是后端未显式提供表格状态时的缺省值，不等同于 UI 明确传入的表格页大小。保存版本固定内容；命名及旧 published 保留标记不阻止用户主动删除。项目检查点不再随保存隐式裁剪。设计 JSON 和业务数据不应作为公共仓库产物提交。

## 保存、发布与恢复

`dashboard_submit` 检查草稿并保存检查点。`dashboard_restore` 从历史设计及数据引用生成新草稿，并保留项目批注。通过 `dashboard_version_status` 和 `dashboard_version_get` 读取项目版本及既有发布记录。

从原项目调用 `workspace_preview` 确认当前草稿，再调用 `workspace_publish` 发布到指定工作区。各工作区保存看板的当前发布包和独立批注。同一工作区内重新发布保留固定链接。工作区发布、原项目保存与历史恢复是独立操作，详见[发布工作区](../operations/publication-workspace.md)。

旧项目的发布记录和发布指针继续保留。检查点中的旧 `published` 字段表示历史保留标记。既有独立分享及引用仍归原部署管理。

## 单入口多项目

报表资产归属于项目，但 MCP 进程不需要固定绑定一个项目。统一入口不带 `--project-root`；在包根目录启动：

```sh
charts-design-runtime --runtime-root "$HOME/.cache/charts-design" mcp
```

每次项目工具调用都传 `projectRoot`，值是报表资产目录的绝对路径，不是 Agent 工作目录。示例：

```json
{"projectRoot":"/Users/w/code/analyst-workspace/project/domestic-transfer-analysis","dashboardId":"domestic-transfer-analysis-20261019"}
```

相同 `dashboardId` 可存在于不同项目。所有工具，包括 `dashboard_list`、`runtime_info`、分块读取、诊断、编辑、历史和数据导出，都支持该参数。项目路径会规范为绝对真实路径；相对路径和空值被拒绝。首次明确访问新目录时沿用 `Store` 创建项目资产结构。不提供项目目录枚举、自动发现或跨项目聚合。

每个项目使用固定的 `Service` 和资产目录；运行缓存保存在统一运行目录的 `projects/<项目路径标识>/` 下。不存在“当前项目”，一次调用不会改变下一次调用的项目。传输分块与诊断同样按项目隔离，重启后可用原项目参数继续读取尚未过期的分块。

### 既有远程作者服务器

旧 `server` 路径仍有兼容入口。远程调用的 `projectRoot` 选择 `<workspace>/<项目名>/`，运行缓存在 `<workspace>/.runtime/projects/<项目名>/`。默认部署入口是[工作区预览服务](../operations/self-hosted-server.md)。

### 兼容与 Router

- 原 `--project-root <project> --runtime-root <runtime> mcp` 保留为启动默认项目。不传 `projectRoot` 时仍访问原项目和原运行目录；传入另一个项目时只影响该次调用，不需要迁移已有资产。
- 原 `--root` 集中存储仍可读取。不带启动默认项目且请求省略 `projectRoot` 时，只访问该旧存储，不沿用最近一次项目选择；新建看板需明确项目。CLI 与本地 HTTP 编辑器继续使用启动时选择的存储，本节多项目请求分发针对 MCP。
- 可经 Magpie MCP router 转发，仍使用标准 stdio MCP，无需为项目分别注册。Router 必须保留每次工具调用的 `projectRoot`、结构化结果、`_meta.ui.resourceUri`、资源读取与 MCP Apps 的后续工具路由；不能只转发首次预览。若 Router 改写工具名，必须把页面后续调用映射回同一后端。

## 编辑与展示

Agent 用 `dashboard_submit` 一次提交相关修改，服务端检查并保存同一修订。成功后按 `nextAction: dashboard_preview` 打开一次预览。旧客户端仍可使用 `dashboard_edit_begin`、`dashboard_patch`、`dashboard_edit_finish`；两条入口共享草稿、完整检查和检查点，不新增存储格式。

新建时的 `createTitle + operations` 先完成声明、来源与数据引用校验，再创建容器并沿既有流程写入、检查和保存，非法初始声明不会先留下空页。数据写入回执保留项目与修订，返回字段和实际指标 ID；可直接执行其 `nextCalls` 中的 `dataset_preview`，在尚未创建组件时检查有界原始样本。样本不应用页面筛选，且不改变草稿或检查点；读取可固定当前草稿或最近保存版的 `expectedRevision` 和 `dataVersion`，不一致时沿用版本冲突规则。

渐进编辑器同样使用 `dashboard_submit`，完成后只读取一次最新草稿，正常保存由四次工具往返缩为两次。检查失败仍读取已保留草稿的新修订，供下一次修正；迟到的保存响应不能覆盖页面已接受的新修订。已确认写入而回读暂时失败时，页面明确提示下一次点击只恢复最新草稿并结束旧编辑，不将原操作重放到可能已被其他作者修改的版本。普通明确拒绝继续保留编辑供修正。

`dashboard_get` 读取可编辑草稿；项目预览与刷新读取最近完成的检查点。`dashboard_edit_finish` 和 `dashboard_checkpoint` 检查失败时返回 `DOCTOR_FAILED`，MCP 同时标记 `isError: true`；草稿与批次保留，不生成检查点。调用方检查 Doctor 问题、读取最新草稿并修复，再用最新版本完成。`REVISION_CONFLICT` 要求重新读取并合并当前修改，不能盲目重放写入。

本机浏览器通过 `serve --dashboard <id>` 返回的 `/edit/<id>`、`/view/<id>` 链接进入同一项目。stdio `dashboard_preview` 也返回 `browserLinks`。原项目和发布预览都通过 HTTP 保存批注，分别使用各自的批注存储。接口、权限和重试规则见 [批注说明](annotation-composer.md)。

`dashboard_history` 分页读取检查点，默认每页 50 个、最多 100 个。`dashboard_history_diff` 比较检查点。保存检查点也会关闭当前编辑批次。`dashboard_restore` 默认恢复设计及对应数据引用，可用 `useCurrentData` 明确保留当前数据。批注独立保存，批注变更保存在独立事件记录。

删除项目检查点前，`dashboard_version_delete_preview` 生成确认清单。`dashboard_version_delete` 使用返回的确认标识。项目状态变化或清单过期时重新确认。本地删除影响检查点、关联的旧发布记录及其镜像，原项目数据资产按清单保留。既有 CloudBase 对象清理见 [COS 业务内容迁移与删除任务](#cos-业务内容迁移与删除任务)。

## 加载

项目模式预览返回结构和数据版本，不返回全组件计算结果。页面按可见组件调用 `dashboard_view`，使用 `componentIds`、`responseMode: patch`、`expectedRevision`、`dataVersion`、`filterSequence`。请求按最新筛选代次更新；旧响应不覆盖当前筛选。表格分页和筛选选项独立查询。临时点击下钻不持久化为设计版本。

本地分组明细在同一次聚合中返回当前页和精确总数；只有超出最后一页且没有记录承载总数时另查计数。候选搜索用最多 4096 行、512 KiB 估算保留量的探测选择执行计划：明显重复的标签先去重再搜索，较多唯一值保留先搜索再分组。探测只影响执行顺序，返回值与精确总数始终来自完整数据，保留跨数据集、空值、类型及分页语义。

静态网页的查询器按不可变输入身份复用候选值去重、排序与同一来源最近一次搜索结果。候选缓存最多保留 16 组来源，采用 8 MiB 估算预算；超预算结果直接计算，不进入缓存。该预算不包含原始数据、其他缓存和 Worker 运行时。输入数组替换后使用新的缓存身份，返回页独立于内部缓存。表格排序的字段元信息在每次排序前准备一次，文本搜索的可见列在遍历行前准备一次。

图表计算、筛选候选项、组件明细、口径与来源读取、CSV 和 HTML/JSON 导出共用读取版本选择。网页传入当前页面的 `expectedRevision` 和已有的 `dataVersion`，即使有更新的未保存草稿，也保持读取最新已保存页面对应的定义和数据。省略版本参数时读取草稿；指定既非当前草稿、也非最新保存版的修订时返回 `REVISION_CONFLICT`，历史页面继续使用 `dashboard_version_query` 固定历史修订。筛选项或导出不会悄悄切到草稿的数据。版本状态中的草稿、保存、发布及发布记录在同一个 SQLite 读取快照中返回。

## 诊断

`dashboard_doctor` 的 quick/full 模式检查定义、数据引用与组件计算。结果带请求编号，设计、数据和 UI 版本。完整批次检查失败不生成检查点。`runtime_diagnostics` 支持看板、请求编号、阶段及错误码过滤。页面提供运行诊断入口。

两种模式也检查桌面、平板和手机的保存网格。`warnings` 返回 KPI 混排 `KPI_MIXED_ROW`、KPI 尺寸 `KPI_CARD_SIZE`、图表高度 `CHART_CARD_HEIGHT`、表格行容量 `TABLE_ROW_CAPACITY`、表格列容量 `TABLE_COLUMN_CAPACITY` 和整行留白 `LAYOUT_EMPTY_GRID_ROWS` 风险。每项包含 `componentId`、`breakpoint`、`actual`、`expected` 和 `rule`，混排会附 `relatedComponentId`。这些风险不影响 `passed`。quick 模式额外读取下方表格的默认页为布局提供证据。报告视图使用 Markdown 排版，不执行网格检查。规则见[布局规范](../../skills/executive-charts/references/best.md#尺寸与自适应)。

常规同步直接保存。同一 Runtime 进程内，草稿内容未变且已通过完整检查时，保存复用定义和组件检查结果，并检查数据引用。

每轮组件检查共享只读定义和静态编码大小，仍独立检查每个组件，并保留完整响应大小与有限 JSON 校验。统计图后端返回的渲染错误会使该组件检查失败，不再被当作成功产物；失败不阻止其余组件返回诊断结果。

## 迁移

`--project-root <destination> --runtime-root <cache> migrate-project --source-root <legacy> --board <id>` 先列清单；加 `--apply` 才迁移。只复制选中看板及其历史引用的数据版本，流式核对数据引用，保留历史编号和批注事件；不删除源数据。目标已有同名看板时拒绝覆盖。

## 筛选性能

同一看板可绑定多个数据集。跨数据集联动要求图表属于同一联动组且字段类型一致，筛选候选项取各消费者可选值的并集。发布预览基于当前包中的固定数据计算；需要更新数据时可配置采集。

`loading.preloadFilterIds` 指定需要随结构返回首页选项的筛选器；每项最多100个值，高基数选项继续搜索分页。选项范围不随当前选择收缩，避免改变筛选语义。预加载结果缓存在运行目录 `filter-options/`，键包含字段和关联数据版本，删除后可重建。

页面以看板、数据版本、字段、数据集、搜索词和页号缓存筛选页，并复用进行中的相同请求；缓存最多256页。失败请求不缓存。大响应最多同时读取4个分块，仍校验顺序、完整字节数和JSON；不截断、抽样或丢弃图表数据。选项接口耗时现在可以在 `runtime_diagnostics` 的 `query_complete` 阶段查询。

## 本地数据计算

数据工具复用 stdio MCP 进程和本机 SQLite，单独计算无需启动 HTTP 服务。普通浏览器编辑、预览和批注使用本机回环 HTTP；MCP 预览按需启动该入口并共用进程生命周期，不增加常驻同步进程。完整数据保存在 `data.sqlite3`；看板配置及历史只保存不可变版本引用。指标卡与图表读取聚合结果，表格只读取当前页；筛选、排序、分页和全量 CSV 导出在本机执行。比例使用分子合计除以分母合计。

用 `dashboard_view` 读取交互结果，`dashboard_data_inspect` 检查行数、体积与耗时，`dataset_export` 导出全部匹配行。高基数筛选选项可搜索并逐页加载，超出聚合结果上限明确报错，不截断数据。标题与布局修改复用原数据版本。

旧快照可调用 `dashboard_migrate`，先生成备份再迁移全部配置历史；`dashboard_migration_rollback` 将备份恢复为新修订。小数据保留旧快照兼容。详细契约和复测命令见 [数据版本与查询](../../skills/executive-charts/references/mcp-read.md#数据版本与查询)。本地 AppBridge 验证与真实 Codex 宿主验证分别记录，不互相替代。

## 局部视图与明细接口

`dashboard_view` 默认返回完整 `document`。交互调用可传 `responseMode: "patch"`、`componentIds` 和 `expectedRevision`，返回 `{id, revision, componentIds, computed, statisticalArtifacts}`。`computed.components`、`tables`、`grouped` 只包含选中的组件；省略字段表示保留已有值，空数组表示清空。省略 `componentIds` 表示全部，空列表表示不计算组件。仅在需要重新加载筛选选项时传 `includeFilterOptions: true`。版本不符返回 `REVISION_CONFLICT`；先刷新最新定义再重试。MCP 结构化结果与文本回退返回相同的小结果；超过阈值时均返回分块描述，消费者读取完整分块。不得把摘要或截断文本当完整响应，详细协议见传输与诊断文档。

`component_data` 接受 `sort: [{field, direction}]` 与 `search`，沿用表格排序和子串搜索规则。指标定义面板展示 `semantic_inspect` 返回的实际结果。图表转表显示对应完整聚合结果，并在自身容器内滚动。主表默认每页 10 行，明确配置继续保留；搜索、排序、分页由后端执行。CSV 导出全部匹配行，HTML 快照保留当前计算视图。

本项目 MCP 中，有数据集绑定的组件在详情面板底部显示“明细数据”，打开面板后通过 `component_data` 读取当前筛选范围内的原始行，并携带当前版本检查。每页默认 10 行，搜索、排序和翻页在后端执行；明细的表格状态独立于看板主表，关闭面板后丢弃。来源与原始定义折叠区保留在明细之后。静态快照、无数据集绑定的组件不调用此接口。

## 性能测量

在独立项目中用合成数据核对导入、打开、筛选、聚合、翻页、排序、搜索和完整 CSV。记录请求范围、冷/热缓存、响应体积、峰值内存和磁盘大小，并对照独立计算的行数与合计。执行入口和范围按[开发检查](../operations/testing.md)。首次全字段子串搜索会扫描数据，自然字符串排序、多列排序及深页使用 OFFSET；缓存绑定不可变数据版本。

## COS 业务内容迁移与删除任务

本节仅用于既有 CloudBase 项目的资产维护。旧分享副本与作者资产使用独立前缀和引用。

工作区启用时先应用 `20261112020000_cos_assets.sql` 和 `20261112030000_cos_editor.sql`，再部署匹配版本的 Runtime。后一个迁移修复删除预览与确认的 SQL 变量引用，并让新建云端项目默认使用 `cos-v1`。原项目在显式迁移前仍使用 PostgreSQL 业务行；不能直接改格式标记来代替迁移。通过 `dataset_storage_inventory` 的 `cos.format` 检查实际格式，在线编辑接口返回的文档应包含 `storageFormat: "cos-v1"`。

新创建的 COS 数据包使用 Rust 从已校验的 SQLite 表生成 Parquet 行分片和单列候选项分片，保留 `query.sqlite3` 供服务器查询与缓存恢复。包描述新增 `dataFormat: "parquet-v1"`，沿用现有对象登记、数据版本与引用清理协议，不增加数据库迁移。原生程序或匹配的 UI 资源缺失时明确报错，不改写成 JSON 新包；服务器镜像已包含原生程序。旧包继续按原格式读取，元数据和版本声明仍使用 JSON。

配置分区字段时，Parquet 包保留分区到文件的索引和原始行序列，网页筛选仅下载匹配分片，跨分区明细与 CSV 仍按原行序输出。缺失字段与显式 null 分别保存。候选项可跨多个 Parquet 分片，读取旧包时仍兼容原 JSON 候选项索引。

迁移工具接收项目名和工作区根目录，凭据由运行环境提供。默认输出元数据清单，不上传或删除业务内容：

```sh
charts-design-runtime migrate-cos \
  --project <项目名> --workspace <工作区绝对路径>
```

预览清单后使用 `--apply` 执行。项目分片索引配置用于选择字符串或日期字段。工具复用已上传的数据包，检查数据校验值、上传分片行数、查询文件和配置内容；Parquet 分片下载并校验 SHA-256 后，再由原生程序实际解码核对字段与行数，候选项分片也逐片核验。仅在项目状态仍一致时原子切换指针。切换事务删除 PostgreSQL 中已迁移的业务分块；原草稿、检查点及发布配置改为 COS 引用。未完成分块没有可验证的数据版本时，必须先处理传输状态，不能直接清空。

迁移失败时保留源数据。新上传但尚未引用的对象保留在清单中，清理前检查其引用和迁移状态。全部切换后，重新加载兼容版本的服务进程以读取项目分片配置。回退时先完成反向数据迁移，再切换旧镜像。迁移期间暂停编辑；工具检查项目状态，并拒绝提交已经变化的快照。

历史版本删除由 `dashboard_version_delete_preview` 生成确认清单，再以返回的标识执行。最新、冻结及发布过的版本均可主动删除；关联多页面分享整体撤销。分享在最终登记成功后允许访问。上传与版本删除冲突时发布失败，暂存清理期限继续生效；“不过期”选项只在正式分享登记成功后生效。

删除任务保存在 PostgreSQL，先撤销访问，再删除 COS 对象的全部物理版本，最后清除业务行。失败任务可从版本中心继续清理。SCF 每 6 小时处理到期分享与失败删除任务，发布前继续要求最近 7 小时的成功清理记录。清理函数需要同一环境的 PostgreSQL 服务凭据及 COS 权限。函数仅在全部清理成功后更新成功心跳。部署后读取云端配置，确认告警和触发器的实际状态。

独立分享保持私有网关鉴权。新分享直接引用已有 Parquet COS 包；引用旧 JSON 包时，从其查询文件生成分享自己的 Parquet 行分片与候选项分片，保留原分区与行序，同一次多页分享按数据版本复用一次转换。旧数据包和既有分享不重写；不同新分享的旧数据转换文件各自持有，编码可复用本地缓存。到期清理只删除分享自身内容，不删除项目数据包。分享撤销阻止后续请求，不收回已经下载到浏览器的数据。物理数据清理以确认清单中的引用关系为准，不等同于数据库计费空间立即下降。
