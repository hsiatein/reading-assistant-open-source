# 阅读数据自动备份

在「设置 → 数据备份」查看备份数量、压缩包总大小、最近和下次备份时间、最近五份备份。默认开启，每 24 小时备份一次，最多保留 100 份；可关闭或设置保留 1–1000 份，也可立即手动备份。

任务由助手容器的后台协程调度，磁盘和压缩工作在线程中执行，不依赖浏览器、电脑模型服务、cron 或宿主机计划任务。服务启动时，没有备份或已到期则立即补做一次，不补齐停机期间的每一天。手动备份也更新下一次时间。失败后至少间隔一小时重试。当前部署使用单个 Uvicorn worker，同一数据目录只运行一个助手实例。

## 保存内容

- `reader.sqlite3`：阅读历史、字号、用户名、成就、个人纸条、讨论板、习题单元格、执行记录、批改、对话、讲稿及其他存于此库的设置。
- `uploads/`、`artifacts/`：用户和 AI 保存的图片、视频等附件；可视化源码存于数据库中。
- `ai-providers.json`、`ai-providers-draft.json`、`backup-settings.json`：已应用配置与草稿。
- `codex/` 中的配置、登录信息、会话、记忆和状态数据库，排除日志数据库、模型列表缓存等。Codex 与阅读数据库分别在线快照，不是跨进程事务；备份时正在生成的回复可能只保存到当时的进度。
- `ui-fonts/` 及 `BOOK_REGISTRY` 指向的书籍注册信息。

不包含书籍正文、源码、容器镜像、模型、本机执行服务、语音缓存、OCR 缓存、章节抓取缓存、部署回滚备份和日志。浏览器 localStorage 中的欢迎偏好、未提交的编辑草稿等不在服务器备份内。

## 位置与保留规则

备份位于 `ASSIST_DATA/automatic-backups/`，默认容器内为 `/data/automatic-backups/`，对应 Compose 的 `.state/automatic-backups/`。状态页空间统计是已完成压缩包大小之和，不含临时文件与历史部署备份。

每份为 `reader-<UTC 时间>-<随机标识>.tar.gz`。数据库使用 SQLite 在线 backup API，包含 WAL 已提交数据，并执行 `quick_check`。先保存数据库，再复制不可变附件。包内 `manifest.json` 记录文件大小和 SHA-256；完整重读校验通过、临时文件原子重命名后才按创建时间清理超额旧备份。备份失败不触发清理。缩小保留数量只在下次成功备份后生效。

只清理该目录内符合自动备份命名的普通文件，不递归删除任何目录，不处理符号链接、手动文件或 `.state/backups/` 的部署回滚备份。目录权限 0700，归档及配置权限 0600；不提供公开下载或网页一键恢复接口。备份含 API 密钥和 Codex 登录信息，必须作为私有数据保管，不加入开源发布包。同盘副本不能防护整块磁盘故障，可另行复制到其他设备。

## 验证与恢复

可以在现有助手容器内验证某份归档。命令只输出校验状态、文件数和创建时间，不输出内容：

```sh
docker compose exec -T assistant python -m app.backups /data/automatic-backups/reader-实际文件名.tar.gz
```

恢复需要维护操作，不会因访问网页自动执行：

1. 先验证归档，再停止助手容器；保留当前整个 `.state` 和 `books.json` 作为回滚副本。
2. 将归档解压到一个全新的私有临时目录。归档的 `data/` 是可恢复的数据目录，`config/books.json` 是书籍注册表，`manifest.json` 是校验清单。
3. 用 `data/` 作为新的 `.state` 内容，恢复注册表至实际 `BOOK_REGISTRY` 挂载源；不要把旧 SQLite 的 `-wal`、`-shm` 文件混入新目录。保留原来的备份目录供后续使用，校正文件属主为 Compose 中的助手用户。代码、模型与书籍服务仍由原有部署提供。
4. 启动助手，检查阅读位置、讨论板、习题及附件。未备份的缓存会重新生成，Codex 登录若已过期需重新登录。必要时停服并切回维护前副本。

## 接口

- `GET /_assist/backups`：只读状态，含 `enabled`、`retain`、`running`、`count`、`total_bytes`、`latest`、`last_attempt`、`last_success`、`next_backup`、`error`、`directory` 和 `recent`。
- `POST /_assist/backups/settings`：`{"enabled":true,"retain":100}`。
- `POST /_assist/backups/run`：提交立即备份任务，返回 202；忙时返回 409。

写接口沿用助手同源检查及 `X-Book-Assistant: 1` 请求头。状态不返回配置文件内容或密钥。
