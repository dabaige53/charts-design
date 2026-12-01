# 部署工作区预览服务

本机和云主机使用同一个 `publication-server`。它接收原项目 MCP 发布的完整看板或报告，提供固定预览链接、查看交互、位置批注和受令牌保护的管理接口。产品通过发布回执中的 `viewUrl` 打开或嵌入预览。

独立分享代理和远程作者服务器已退出默认部署。既有部署、链接与数据由其原有环境管理。当前入口为 `publication-server`，作者在原项目通过本机 MCP 编辑。

## 原生部署

使用与目标平台匹配的 `charts-design-core`，将同一次构建产生的 `runtime-ui/dist/preview.js` 和 `app.css` 放到同一目录。设置 `CHARTS_UI_DIST` 指向这个目录。浏览预览与写批注使用本机 SQLite。只有需要独立运行采集脚本的工作区才配置容器引擎、采集镜像和数据源凭据。

以独立服务账户运行。以 [工作区配置模板](../../deploy/workspace.example.json) 为起点，把 `serviceUid` 改为该账户 UID，`publicUrl` 改为读者实际访问的地址。同机预览可以在 `listen` 中绑定回环地址。两处存储目录由服务账户持有，权限为 `0700`。使用 [systemd 模板](../../deploy/charts-design.service) 时，设置为 `/var/lib/charts-design/current` 和 `/var/lib/charts-design/run`，将预览资源放在 `/opt/charts-design/preview`。管理令牌由服务环境变量提供。

```sh
charts-design-core publication-server --config /etc/charts-design/workspace.json
```

## 容器部署

在 `deploy/` 下复制 [环境模板](../../deploy/environment.example) 为 `charts.env`，设置至少 24 字符的随机发布令牌。复制 `workspace.example.json` 为 `workspace.json`，填入实际访问地址，保留容器 UID、容器监听端口 `8000` 和 `/data` 下的两个路径。从仓库根目录运行发布工作区初始化。

```sh
bun run deploy:init
```

该入口使用 [Compose 模板](../../deploy/docker-compose.yml)，默认把容器端口映射到宿主机的 `127.0.0.1:8000`，使用 `workspace-data` 卷保存当前包、批注与采集记录。已有作者部署的 `charts-data` 卷应作为原项目资产保留。`CHARTS_PORT` 可以调整宿主机端口。云主机通过 HTTPS 反向代理提供访问，参考 [Nginx 模板](../../deploy/nginx.conf)。代理需支持 256 MiB 发布请求，并避免记录含看板访问密钥的 URL。需要采集时，采用原生部署并按[发布工作区](publication-workspace.md)配置容器引擎和运行目录。

## 工作区接口

| 入口 | 用途 |
| --- | --- |
| `/health` | 查看进程状态与部署标识 |
| `/api/boards` | 使用读者或发布令牌读取目录 |
| `/view/<看板>/<密钥>/` | 在实际产品内预览已发布的看板、查看与新增位置批注 |

作者端 MCP 使用工作区 URL 和对应令牌选择目标。可从 [本机目标配置模板](../../deploy/publication-targets.example.json) 开始，令牌通过环境变量提供。本机及服务器工作区使用相同协议。发布和调度配置见[发布工作区](publication-workspace.md)。

## 生产自动部署

PR 合并后，主分支工作流会构建并上传通过检查的工作区镜像。配置 GitHub 的 `publication-production` 环境及 `CHARTS_PUBLICATION_DEPLOY_TARGET` 后，工作流才将镜像交给已经安装发布工作区配置和 `deploy/production-rollout.sh` 的主机。该环境还需提供对应的 SSH 主机指纹和部署密钥。
