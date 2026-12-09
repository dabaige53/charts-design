# DuckDB 查询数据迁移

在原项目或发布工作区停止写入后，从仓库目录执行。第二、第三个参数使用绝对路径。输出目录须尚未存在。

```sh
sh docs/migrations/duckdb/migrate.sh author "/absolute/old/project" "/absolute/new/project"
sh docs/migrations/duckdb/migrate.sh publication "/absolute/old/workspace" "/absolute/new/workspace"
```

作者模式读取 `dashboards/dashboards.sqlite3` 和当前看板引用的 `data/data.sqlite3`。发布模式读取 `current.sqlite3`，保留发布 ID、访问密钥、批注、筛选历史和采集计划。两种模式都在输出目录写入 SQLite 配置和 `data/data.duckdb`，只处理当前看板数据，并输出 JSON 统计。发生错误时，原目录仍可继续使用。

迁移结果使用独立的 DuckDB 查询数据引用。先确认目标 Runtime 已支持该格式，再用副本验证。已有分享包无需通过本工具迁移。发布运行目录中单独保存的执行日志和采集环境凭据需要随部署配置独立交接。

## 历史数据迁移提示词

> 将指定旧作者项目或旧发布工作区的当前数据迁移到一个新的目录。先查看输入目录类型和目标 Runtime 支持的数据库格式，再运行同目录的 `migrate.sh`。原目录只读。DuckDB 保存查询明细，SQLite 保存看板配置和业务状态。保留看板、组件、数据集和发布 ID，保留固定读者链接的授权、批注以及用户保存的筛选和列设置。无需迁移历史快照和检查点。
>
> 迁移后核对看板数、数据集数、行数、字段顺序和统计结果。作者项目检查打开看板和明细分页。发布区在隔离环境检查固定读者链接、读者权限、已保存筛选和导出。交付实际路径、迁移统计和失败原因。只有在目标 Runtime 能读取输出且检查通过后，才建议切换正式目录。
