# 部署、数据与开发

## 服务划分

`assistant` 负责书籍代理、助手 UI、SQLite、Codex 子进程与音频队列；`demo-book` 只提供原创示例网页。`compose.code.yaml` 中的 Python、Julia、Rust、硬件和渲染容器在执行电脑运行，均无外网；服务器不保留代码执行器。没有给它们挂载主机目录、Docker socket 或助手数据卷。

默认镜像使用 Linux 环境，建议可用内存至少 4 GB。GPU 只用于用户另外部署的 GPT-SoVITS；本项目的网页、Codex 连接和软件渲染不要求本机 GPU。初次构建可能较久，运行 `docker compose ps` 查看服务。

若本机 9540 端口被占用，复制 `.env.example` 为 `.env`，修改 `ASSIST_PORT`。目录里不预置任何个人代理；需要代理时使用自己 Docker 的代理配置。不要把实际代理凭据写进仓库。

若 Docker 提示默认 IPv4 地址池已满，应先检查本机现有网络和路由，再为该项目的 default 网络指定不重叠的子网，或调整 Docker 默认地址池。项目不预置固定子网，以免与使用者网络冲突。

## 数据在哪里

服务器 Compose 使用 `assistant-data` 保存数据。本机计算 Compose 的 `python-control`、`julia-control`、`rust-control`、`hardware-control`、`render-control` 仅用于 Unix socket 通信。

| 位置 | 内容 |
| --- | --- |
| assistant-data `/data/reader.sqlite3` | AI 会话、讲稿、讨论板、纸条、习题工作台、作答版本和运行结果 |
| `/data/uploads`、`/data/artifacts` | 上传图片和生成作品 |
| `/data/codex` | 使用者自己的 Codex 凭据及会话状态 |
| `/data/speech` | 语音缓存、声音标识与句子元信息 |
| 浏览器存储 | 阅读/播放位置、偏好、尚未提交的草稿 |

这是单用户共享数据模型，没有访问者隔离。跨站修改请求有来源检查，但它不能替代账号登录或网络访问限制。

## 升级与备份

先停止正在生成的任务并备份数据，再更新代码和重建：

```sh
docker compose stop assistant
docker compose cp assistant:/data ./private-backup
docker compose up -d --build
```

`private-backup` 包含凭据和私人内容，应移到源码目录之外并妥善保存，不能发给朋友或提交 Git。恢复时应停止 assistant，将备份内容复制回其 `/data`，确认 UID 1000 可写，再启动。恢复范围包括整个数据目录，不只 SQLite 文件。

`docker compose down` 保留命名数据卷；不要在需要保留数据时添加 `--volumes`。发布源码与备份私人实例是两件不同的事。

## 开发测试

前端测试需要 Node.js 22+：

```sh
npm ci
npm test
```

后端测试使用 Python 3.12 与 `requirements.txt`。测试使用临时目录和假的 Codex 协议端，不会调用真实模型：

```sh
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v
```

Python runner 的 Linux 隔离测试需要对应 runner 环境，缺失时会标为 skipped；语音桥接的 WAV 转换测试需要 FFmpeg。完整部署还应手动验证 Python 单步、变量查看、系统音色、讨论板拖动和一次 AI 提问。

编辑器已附带可分发的构建产物。修改编辑器源码后：

```sh
cd editor
npm ci
npm run build
```

修改后以实际通过的测试和构建为准。源码附带的 `VALIDATION.md` 记录本次发布实际验证的范围，不把跳过的项目算作通过。
