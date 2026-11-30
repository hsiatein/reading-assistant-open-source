# 发布验证

验证日期：2026-09-15。测试使用原创示例、临时数据和新建的独立 Docker 项目，未复制原实例账号或数据。

| 项目 | 结果 |
| --- | --- |
| 前端单元与交互回归 | 75 项通过，包括无 GPT-SoVITS、服务失败回退、停止后的迟到响应、系统缺少音色、讲课回退 |
| 后端测试 | 86 项发现，64 项通过，22 项按环境跳过；其中 21 项是 runner 环境专用测试，1 项需 FFmpeg |
| 语音桥接独立测试 | 在有 FFmpeg 的环境单独通过真实 WAV 转换、参考文本请求、缓存命中与参数变更失效测试；使用合成测试信号，无个人声音 |
| Docker 构建 | assistant、python、renderer 均从分发源码构建成功；Codex CLI 0.144.1 可执行 |
| 干净数据卷启动 | 示例书可访问，Codex 进程启动但未登录，语音未配置；三个功能容器健康 |
| 真实浏览器 | 自动选择系统中文音色并朗读；手动选择未配置的 GPT-SoVITS 后自动回退，保留当前句 |
| Python 实测 | 默认编辑器空白；NumPy 导入、单步和 ndarray 变量显示正常 |
| 脱敏检查 | 分发白名单与凭据/路径扫描通过；未包含原实例数据、模型、书稿和音频 |

本次没有在公开测试实例中登录真实 Codex 账号或运行真实 GPU 语音模型。Codex 问答与讨论工具使用假的协议端完成回归；实际模型使用者需用自己的账号和模型完成接入。通用语音启动脚本仍取决于使用者已安装的 GPT-SoVITS 与 GPU 环境。

测试宿主机的 Docker 默认地址池已满，因此仅测试实例用独立临时网段启动；分发 compose 文件保留 Docker 自动分配网络的默认方式。

## Julia 与本机执行服务增量验证（2026-09-15）

- 开源版前端 79 项通过，包括 Python／Julia 草稿隔离、语言匹配导入、运行锁定、真实 CodeMirror Julia 编辑器挂载与断点控件，以及原有系统语音回退。
- 后端发现 97 项：66 项通过，31 项按环境跳过（21 项 Python runner 专用、9 项 Julia runner 专用、1 项 FFmpeg）。
- 独立 Julia 真实执行测试 9 项全部通过：矩阵求解、统计、积分、求根、FFT、中文输入、运行错误、断点与单步、调用栈、停止、网络隔离、PNG 绘图、静态补全不执行代码、悬停、参数提示、定义跳转与语法诊断。
- 通过书库后端转发到另一台电脑，额外通过 3 项真实测试：断点与变量、PNG 绘图、IntelliSense；Python 的 NumPy 输出也验证为 10。
- Windows 启动脚本实测成功；本机 Python 与 Julia 容器健康。旧服务器上的 Python worker 已停止，书库继续正常提供页面。
- 运行镜像中 12 个 Julia 源码及依赖文件与交付文件哈希一致。Julia 1.10.12、LanguageServer 5.0.0、DebugAdapter 3.2.1、JuliaInterpreter 0.11.4；完整版本由 Project.toml／Manifest.toml 固定。
- 为固定版本的调试器加入了局部兼容处理，解决逐语句定义函数后单步进入时的 world-age 问题；保留上游实现。
- 本次浏览器检查通道无法连接，因此没有完成新增 Julia 界面的真实浏览器截图检查；已验证实际部署页面包含语言选择器，并通过真实编辑器 DOM 测试和部署后的端到端 HTTP 测试。前面的浏览器记录属于此前版本验证。

新代码服务使用独立项目与隔离容器，未把个人书稿、账号、语音模型或执行结果加入分发包。

## Windows 登录自启验证（2026-09-15）

- 注册当前用户的登录计划任务，延迟 20 秒、隐藏运行、失败间隔 1 分钟重试 3 次；立即触发后任务退出码为 0。
- Python 的 NumPy、pandas、SciPy、SymPy、scikit-learn、NetworkX、Jedi 导入和数值断言通过。
- Julia 的数值计算、数据表、CSV、FFT、积分、求根、Plots PNG、调试库加载及 LanguageServer 补全预热通过。
- 自动启动使用已有镜像，不下载或重建；日志写入运行目录，不进入分发包。
- 本次未重启 Windows；实际验证的是已注册计划任务的启动动作及服务就绪流程。

## Rust 与三语言自启验证（2026-09-15）

- 开源版前端 81 项通过（75 项 CommonJS 与 6 项 ES module），包括空白 Rust 编辑器、草稿隔离、代码块导入、调试路由、运行锁定、Rust CodeMirror 挂载，以及 Python、Julia 和系统朗读回归。
- 后端共 108 项：66 项通过，42 项按环境跳过；实际执行环境的 Rust 测试另外运行。
- Rust 真实容器测试 11 项全部通过：离线 crate、矩阵和 JSON、编译错误、中文标准输入、panic、断点和单步、调用栈、字符串及向量内容、停止、隔离、PNG 绘图、补全、悬停、签名、定义、编译诊断不执行程序、无效断点、宏断点每次循环只暂停一次。
- 通过书库服务器转发到执行电脑的 3 项真实测试通过：断点变量、绘图、智能提示。文档中的完整 Plotters 坐标轴、文字和正弦曲线示例也已实际生成图像。
- Rust 1.98.1 与 2024 edition；完整依赖版本由 Cargo.lock 固定。调试采用 LLDB 14，并处理当前 Rust 格式化器的地址读取兼容性和宏产生的多位置断点。
- 登录自启任务实际触发成功，退出码 0；Python、Julia、Rust 的依赖和智能提示预热均成功。执行网关在此实例中只监听指定的局域网网卡地址。
- 未重新启动 Windows；验证的是已注册计划任务的启动动作。本次前端采用 DOM 测试与实际部署 HTML 检查，未进行真实浏览器截图检查。
- 通用源代码、说明及启动脚本进入分发包；实际网卡地址、Windows 任务记录、日志、运行结果和既有个人数据未加入分发包。

## 统一硬件实验室增量验证（2026-09-15）

- CircuitJS、Renode、OpenModelica、Verilator 已实际构建在同一个 hardware 容器内；复用本机执行网关，由书库后端转发。
- 开源版前端 86 项通过，包括电路保存/恢复接口、空白草稿、按工具隔离、示例替换确认、请求路由、运行锁定与原生语音回退。
- 开源版后端 124 项：73 项通过，51 项按专用运行环境或 FFmpeg 条件跳过。新增硬件运行测试另在实际容器中执行。
- 通过实际书库后端的 9 项测试全部通过：CircuitJS 编译资源、Verilator 计数器波形、RC 充电解析值比较、Modelica 标准库弹簧模型、Renode UART、断点/变量/内存/反汇编/单步、编译错误、实验占用和停止、自定义断点/逐指令执行/主动暂停。
- CircuitJS 两种浏览器编译包、样式与 JavaScript 保存接口均经过 HTTP/DOM 验证；运行所需 FE310 SVD 和 Modelica 标准库预装在镜像内。
- 实际书页包含硬件实验室选项卡和按需加载的 iframe，无需重建书籍。
- 已运行现有 Windows 启动脚本，Python、Julia、Rust 依赖预热完成，四种硬件工具就绪，退出码为 0；未重启 Windows。
- 本次浏览器检查连接失败，未完成真实浏览器的画布操作及截图验证。上述页面验证采用 DOM 回归与实际部署 HTTP 检查。
- 当前是四类独立实验，尚未提供跨工具实时联仿。网页固件编译/调试当前支持 FE310；硬件源码编辑器暂未接入语言服务器。
- 分发包仅包含通用源码、构建文件、原创示例、测试及说明；私有地址、书籍、讨论数据、账号、语音模型、运行结果不进入发布包。

## 阅读设置、阅读历史与语音自启（2026-09-16）

- 开源版前端 93 项通过，覆盖字号预览与保存、恢复原始字号、正文位置记录、显式锚点优先、后台标签页保护、离线副本、历史安全展示、关闭页面时 keepalive 同步，以及既有系统配音回退。
- 开源版后端 131 项：80 项通过，51 项按专用运行环境或 FFmpeg 条件跳过。新增 7 项验证设置与每书最后位置的持久化、目录等权计算、旧请求保护、目录缺失时只报本章进度、路径验证及首页继续阅读链接。
- 实际书库部署验证了目录解析、阅读位置 API、数据库保存与首页继续阅读链接；临时测试记录带专用标记，验证后精确清理，没有生成虚假的用户阅读历史。
- 实例的 GPT-SoVITS 自启任务经过实际冷启动验证：先停止自有语音进程，再由 Windows 登录任务启动，GPU 检查和语音桥接就绪，任务退出码为 0。另实际合成短句，确认助手服务器获得有效 WAV 并可回放。
- 本次没有重启 Windows；验证的是已注册登录任务的启动动作。通用分发脚本通过 PowerShell 语法解析，沿用既有 voice/start.py 和用户本地 profile，未使用私有 GPU 环境运行公开版启动器；使用者仍需先配置并验证自己的 GPT-SoVITS 环境。
- 浏览器检查通道连接失败，未完成真实浏览器的画面与滚动操作检查；页面交互使用 DOM 回归，部署使用实际 HTTP 接口验证。
- 全书百分比是目录章节等权的位置估算，不是实际读完的内容比例。阅读记录从功能启用后开始，不推断此前未记录的阅读过程。
- 发布包保留原生语音回退，仅含通用源码、配置样例、说明和测试，不包含模型、个人参考音频、实际地址、账户或阅读数据。


## Wolfram 接入验证（2026-09-16）

- 开源版前端 95 项通过；后端发现 147 项，其中 90 项通过、57 项因需要各执行器环境或 FFmpeg 而跳过。
- 原实例前端 90 项通过；后端发现 144 项，其中 88 项通过、56 项按执行器环境跳过。
- 本机 Wolfram 13.0 原生测试 9 项通过：符号积分、精确求解、函数定义、变量与 TeX、独立内核、希腊字母、样条与极限、真实 PNG、停止、时限、串行执行和未开放符号拒绝。
- 真实助手通过局域网调用计算电脑，代码实验室运行/停止及图形保存成功；AI 讲解和讨论板 AI 均实际调用了 `wolfram_evaluate`，生成的图片分别保存为消息附图与讨论附件。
- 后台自动收存已在部署环境验证：提交后不轮询会话，完成结果仍保存；计算服务重启后，旧结果和 PNG 仍可从助手访问。
- 登录启动任务已注册并实际启动。另实测停止任务会连带退出桥接、释放端口，再次启动成功；未重启 Windows。
- 实际导出的曲线 PNG 已人工检查。浏览器导航连接超时，未完成新界面的浏览器截图检查；已通过真实 CodeMirror 挂载、DOM 交互回归及部署页面标记检查。
- 分发包只包含连接器、通用启动脚本、文档与测试；未包含本机 Wolfram 程序、许可证、个人地址、AI 账号或计算输出。开源版未配置 Wolfram 时，现有系统配音回退和其他功能的测试仍通过。

## 正文习题工作台（2026-09-17）

- 开源版前端 103 项通过。后端发现 159 项，102 项通过、57 项按环境跳过；没有把跳过计为通过。
- 真实本机 Python / Julia / Rust / Wolfram 内核均验证跨格变量与执行编号；Python / Julia 中断保留既有变量，Rust / Wolfram 中断明确关闭内核，不重放旧代码。
- 本机验证 pandas / NumPy、Julia DataFrames、Rust ndarray、Wolfram 数据交换、Matplotlib PNG、隔离 HTML 与 Verilator / Modelica / Renode 单元格。
- 私人测试实例完成一次真实 Codex 快照批改，返回逐格反馈；账号、数据、测试图片与会话均未进入分发目录。
- 增量同步、版本冲突、不可变快照、独立验证内核、AI 图片读取范围、Markdown 公式/图片与 iframe 隔离检查通过。
- 服务器已移除代码和渲染执行器，只向本机网关转发。本机 renderer 实际生成 PNG。
- 本次浏览器控制连接不可用，未完成真实浏览器截图验证；前端验证使用 DOM 交互测试。
- 分发包新增 jupyter_client 8.6.3、ipykernel 6.30.1、IJulia 1.34.4、evcxr_jupyter 0.22.0 的构建配置。不提供 ipynb 导入导出。

## Typst 与预览状态（2026-09-17）

- 开源版习题前端 19 项、习题后端 18 项通过；原实例后端相关回归 64 项通过。
- 实际 Typst 0.15.1 容器编译测试 5 项通过：中文公式、表格与分页、上传 PNG、源码行号错误、项目根目录限制、页数上限。
- 部署链路实际验证服务器转发到本机、持久 SVG 缓存、只读缓存请求、SVG 独立响应策略。未把 Typst 或其他执行器移到 NAS。
- 浏览器临时工作台使用正式前端源码及实际服务器的排版接口，验证 Typst 中文公式和表格、添加代码格后保留 Markdown / Typst 预览、刷新后恢复已保存模式。测试作答保留在临时服务中，没有写入用户工作台。
- 新单元格仍为空白；编译失败保留源码；电脑离线时读取已有 Typst 缓存，不隐式重新编译。
- 源码包只增加通用程序、测试和文档，未包含预览缓存、个人书籍、账号或部署地址。

## 浏览器 JavaScript 后备（2026-09-17）

- 开源版相关前端 40 项、后端与发布检查 71 项通过；原实例相关后端 69 项通过。既有视频测试使用独立临时目录，没有修改源码或私人视频。
- 前端回归覆盖所有远端离线时只启用 JavaScript、已有语言和草稿不被替换、服务恢复后重新可用、浏览器执行只保存结果、混合队列按序执行、静态语法检查不执行源码。
- 真实浏览器在全部计算服务离线的测试配置下，验证跨格变量与编号、42 的计算、输出保留、手动中断、十秒超时、实验室变量显示、网络与书页 DOM 隔离。
- 使用与外部文档相同的页面 CSP 重测跨格运行成功；独立执行框架保持 opaque origin，没有放宽外部文档本身的权限。
- 实际 NAS 部署验证服务探测、运行组件响应策略、浏览器输出保存与读取；专用测试工作台已删除。服务器仍未增加任何代码执行器。
- JavaScript 浏览器结果明确标记为读者端上报，AI 独立验证跳过该语言并说明原因；不把客户端结果当作服务器复现。
- 分发包增加浏览器原生执行、Acorn 8.18.0 解析器、通用探测代码、测试及说明；未包含私人配置、书籍、账户或运行记录。

## 浏览器 Python / Pyodide（2026-09-17）

- 相关前端 42 项测试通过；原实例后端 74 项、开源版后端与发布检查 76 项通过。后端检查在本机 Docker 中运行，未在 NAS 执行用户代码。
- Pyodide 314.0.7、Python 3.14.2 和预置包的固定文件校验通过。兼容启动文件经过真实浏览器验证，完整公开运行时和许可证纳入分发。
- 在计算电脑全部离线的页面配置下，七库真实计算通过：NumPy 求和、pandas 表格、SciPy 行列式、SymPy 积分、NetworkX 路径、scikit-learn 线性回归、Matplotlib PNG。
- 工作台验证跨格变量和执行编号、图像保存、刷新后保留输出且内核已结束、手动中断；Jedi 提供 NumPy 的 linalg / linspace 补全。
- 代码实验室验证默认空白、独立草稿、变量表、PNG 绘图、60 秒超时后终止 Worker 并恢复控件。
- 浏览器 Python 对助手 API 的 fetch 请求被 CSP 拦截；只允许固定版本的本地运行时资源，不拥有阅读页同源权限。无任意网络、断点、单步和交互 input() 支持。
- NAS 部署后验证健康状态、浏览器语言可用性、资源 CORS / 缓存响应、引擎及兼容运行时哈希；专用测试工作台保存与读回 PNG 成功，随后删除。
- 开源发布脱敏扫描通过：仅更新功能源码、公开依赖、测试和文档；没有导入私人配置、书籍、语音模型、账户或读者记录。


## 浏览器 TypeScript（2026-09-17）

- 相关前端 47 项测试通过；原实例后端 77 项、开源版后端与发布检查 79 项通过。所有后端测试在本机 Docker 运行，NAS 不执行读者代码。
- TypeScript 6.0.3 编译器及 ES2022 类型声明固定打包为 4,053,461 字节的独立 Worker，按需加载并使用 immutable 缓存；公开依赖许可证、第三方声明和构建源码已纳入清单。
- 官方语言服务验证严格类型错误、接口跨格补全、参数提示、悬停类型、本格定义、模块导入拒绝；只输出当前格的 JavaScript，不重放历史副作用。分析过程不执行用户源代码。
- 真实浏览器在计算服务全部离线配置下验证：第一格接口和变量、第二格运算均输出 42；point.x / point.y 类型补全；类型错误阻止运行；运行后刷新跨格诊断；手动中断无限循环并清空内核。
- 代码实验室验证默认空白、TypeScript 独立选择、泛型函数执行、输出和变量表；NAS 部署资源哈希、缓存/CSP、语言可用性以及书籍页面注入验证通过。
- 专用测试工作台保存并读回原始 TypeScript 与浏览器上报输出，保留 reader-reported 标记，随后删除测试工作台；未调用任何服务端执行接口。
- 开源同步保留私有配置隔离；发行扫描通过，没有加入账户、注册书籍、模型、阅读记录或私有网络地址。

## 浏览器 C/C++（2026-09-17）

- 相关前端 55 项测试通过；原实例后端 81 项、开源版后端与发布检查 83 项通过。编译器测试在本机 Node 的 WebAssembly 中执行，后端测试在本机 Docker 中执行，NAS 未增加执行器。
- 固定原作者 binji/wasm-clang 提交 `648c4a89997a351eef75cdaec3ef5b89d4937dec`，实际编译器 Clang 8.0.1。明确标明这是较老的实验性浏览器构建，以 C17/C++17 为基线，不等同最新 LLVM 浏览器发行版。
- 真实 WASM 编译验证 C 标准输入、UTF-8 中文输出、数学函数；C++ STL 容器、排序、累加和结构化绑定；成员补全、语法错误、非零退出码及各格独立环境。
- 真实浏览器在 PC 服务离线配置下验证工作台 C/C++ 顺序执行、输出、Clang Point.x / Point.y 成员补全、源代码错误诊断、手动中断无限循环；代码实验室 C++ 默认空白，读取预填输入 21 并输出 42。
- 采用 opaque-origin iframe 和 Worker，生成程序仅接受内存 WASI 导入，无任意网络、DOM、磁盘、线程、异常或调试支持。冷启动中断测试通过；程序限时 10 秒，编译和链接各限时 60 秒。
- 运行资源共 19,099,308 字节（约 18.2 MiB），首次运行按需下载，C/C++ 共用版本化 HTTP 缓存；上游 Git blob、压缩和解压内容 SHA-256 校验通过。保留 LLVM、WASI、标准库及适配层许可证和来源清单。
- NAS 部署后验证 39 本书状态、C/C++ 可用性、所有固定运行资源哈希、gzip/CORS/缓存响应、隔离页面 CSP 与书页注入。专用测试工作台验证标准输入随版本保存、旧输出保留旧输入，随后删除；未调用服务端代码执行接口。
- 开源分发扫描通过，278 个审核文件；仅同步功能源码、公开依赖、测试与文档，没有导入私人配置、账户、书籍、模型或运行数据。


## 浏览器 Rust（2026-09-17）

- 开源版相关前端 61 项、后端与发布检查 87 项通过。真实 WASM 编译在本机 Node / 浏览器中执行，后端测试在本机 Docker 中执行；NAS 未增加代码执行器。
- 固定 Weblings 提交 `d0cd7a9f3af7d8249b3948ac0e19d2afc0d01633` 和 `wasm-rustc artifacts-test-7` 的校验包，实际 `rustc -vV` 为 1.96.0-dev / Cranelift 0.130.0。清楚标明实验性修改构建，二进制的 commit-hash 为 unknown，不声称是官方稳定浏览器发行版或已认证的可复现构建。
- 实际 WASM 验证标准输入、UTF-8、Vec、HashMap、泛型、迭代器、Result；E0382 移动后借用与 E0308 类型不匹配阻止执行；panic、退出码 7、没有挂载宿主目录、各格独立等检查通过。
- 真实浏览器在计算电脑离线的配置下验证工作台顺序运行并输出「你好 42」和「6」，借用错误标注第 4 行、完整错误解释、手动中断无限循环；代码实验室 Rust 默认空白，显式编译后输出 42。
- 首次运行按需下载工具链 43,260,765 字节（约 41.3 MiB），未因打开页面或编辑而预加载。使用 opaque-origin iframe、固定资源 CSP、独立 Worker 和 WASI stdin/stdout/stderr；不要求 SharedArrayBuffer。完整 rust-analyzer、Cargo、外部 crates、断点单步与跨格变量不在此浏览器版本支持范围内。
- 本机 Rust 与浏览器 Rust 的语言 ID 和草稿独立；浏览器服务可用性、标准输入随不可变版本保存、AI reader-reported 来源标记及无服务端执行检查通过。
- NAS 部署后验证健康状态、39 本书、Rust 与 C/C++ 可用性、全部 Rust 运行资源与 Worker 哈希、gzip/CORS/缓存、页面 CSP 和书页注入。专用测试工作台验证新旧版本标准输入及旧输出，随后删除，没有调用服务器执行接口。
- 已同步固定依赖、原始许可证、Rust 官方完整版权资料（gzip HTML）及额外后端 crate 的许可和校验来源。分发扫描通过：319 个审核文件，不含私人配置、账号、书籍、模型或运行数据。


## 文本单元格统一入口（2026-09-17）

- 单元格先选「文本 / 代码」；文本再选「Typst / Markdown」，代码继续选择编程语言。顶部、底部和单元格菜单的文本新增入口统一；新工作台首格和新增文本均为空白 Typst。
- 存储仍使用既有 markdown / typst / code 格式，无数据迁移；已有作答的格式、内容和预览状态保持。显式切换类型或文本格式保留源码，并回到编辑状态，不进行隐式语法转换。
- 原实例与开源版各 27 项工作台前端回归通过。真实浏览器验证旧 Markdown 保持渲染、新文本默认 Typst、切换 Markdown 保留源码并预览、文本和代码切换、切回文本默认 Typst、实际 Typst 排版、保存及刷新恢复。
- NAS 已部署，健康检查及 39 本书正常，书页中完整工作台脚本与已审核本地源码一致。开源扫描仍为 319 个文件，仅更新前端、对应回归与文档；未复制用户数据或配置。


## 2026-09-17 — Exercise header interaction

- Titles are read-only. Clicking the title or any non-button header area toggles the body; the separate collapse/expand button is removed.
- Drag, focus-mode and delete controls do not toggle the body. The keyboard-focusable title also supports Enter/Space and exposes expanded state to assistive technology.
- Saved, remotely updated and restored draft layouts keep the header state synchronized. Existing saved titles and answer content are retained.
- All 27 notebook frontend checks passed in both the development and sanitized source copies, including header behavior, keyboard isolation, deletion, code execution routing and preview retention.
- A disposable local browser fixture verified mouse collapse, persisted collapse after reload, independent focus-mode clicks, keyboard expansion and preserved answer previews. Layout was visually checked.
- The deployed assistant returned healthy status; served chapter HTML contained the exact reviewed notebook JavaScript and CSS.



## 2026-09-17 — Lifetime learning achievements

- Six uncapped achievement series: focused reading, unique confirmed sections, cumulative learning days, personal saved notes, submitted workbenches, and workbenches explicitly judged correct by AI.
- 92 related backend checks passed for the development and sanitized source editions. The public video fixture used a container-local writable temporary mount; source mounts stayed read-only. All code execution for verification ran on the development computer.
- 42 frontend checks passed in each edition, including focus/visibility/sleep/BFCache boundaries, retry identity, distinct section completion, uncapped medal levels, sound gesture gating and mute persistence, notebook behavior and reading history.
- Real browser inspection verified medal layouts, material progression, showcase, next-level preview, Escape close, sound-toggle persistence and section-save controls using a disposable local fixture. No production learning records were created for tests.
- Deployment was preceded by an online SQLite backup and a source/image rollback copy. Read-only verification confirmed the gallery and API, the library and panel entry points, source-derived sections, and byte-identical gallery assets and injected tracker scripts.
- Existing personal notes and nonempty grading submissions are backfilled once. No historical focus time or unstructured AI correctness is inferred. SQLite interval union and unique source events prevent duplicate progress.
- No new runtime dependency, network font, media CDN, code executor on the book server, or extra AI request was added. A preflight scan runs before copying any file to the sanitized release directory; runtime state and private configuration remain excluded.


## 2026-09-17 — Ordered medal rarity colors

- Replaced cycling materials and eras with Common, Uncommon, Rare, Epic, Legendary, Mythic and Prismatic at levels 1, 6, 11, 16, 21, 26 and 31. Colors interpolate at intermediate levels, including the transition into a multicolor metallic rim, laurel and crystal.
- The entire medal appearance stays fixed from level 31 onward; level text and accumulated values continue increasing. All six achievement types use rarity colors and retain their individual icons.
- Six achievement frontend checks cover continuous color steps, unchanged capped appearance at levels 32, 35, 36, 50, 51 and 1001, the five-color Prismatic gradient, sound controls and existing counting behavior. A local browser fixture is used to inspect the ordered legend and presentation.
- This change only updates presentation and documentation; achievement thresholds and stored records are retained.


## 2026-09-17 — Whole-card library navigation

- A native stretched title link makes the entire book card clickable and keyboard accessible. It resumes the stored chapter and position, or opens the book homepage when no reading history exists. Explicit resume and catalog links remain independent.
- Seven existing backend reading checks passed. A disposable browser fixture verified blank-area clicks for both saved and unread books, and confirmed that the catalog link opens the homepage independently. Production reading records were not used as test data.


## 2026-09-17 — Reading-page achievement notices

- Right-side milestone cards display the earned medal and level with a short glow, optional synthesized sound, dismissal, and a gallery link that preserves the reading tab. They do not steal input focus. Hover and focus pause dismissal; reduced-motion preferences disable animation.
- Initial progress seeds a browser-local baseline; acknowledged levels survive page reloads. Queued levels coalesce per series, hidden pages defer presentation, and same-origin tabs share acknowledgements and the gallery sound preference. Audio requires an initial interaction.
- Thirteen frontend checks cover notification lifecycle, focus, background behavior, retry, persisted acknowledgement, shared mute, medal rendering and existing tracking. Eighteen backend reading/achievement checks passed, including read-only progress retrieval matching the gallery without exposing recent note text.
- Browser inspection used an isolated temporary fixture to check ordinary and Prismatic medals. Production achievement records were not modified for testing. No new dependency, media download, or code execution service was added.


## 2026-09-17 — Unified laboratory panel

- Replaced separate Code and Hardware tabs with one Laboratory tab and an in-panel experiment-type selector. The last selection persists, legacy tab preferences migrate transparently, and code-block imports still open code mode directly.
- Both tool panels remain mounted; switching preserves editor state and does not reload the hardware iframe. The inner panel scrolls independently under the selector.
- All 47 relevant frontend checks passed, covering tab keyboard navigation, legacy preferences, lazy hardware loading, draft retention, existing code execution and debugging controls, reading settings and narration. Visual inspection used a local fixture without executing student code.


## 2026-09-17 — Typst discussion papers

- New reader papers default to Typst; existing Markdown papers and drafts retain their format. Preview uses the existing PC renderer and NAS SVG cache. Saving source succeeds even when rendering fails. Reloads request cached output only.
- Format survives edits, AI tools, history and restore; legacy snapshots default to Markdown. AI tools preserve the existing format unless explicitly changed.
- Passed 89 backend checks and 44 frontend checks for discussions, versioning, exercises and achievement integration. A disposable local browser fixture verified real Chinese text, mathematical formulas, tables, saving and cached reload with the PC Typst service.


## 2026-09-18 — Docker-managed login startup

- Docker Desktop owns login startup; Compose containers retain `restart: unless-stopped`. The existing Windows task now runs `-WarmupOnly`: it waits for the Linux engine and services, then validates dependencies without starting Docker or invoking Compose. Manual startup and rebuild remain available.
- PowerShell scripts passed syntax validation. The migrated scheduled task completed successfully, including Python, Julia and Rust dependencies, plotting, IntelliSense and hardware/renderer readiness. The six service containers remained running without recreation. Windows login itself was not re-tested by rebooting.


## 2026-09-18 — Typst IntelliSense

- Real Tinymist completion, signatures, hover, same-document definitions and diagnostics; fresh offline sandbox per request. Analysis runs on the PC renderer. Existing Typst rendering remains available.
- Passed 49 editor/discussion/notebook frontend checks, 4 Typst API checks, 28 notebook backend checks, 6 Tinymist checks and 5 Typst renderer checks. Covers Unicode positions, completion snippets, preview/editor preservation, offline editing and document-root restrictions.
- NAS-to-PC completion verified after deployment. A disposable browser fixture confirmed visible completion candidates, without writing test notes to the reader database.


## 2026-09-19 — Windows service tray

- Two actual Windows process tests passed: detached child console handle is zero, Unicode arguments survive, stdout/stderr are captured and nonzero exit codes are preserved. The console-free wrapper also passed a PowerShell-to-Python child probe.
- Existing service task actions were backed up before migration; login delay/retry settings remain intact. Manual task starts restored GPU speech, native Wolfram and dependency warmup without service terminal windows. Real UI verified all three status rows and closing to the tray.
- Logging off and on has not been performed as part of this validation. Wolfram Windows container remains an independent experiment blocked by license validation; the source release does not include the private trial configuration or license.


## Docker 托盘启动（2026-09-19）

新增可选的托盘延迟启动 Docker、就绪检查、最多三次重试和串行依赖预热。5 项真实 Windows 启动器测试与 2 项隐藏进程回归通过，覆盖已有引擎复用、暂时失败恢复、重试上限、超时、无控制台窗口和退出码。程序使用源码哈希文件名，升级时可保留旧版本承载的服务进程。配置、日志、任务快照及个人 Docker 设置不进入源码包。


## 书库首页、VS Code 插件、文字定位 OCR 同步（2026-11-30）

- 从白名单源码重建的临时目录中运行：前端单元与交互测试 317 项全部通过；VS Code 插件单元测试 15 项全部通过。
- 后端发现 385 项：通过与环境跳过（83 项）之外，`test_asr_service`、`test_voice_cache` 因测试环境未安装语音依赖无法导入；两项讲课视频测试依赖未随源码分发的示例视频素材，失败与本次同步无关。
- 发布扫描（凭据、个人路径、私有网段）通过，另行人工检索用户名、主机名、内网地址与部署路径；插件提示中的实例地址已替换为 `localhost` 示例。
- 未包含 VSIX 构建产物、插件依赖目录、原实例的优化报告与部署备份路径。
