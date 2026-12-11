# 配置云端发布工作区

标准工作树与发布工作区结构见 [标准工作树与发布流程规范](project-and-publication.md)。

## 本地作者端

在运行作者端的本机保存一份发布目标 JSON 文件。在启动作者运行时的环境中，将 `CHARTS_PUBLICATION_TARGETS` 指向这份文件的绝对路径。

```json
{
  "defaultWorkspace": "cloud",
  "workspaces": {
    "cloud": {
      "url": "https://charts.example.com",
      "tokenEnv": "CHARTS_CLOUD_PUBLISH_TOKEN",
      "wholeDashboard": true
    }
  }
}
```

将 `url` 换成实际云端发布服务的地址。将发布凭据存入作者运行进程的 `CHARTS_CLOUD_PUBLISH_TOKEN` 环境变量。若已配置其他工作区，把 `cloud` 加入现有 `workspaces`。原项目若已在 `charts-project.json` 中设置 `publication.targetWorkspace`，该值会覆盖 `defaultWorkspace`。

如果凭据随私有 JSON 保存，在作者端用 `token` 替换 `tokenEnv`，在云端用 `managerToken` 替换 `managerTokenEnv`。两处使用同一凭据。将文件放在仓库外，仅授予运行进程读取权限。

## 云端

部署 `charts-design-core publication-server --config <workspace.json>`，将 `publicUrl` 设为读者访问的 HTTPS 地址，云端 `managerTokenEnv` 对应的环境变量使用同一发布凭据。可以从 [工作区配置示例](../../deploy/workspace.example.json) 开始。

### GitHub Actions 部署

在部署主机的 `/opt/charts-design` 安装 [Compose 配置](../../deploy/docker-compose.yml) 和[部署脚本](../../deploy/production-rollout.sh)，保留各自在仓库内的相对路径。将云端设置保存为 `deploy/workspace.json`，由容器的服务账户 UID 10001 读取。Compose 从 `deploy/charts.env` 加载环境变量。如果凭据已写入 JSON，可用空的环境变量文件。两个路径也可以分别用 `CHARTS_WORKSPACE_CONFIG` 和 `CHARTS_ENV_FILE` 指定。将 HTTPS 反向代理指到 Compose 暴露的本机端口。

在 GitHub 的 `publication-production` 环境中设置 `CHARTS_PUBLICATION_DEPLOY_TARGET` 和 `CHARTS_DEPLOY_KNOWN_HOST`，把部署密钥存为 `CHARTS_DEPLOY_SSH_KEY`。运行 [Deploy publication workspace](../../.github/workflows/publication-deploy.yml)，选择包含整张 Dashboard 发布功能的版本标签。工作流先启动镜像检查发布接口和预览资源，再把镜像送到部署主机。

## 发布

一个标准作者项目目录即一张 Dashboard，由 `charts-project.json` 维护 Dashboard ID、页面顺序、默认页、发布与采集配置，单 Page 与多 Page 使用同一结构。

保存与正式发布分离。发布按 Dashboard 的页面清单打包，将用到的 `pages/<pageId>/page.json`、SQL、指标、资源、Page 级 `annotations.sqlite3`（公开作者批注）、共享 `data/data.duckdb` 与启用时的 `collector/` 一起交付到发布工作区的 `dashboards/<dashboardId>/`。工作区通过 `current.sqlite3` 管理固定链接 `/dashboard/<dashboardId>/<accessKey>/`、访问权限、当前发布版本和采集计划，通过运行目录的 `operations.sqlite3` 记录采集执行。

单页扩成多页、修改标题或调整页面顺序后重发，沿用同一固定读者入口。采集或发布中途失败时，读者继续访问上一次成功的内容和数据。
