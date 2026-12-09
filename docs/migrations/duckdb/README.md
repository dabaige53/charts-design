# DuckDB 查询数据迁移

在原项目或发布工作区停止写入后，从仓库目录执行。第二、第三个参数使用绝对路径。输出目录须尚未存在。

```sh
sh docs/migrations/duckdb/migrate.sh author "/absolute/old/project" "/absolute/new/project"
sh docs/migrations/duckdb/migrate.sh publication "/absolute/old/workspace" "/absolute/new/workspace"
```

作者模式读取 `dashboards/dashboards.sqlite3` 和当前看板引用的 `data/data.sqlite3`。发布模式读取 `current.sqlite3`，保留发布 ID、访问密钥、批注、筛选历史和采集计划。两种模式都在输出目录写入 SQLite 配置和 `data/data.duckdb`，只处理当前看板数据，并输出 JSON 统计。发生错误时，原目录仍可继续使用。

迁移结果使用独立的 DuckDB 查询数据引用。先确认目标 Runtime 已支持该格式，再用副本验证。已有分享包无需通过本工具迁移。发布运行目录中单独保存的执行日志和采集环境凭据需要随部署配置独立交接。
