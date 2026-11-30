# Rust · 浏览器（实验性）

工作台和代码实验室新增独立选项 **Rust · 浏览器（实验性）**，内部语言 ID 为 `rustwasm`。现有 **Rust · 本机**（`rust`，evcxr / rust-analyzer）保持独立：草稿、可用状态与执行环境各自保存，不自动把旧 Rust 代码换成浏览器语言。

## 选择与来源

Rust 编译器核心优先采用 `rustc`；纯浏览器移植尚没有公认的、与官方原生发行版同样成熟的方案。本集成选择 [Weblings](https://github.com/AngelOnFira/weblings)，原因是提供真实 rustc 类型与借用检查、编译为 WASM 后执行，且使用单线程 Worker，兼容既有局域网 HTTP，不依赖 SharedArrayBuffer 或修改整个书库的跨源隔离策略。

它使用修改过的 `rustc` 前端，后端是 Cranelift → clif2wasm / Waffle → riwl 链接器。**这不是官方稳定 Rust 的浏览器发行版，也不是 LLVM 后端。** Weblings 原作者明确披露部分翻译后端和链接器使用 AI 辅助编写，不能据此承诺与原生 rustc 等价的代码生成正确性。

固定 Weblings 提交 `d0cd7a9f3af7d8249b3948ac0e19d2afc0d01633`，构建包来自 `AngelOnFira/wasm-rustc` 的 `artifacts-test-7`。实际 `rustc -vV` 返回 **1.96.0-dev / Cranelift 0.130.0**，commit-hash 为 unknown；编译器二进制的完整源码提交无法从该输出核验。我们锁定上游发行包 SHA-256、适配库 Git blob 和本地压缩/解压资源 SHA-256，保留获取脚本和来源资料；不声称完成了可复现构建认证。

## 使用范围

- 新建代码为空。每格输入包含 `fn main` 的完整程序，edition 2024；各格独立编译运行，不共享变量或文件。
- 支持常用 Rust 语法与 `std`，例如泛型、枚举、`Option` / `Result`、`Vec`、`String`、迭代器、`HashMap`。类型错误、所有权和借用错误阻止运行。
- `std::io::stdin()` 读取运行前预填的「程序输入 · stdin」。工作台最多 16,000 字符，随答案版本保存，历史快照及 AI 批改均可读取。输入用尽后返回 EOF，不是交互终端。
- 编辑器提供 Rust 高亮、关键字和本格标识符的基础补全。首次运行加载编译器后，启用 rustc 类型与借用诊断；**没有接入 rust-analyzer 的语义补全、悬停、参数提示或定义跳转**。
- `println!` / `eprintln!` 支持 UTF-8。panic 使用 abort，作为运行失败显示，不能依靠 `catch_unwind` 恢复。非零退出码也标记为失败。

暂不支持 Cargo、外部 crates、用户过程宏依赖、线程、网络、子进程、真实文件系统、断点、单步或变量调试。标准库中需要操作系统的能力不保证可用。学习结果如涉及复杂泛型、浮点精度、unsafe 或程序正确性，应使用已有本机 Rust 复核。

## 运行与加载

编译、链接、代码执行都在读者浏览器的隔离 Worker 中进行。生成程序只接受 WASI 导入，运行阶段仅提供 stdin/stdout/stderr，没有书页 DOM、存储、网络或文件目录权限。NAS 只提供公开依赖和保存数据；AI 看到的执行输出标为 `reader-reported`，NAS 不重跑验证。

打开书页、选择语言、编辑或基础补全不下载完整工具链。首次运行按需获取：

| 资源 | gzip 传输字节 | 解压字节 |
| --- | ---: | ---: |
| rustc.wasm | 19,849,383 | 87,871,387 |
| WASI 标准库 bundle | 23,411,382 | 71,313,335 |
| 合计 | **43,260,765（约 41.3 MiB）** | **约 151.8 MiB** |

另有少量编辑器适配脚本和 Worker。版本化 URL 使用长期 HTTP 缓存；无需 CDN，C/C++ 工具链也不因使用 Rust 而额外加载。编译器实际运行会占用更多内存，手机等内存较小的设备可能无法运行。

资源加载最多 180 秒、编译最多 120 秒、运行最多 10 秒；可手动中断。中断会销毁 Worker，取消正在加载或计算的工作；已保存代码、输入与输出保留。重新运行会重建环境并复用浏览器 HTTP 缓存。

`tools/fetch_browser_rust.py` 可重新下载、校验并生成运行资源，需支持 zstd 的 tar；`node editor/build.mjs` 重建编辑器和 Worker。分发时保留 `app/vendor/rust/weblings-test7-d0cd7a9/licenses/`，其中官方 Rust 的完整版权文件为 gzip 压缩 HTML，额外后端依赖的许可证及包校验单独保存。获取运行资源的脚本保留现有许可证，不重新生成版权资料；升级版本时应同步更新两者。
