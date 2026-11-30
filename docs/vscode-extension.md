# VS Code 前端接入

代码与操作说明位于 `vscode-extension/`。插件默认连接 `http://127.0.0.1:19540`，可在书库侧栏的齿轮入口设置后端 URL。

## 数据与通信

- 后端 `GET /_assist/client/catalog` 返回注册书籍的 ID、标题、继续阅读 URL 与已有阅读位置。
- 后端 `GET /_assist/client/outline?book=...` 返回校验过的书籍目录。
- 习题复用 `/_assist/notebooks` 接口及现有版本检查；批改、追问、输出和成就使用相同工作台 ID。
- 插件提供仅监听环回地址的流式代理，让内嵌书页沿用同源资源、SSE、浏览器 Worker 与已有交互。
- 内嵌页桥接操作包含宿主焦点、页面上下文、习题 ID、锚点定位，以及浏览器内核的运行和停止。
- 代码执行由已有本机计算服务或浏览器 Worker 承担；NAS 承担数据保存和请求转发。

## 原生 Notebook

使用 `book-assistant-exercise` 类型及 `ba-exercise:` 文件系统。URI 包含后端地址摘要和工作台 ID。VS Code 原生单元格保留后端 ID、运行语言、标准输入、折叠和预览设置；文本格支持 Markdown 与 Typst。

Ctrl+S 保存到后端。插件同步前使用版本号；冲突时保留本机恢复副本，提供两份快照的差异对比。每五秒检查当前已保存、空闲的 Notebook，将网页侧修改同步进来。编辑中的草稿保留在本机，等待用户保存或合并。

## 成就

沿用现有 `reader` 数据。插件侧栏与状态栏读取 `/_assist/achievements/progress`。从 0.1.1 起，专注时间由扩展宿主根据 `vscode.window.state.focused` 采样，通过 `POST /_assist/achievements/vscode-focus` 上报时间区间；该接口独立于书籍和章节。整个窗口内切换页面、编辑器、Notebook 和终端均持续计时，切到其他应用后暂停。内嵌书页将时间计量交给宿主。浏览器与多个插件窗口继续共用区间合并和学习日规则。

原文覆盖统计继续要求阅读面板可见、活跃且书页获得焦点，原始内容实际进入视野后累计。扩展宿主采样跳过休眠长间隔，失败请求保留原区间并在有效期内重试。

个人笔记沿用讨论板保存事件；习题提交及正确性沿用后端批改事件。原有工作台 ID 去重、区间合并、每日活动去重与正确答案分类继续适用。

## 工具箱与 Notebook 语言服务

0.2.0 的工具箱与编辑器选区集成位于 `vscode-extension/src/tools.js`，Typst Notebook 语言服务位于 `src/typst.js`。内嵌页桥提供受限功能名、AI 草稿、朗读选区、讨论草稿、代码导入、图片 OCR、公式取回、LaTeX 转换和习题定位；文件写入由原生插件持有的文档版本与选区控制。

语音入口使用独立的环回代理，保留普通网页焦点规则。麦克风在系统浏览器的 localhost 页面中手动启用。书页、原生 Notebook 和浏览器语音入口共用后端读者与学习数据。代码及 Typst 分析继续转发到电脑计算服务。

## 构建与测试

```sh
cd vscode-extension
npm install
npm test          # 模型、代理、工具箱与焦点计时单元测试
npm run package   # 生成 book-assistant-<版本>.vsix
```

`test/features-host.cjs`、`test/focus-host.cjs` 与 `test/host.cjs` 需要在 VS Code 扩展宿主中运行，用于验证工具箱、选区、公式转换、原生补全与焦点计时。

插件通过 VSIX 安装（「扩展」→「从 VSIX 安装」）。普通浏览器书页继续走原有交互路径；宿主适配仅在带有 VS Code 桥的内嵌页生效。
