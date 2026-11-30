# Typst 智能编辑

习题工作台的 **文本 → Typst**，以及讨论板的 **Typst 纸条**，使用同一套 CodeMirror 编辑器与本机 Tinymist 语言服务。

- 输入 `#tab` 可补全 `table`；公式中输入 `$ alp $` 可补全 `alpha`。
- 提示基于当前完整单元格或纸条，能识别其中的 `#let` 变量和函数。
- 自动补全，也可点击「补全」或按 `Ctrl / ⌘ + Space`；`Enter` 或 `Tab` 接受候选，`Esc` 关闭。输入法占用快捷键时使用按钮。
- 函数调用内自动显示参数；「参数」或 `Ctrl / ⌘ + Shift + Space` 主动查看。带占位符的补全用 `Tab` / `Shift + Tab` 移动参数位置。
- 悬停查看函数说明；`F12` 跳转当前文本内的定义，习题格也有「定义」按钮。
- 输入停顿后标记错误位置。只有获得焦点的编辑器自动诊断，阅读已保存的预览不会批量触发语言分析。
- 原有 `Ctrl / ⌘ + Enter` 行为保持：习题格渲染，讨论纸条保存。文字格式可切换 Markdown，原文保留。

智能提示使用 Tinymist 0.15.0，静态预览沿用 Typst 0.15.1。Tinymist 的上游函数说明主要为英文。不同单元格独立排版，所以不会把其他格的 Typst 变量自动注入当前格；图片仅使用已经上传且属于当前读者的图片。

## 服务位置与离线行为

浏览器请求助手的 `POST /_assist/typst/analysis`，助手转发到 `RENDERER_URL` 对应的本机 renderer 的 `/typst/analysis`。NAS 只转发，不安装或运行语言服务器。现有 renderer 容器增加 Tinymist，不增加单独的服务端口。

每次分析使用独立工作目录和普通 Unix uid，容器没有外部网络；不能读取文档根目录之外的文件，也不自动下载 Typst 包。分析有总时限，结束后清理进程与临时目录。完整源文只在当前请求中传递，不写入语言服务历史。

电脑离线时，编辑、草稿、保存以及已有缓存预览仍可用；状态栏说明语言服务不可用，后续请求自动重试。新预览仍须电脑在线。浏览器按需加载现有编辑器包，不下载 Tinymist 二进制。

## 构建与验证

源码中的 `renderer/Dockerfile` 在构建时调用 `install_tinymist.py`，从上游固定版本下载对应 amd64 / arm64 二进制并检查 SHA-256。启动时不下载安装。源码包不包含编译器二进制。

更新本机 renderer 镜像并重建该服务，再更新助手源码。`/renderer/healthz` 返回 `typst_intelligence: "Tinymist 0.15.0"` 表示镜像内已安装语言服务；实际补全还应通过上述助手 API 验证。

相关验证：`tests/test_typst_api.py`、`tests/test_typst_intelligence.py`、`tests/typst-editor.test.cjs`，以及讨论板、工作台、原有编辑器和 Typst 渲染回归测试。实际语言服务测试需要装有 Tinymist 的容器。

上游：[Tinymist](https://github.com/Myriad-Dreamin/tinymist/tree/v0.15.0)，[Apache 2.0 许可证](https://github.com/Myriad-Dreamin/tinymist/blob/v0.15.0/LICENSE)。许可证副本保存在 `renderer/tinymist-LICENSE.txt`，镜像内为 `/usr/share/doc/tinymist/LICENSE`。
