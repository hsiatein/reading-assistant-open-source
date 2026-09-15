# 接入 Codex

阅读助手在自己的容器内启动 `codex app-server --listen stdio://` 子进程，用 JSON-RPC 交换消息。浏览器只请求助手后端，不接触 Codex 凭据。镜像会安装固定版本的官方 CLI，不要求使用者复制原作者的程序或配置。该传输与初始化方式见 [官方 App Server 文档](https://learn.chatgpt.com/docs/app-server)。

## 用自己的 ChatGPT 账户登录

先启动服务，然后执行：

```sh
docker compose exec assistant codex login --device-auth
```

在自己的浏览器完成终端显示的登录流程。设备码登录是否可用取决于账户和工作区设置；具体条件与替代方法见 [官方认证说明](https://learn.chatgpt.com/docs/auth)。

```sh
docker compose exec assistant codex login status
```

登录完成后，打开助手「AI 讲解」再次连接。登录凭据保存在本部署的 `assistant-data` 卷中 `/data/codex`，重建容器会保留。不要将该卷、`auth.json` 或完整备份交给朋友。

## 用自己的 API Key 登录

如果使用 API Key，先在自己的终端环境设置 `OPENAI_API_KEY`，不要把值写入源码或示例文件。随后通过标准输入登录：

Linux / macOS：

```sh
printf '%s' "$OPENAI_API_KEY" | docker compose exec -T assistant codex login --with-api-key
```

PowerShell：

```powershell
$env:OPENAI_API_KEY | docker compose exec -T assistant codex login --with-api-key
```

使用自己的账户、权限和额度。ChatGPT 登录与 API Key 的计费方式及可用模型由对应账户决定；本项目不提供或代理共享账号。[官方认证说明](https://learn.chatgpt.com/docs/auth)

## 模型与工作边界

默认使用所装 Codex 的默认模型。需要指定时，在 `.env` 写入 `ASSIST_MODEL=你的模型ID`，再执行 `docker compose up -d assistant`。新的 AI 会话与讲稿任务使用该模型，已有会话可能保留创建时的设置；切换后请开启新对话。

`config/codex.example.toml` 是首次运行的配置模板，使用文件凭据存储与中等推理强度。已创建的数据卷不会被模板覆盖。

应用通过 app-server 的独立会话禁用终端、外部浏览器、插件等通用工具。讨论板仅获得后端提供的读书、检索、讨论修改、受限渲染工具。Python 与渲染器运行在各自无网络容器，无法读到 Codex 数据卷。

书籍片段、提问、附图或完整讲课小节会发送给所登录账户使用的模型服务；这些内容不是纯离线处理。系统朗读和普通讨论板操作不调用模型。

## 排查

1. `docker compose exec assistant codex --version` 检查 CLI 是否安装。
2. `docker compose exec assistant codex login status` 检查本部署账户。
3. 浏览器访问 `/_assist/status`，`ready: true` 表示认证连接可用；`/healthz` 只表示网页服务存活。
4. 如果容器不能访问模型服务，按网络环境设置容器代理或证书；不要复制他人的代理地址。本项目没有预置代理。官方证书配置见认证说明。
5. 需要退出本部署账号时：`docker compose exec assistant codex logout`。

协议接口会演进，升级 `CODEX_VERSION` 后请运行测试并实际验证一轮讲解与讨论工具。发布版固定 CLI 版本是为了可复现，不代表该版本永远是最新版本。
