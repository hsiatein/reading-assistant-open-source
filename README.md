# 阅读助手

给自己的 HTML 电子书和文档加上 AI 讲解、讲课、朗读、Python 实验和正文内讨论板。后端获取书籍页面，合成助手界面后再发给浏览器；书籍源文件无需插入脚本。

## 先运行

需要 Docker Engine / Docker Desktop（Linux 容器）和 Docker Compose v2。在本目录执行：

```sh
docker compose up -d --build
```

打开 [http://localhost:9540](http://localhost:9540)，进入「阅读助手示例书」。首次构建会下载容器依赖和 Codex CLI。运行时无需在宿主机安装 Node.js 或 Python。

默认无需配置 AI 或 GPT-SoVITS。系统朗读、文字讨论板、Python 面板可先用；AI 讲解、AI 讨论和讲稿生成需要使用者登录自己的 Codex。未配置 GPT-SoVITS 时，正文朗读和讲课使用浏览器提供的系统音色。未安装中文音色时，按面板提示安装系统语音包，或主动勾选「允许联网音色」。

本项目没有用户鉴权，所有访问者共享同一套数据与 AI 账户。默认仅监听本机 `127.0.0.1`；适合自己部署、个人电脑或可信内网，不直接暴露公网。

## 接入说明

- [Codex：登录、模型、API Key、协议与故障排查](docs/codex.md)
- [书籍：mdBook、HTML、外部 MkDocs、可选动画](docs/books.md)
- [GPT-SoVITS：无 WebUI 启动、参考文本、局域网、句级缓存和回退](docs/gpt-sovits.md)
- [部署、备份、升级与开发测试](docs/deployment.md)
- [脱敏与源码分发范围](docs/release.md)

## 功能

| 功能 | 说明 |
| --- | --- |
| AI 讲解 | 选中文字、公式源码或截图提问，保存会话与图片 |
| 讲课 | AI 读取所选完整小节，按老师的方式解释基础、例子与易错点，保存讲稿后逐句播放 |
| 朗读 | 从完整句子或段落开始；GPT-SoVITS 可用时按句缓存并预取后续 3 句，失败时切换系统配音 |
| Python | 空白编辑器、IntelliSense、断点、单步、变量查看；预装 NumPy、pandas、SciPy、SymPy 等 |
| 讨论板 | 木色板和纸条嵌入正文；拖动位置、附件、AI 回复、版本历史与恢复 |
| 可视化 | AI 可生成 HTML/Canvas/SVG/Three.js 交互页面、图片、视频，在隔离容器运行 |

讲稿、讨论、问答、附件和服务端语音缓存保存在本次部署的 Docker 数据卷。阅读进度、音色偏好、未提交草稿存在浏览器。打开已有讲稿不会自动播放。讲课、正文朗读和动画互相暂停，避免同时发声。

讲课目前依据正文文字与公式，不会自动附入页面插图；AI 讲解和讨论板可以手动附图。普通 HTML 需要有 `<main>` 正文；外部网站适配范围见书籍说明。

## 可选配置

复制 `.env.example` 为 `.env`，修改后执行 `docker compose up -d assistant`。

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `ASSIST_BIND` | `127.0.0.1` | 监听地址；可信局域网共享时改为本机 LAN 地址 |
| `ASSIST_PORT` | `9540` | 网页端口 |
| `BOOK_REGISTRY_FILE` | `books.example.json` | `config/` 内的书籍清单文件 |
| `ASSIST_MODEL` | 空 | 空值使用 Codex 默认模型；也可填账户支持的模型 ID |
| `ASSIST_SPEECH_URL` | 空 | GPT-SoVITS **缓存桥接服务**地址；不是原始 `/tts` 引擎 |
| `ASSIST_MATHJAX_URL` | 空 | 可选的本地 MathJax JS 地址，供未带排版引擎的页面使用 |
| `CODEX_VERSION` | `0.144.1` | 构建时安装的 Codex CLI 版本 |

## 许可

原创代码采用 [MIT](LICENSE)，第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。不包含私人书库、账号、模型权重或声音资源。