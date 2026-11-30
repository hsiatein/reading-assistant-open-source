# 阅读助手

给自己的 HTML 电子书和文档加上 AI 讲解、讲课、朗读、Python／Julia／Rust 实验和正文内讨论板。后端获取书籍页面，合成助手界面后再发给浏览器；书籍源文件无需插入脚本。

## 先运行

需要 Docker Engine / Docker Desktop（Linux 容器）和 Docker Compose v2。在本目录执行：

```sh
docker compose up -d --build
```

打开 [http://localhost:9540](http://localhost:9540)，进入「阅读助手示例书」。首次构建会下载容器依赖和 Codex CLI。运行时无需在宿主机安装 Node.js 或 Python。

默认无需配置 AI 或 GPT-SoVITS。系统朗读和文字讨论板可先用；代码功能需要启动下述本机计算服务；AI 讲解、AI 讨论和讲稿生成需要使用者登录自己的 Codex。未配置 GPT-SoVITS 时，正文朗读和讲课使用浏览器提供的系统音色。未安装中文音色时，按面板提示安装系统语音包，或主动勾选「允许联网音色」。

本项目没有用户鉴权，所有访问者共享同一套数据与 AI 账户。默认仅监听本机 `127.0.0.1`；适合自己部署、个人电脑或可信内网，不直接暴露公网。

## 本机计算服务

习题工作台在正文中混排 Markdown、Typst、公式、图片和多语言代码，支持持久变量、执行编号、版本记录和 AI 逐格批改。服务器只保存和转发；代码与渲染不在 NAS 上执行。

在有足够性能的电脑上启动计算容器：

```sh
docker compose -f compose.code.yaml up -d --build
```

仅在同一电脑使用可保留默认回环监听。跨机器访问时，设置 `CODE_BIND` 为执行电脑的实际内网地址，并将服务器 `.env` 中的 `PYTHON_RUNNER_URL`、`JULIA_RUNNER_URL`、`RUST_RUNNER_URL`、`HARDWARE_RUNNER_URL`、`RENDERER_URL` 分别设为 `http://执行电脑内网地址:19888/python`、`/julia`、`/rust`、`/hardware`、`/renderer`，随后更新助手容器。Windows 也可使用现有 `start-code-service.ps1` 与开机启动脚本。Wolfram 为可选的原生服务，配置方式见相应文档。

旧部署升级时执行 `docker compose up -d --remove-orphans`，清理原服务器上的代码和渲染执行器。答案数据卷保留。

- [习题工作台：运行语义、批改、跨语言数据、部署](docs/exercises.md)
- 浏览器语言后备：计算电脑离线时仍可运行 JavaScript、TypeScript、浏览器 Python、C/C++ 及实验性浏览器 Rust，本机语言自动置灰；服务恢复后自动重新可选。无需额外安装解释器。

## 接入说明

- [Codex：登录、模型、API Key、协议与故障排查](docs/codex.md)
- [书籍：mdBook、HTML、外部 MkDocs、可选动画](docs/books.md)
- [GPT-SoVITS：无 WebUI 启动、参考文本、局域网、句级缓存和回退](docs/gpt-sovits.md)
- [部署、备份、升级与开发测试](docs/deployment.md)
- [脱敏与源码分发范围](docs/release.md)

- [Julia、Python：本机与远程执行、智能提示、断点调试、绘图](docs/julia.md)

- [Rust：离线依赖、智能提示、断点调试、PNG 绘图](docs/rust.md)

- [Wolfram：代码实验室、AI 数学工具、公式和图形](docs/wolfram.md)

## 功能

| 功能 | 说明 |
| --- | --- |
| AI 讲解 | 选中文字、公式源码或截图提问，保存会话与图片 |
| 讲课 | AI 读取所选完整小节，按老师的方式解释基础、例子与易错点，保存讲稿后逐句播放 |
| 朗读 | 从完整句子或段落开始；GPT-SoVITS 可用时按句缓存并预取后续 3 句，失败时切换系统配音 |
| 代码实验室 | 空白编辑器、IntelliSense、断点、单步、变量查看；Python 预装 NumPy、pandas、SciPy、SymPy 等；可选接入 Julia、Rust 与绘图，可将计算放在另一台电脑 |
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
## 硬件实验室

CircuitJS、Renode、OpenModelica 和 Verilator 共用一个本机执行容器。书页提供电路画布、RISC-V 固件调试、机电模型曲线和 HDL 波形；见[使用与部署说明](docs/hardware.md)。

## 阅读设置与历史

助手顶部「设置」可调整正文和回复字号；每本书的最后位置保存到助手服务器，首页提供「最近阅读」和「继续阅读」。百分比按目录章节等权估算；见[阅读设置说明](docs/reading-history.md)。GPT-SoVITS 可选登录自启见[配音接入说明](docs/gpt-sovits.md)。

- [浏览器 Python：七个科学计算库、图像、缓存与部署](docs/browser-python.md)

- [浏览器 TypeScript：类型检查、IntelliSense、跨格运行与按需加载](docs/browser-typescript.md)

- [浏览器 C/C++：Clang 来源、C17/C++17、标准输入、按需加载与限制](docs/browser-c-cpp.md)

- [浏览器 Rust（实验性）：来源、类型与借用检查、输入输出和限制](docs/browser-rust.md)


## 学习成就

书库和助手顶部均有「成就」入口。六条无限成长线包含焦点阅读、小节读完、累计学习日、个人笔记、提交习题和 AI 判定正确；支持动态勋章展示及可关闭音效。详见 [计数规则与使用说明](docs/achievements.md)。


## 统一实验室入口

阅读助手顶部选择「实验室」，在面板内的「实验类型」中选择「代码」或「硬件」。代码模式继续提供语言选择、编辑器与调试；硬件模式提供电路、固件、机电模型和 FPGA 工具。切换模式保留当前草稿和页面内会话，并记住上次选择的类型。正文代码块的导入按钮直接打开代码模式。


## 讨论板 Typst 纸条

新纸条默认 Typst，可切换 Markdown，支持预览、编辑和格式版本恢复。旧 Markdown 纸条及旧草稿保持原格式。本机负责 Typst 编译，NAS 保存源码与缓存；编译失败不影响内容保存。详见 [讨论板纸条](docs/discussions.md)。


## Typst IntelliSense

习题工作台和讨论板的 Typst 编辑器支持补全、参数提示、悬停说明、定义跳转与错误标记。Tinymist 集成在本机 renderer 容器，NAS 只转发请求；离线仍可编辑和保存。安装和快捷键见 [Typst 智能编辑](docs/typst-intellisense.md)。


## Windows 服务托盘

可用一个绿色书本托盘图标查看已配置本机服务、打开日志、启动或重启。计划任务入口使用无控制台启动器，避免登录后弹出多个终端。见 [安装与恢复说明](docs/service-tray.md)。


## 祥子陪读（彩虹屁）

在设置中分别管理十个触发环节、频率、语气和音量。复用 Codex 小模型与逐句配音缓存，无 GPT-SoVITS 时回退浏览器中文音色。详情见 [陪读与补全按键说明](docs/companion.md)。


## AI 服务与模型优先顺序

默认仍使用 Codex，也可以在设置中添加 OpenAI 兼容 Chat Completions 服务、排列优先顺序，并为讲解、讨论、批改、讲课和陪读单独指定首选。支持图片、流式工具调用及开始输出前的故障回退。密钥只保存在服务器私有数据目录。参见 [配置说明](docs/ai-providers.md)。


## 公式截图 OCR

助手的「公式 OCR」支持截图粘贴、上传、LaTeX 编辑与预览，以及带入 AI 提问。PaddleOCR-VL-1.6 在计算机 GPU 的独立容器中推理，NAS 仅转发、保存结果缓存。模型及缓存不包含在源码包中。详见 [选型、限制与部署说明](docs/formula-ocr.md)。

同一服务还提供普通文字识别和原生文字定位（Spotting）：返回文字区域与原图像素坐标的四边形，接口与字段见上述文档。


## 书库首页

首页支持按书名、领域、上次阅读章节搜索（`/` 聚焦，Esc 清空），并检索各书目录中的章节标题，直接跳到对应章节。提供分栏、书架、卡片、列表四种视图，可按领域、阅读状态分组或不分组，按默认顺序、最近阅读、书名、进度、最新加入排序；支持在读／未开始／读到末尾／收藏及领域筛选、收藏和「随便翻翻」。分栏视图先按列向下排列，避免长短领域并排时产生空白。视图、分组、排序和收藏保存在助手服务器。


## VS Code 插件

`vscode-extension/` 提供 VS Code 前端：书库侧栏、内嵌书页、原生 Notebook 习题、工具箱、选区送入 AI／朗读／讨论板／代码实验室、阅读历史与学习成就。插件连接已部署的阅读助手后端，代码仍由本机计算服务或浏览器 Worker 执行。专注时间由 VS Code 窗口焦点统一统计。见 [VS Code 前端接入](docs/vscode-extension.md)。
