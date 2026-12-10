# 配置云端发布工作区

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

从旧的远程作者服务切换时，先用独立端口和发布数据卷启动新版服务。旧工作区的 Postgres 数据与原链接需要单独迁移或继续由旧服务提供。选一张多页 Dashboard 验证首次发布和同链接更新后，再调整域名的反向代理。

## 发布

将同一 Dashboard 的每个 Page 配置为同一个稳定的 `navigationGroup`。这个值在原项目的 `publication/<页面 ID>/publication.json` 中设置。一张 Dashboard 即使暂时只有一个 Page，也可以先设置分组，让以后新增 Page 时沿用同一分享链接。

在作者页打开「发布到工作区」，选择云端目标，核对所有 Page 的同步清单并确认发布。发布成功后点击「复制链接」。可以从任一 Page 再次发布，当前内容会一起更新，分享链接保持不变。
