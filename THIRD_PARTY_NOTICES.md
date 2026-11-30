# 第三方组件

本项目原创代码与示例内容采用 MIT。下列组件保留各自许可，不因本项目的 LICENSE 改变。

| 组件 | 用途 | 许可与来源 |
| --- | --- | --- |
| CodeMirror 6 与编辑器依赖 | Python 编辑器 | MIT，打包文件的完整声明见 `app/vendor/python-editor-LICENSE.txt`；依赖版本见 `editor/package-lock.json` |
| Three.js 0.186.0、OrbitControls | 交互可视化 | MIT，见 `app/vendor/visual/THREE-LICENSE`；来源与校验值见同目录 `versions.json` |
| Codex CLI | AI app-server | 构建时从官方 npm 包 `@openai/codex` 安装；上游 Apache-2.0，见 [Codex 仓库](https://github.com/openai/codex) |
| Python、Node.js、Python 包、Chromium、FFmpeg、字体 | 容器运行时与工具 | 构建时安装，适用各自许可证；依赖声明见 Dockerfile 和 requirements 文件，镜像保留安装包自带声明 |
| GPT-SoVITS | 可选语音引擎 | 用户单独安装；上游及模型分别适用自己的许可，见 [官方仓库](https://github.com/RVC-Boss/GPT-SoVITS) |

分发源码不包含 GPT-SoVITS 代码、模型权重、参考声音、私人配音、第三方书稿或原部署的数据。用户接入的书籍和声音不自动获得本项目的 MIT 许可。

硬件实验镜像在构建时取得 CircuitJS（GPL-2.0-or-later）、Renode（MIT）、OpenModelica（AGPLv3 / OSMC-PL 许可选项）、Modelica 标准库及 Verilator（LGPL-3.0 / Artistic-2.0 许可选项）。保留各工具发行声明与 CircuitJS 固定提交源码链接，详见 docs/hardware.md。


## Optional Wolfram installation

The optional math bridge connects to a separately installed Wolfram Language kernel. This source distribution does not include Wolfram software or license files. Users supply their own installation; see `docs/wolfram.md`.


## 持久习题内核

构建时安装 jupyter_client 8.6.3、ipykernel 6.30.1、Matplotlib 3.10.6、IJulia 1.34.4 和 evcxr_jupyter 0.22.0，保留各发行包随附的许可证。上游源码与许可证：

- https://github.com/jupyter/jupyter_client
- https://github.com/ipython/ipykernel
- https://github.com/matplotlib/matplotlib
- https://github.com/JuliaLang/IJulia.jl
- https://github.com/evcxr/evcxr


## Typst

本机 renderer 构建时从官方镜像取得 Typst 0.15.1，用于排版习题单元格。Typst 采用 Apache-2.0 许可；[上游源码](https://github.com/typst/typst/tree/v0.15.1)与[许可证](https://github.com/typst/typst/blob/v0.15.1/LICENSE)。中文字体沿用 renderer 安装的 Noto CJK，字体保留系统包自带许可。源码分发包不包含编译器二进制或用户预览缓存。


## 浏览器 JavaScript

语法解析使用 Acorn 8.18.0（MIT），[上游源码与许可](https://github.com/acornjs/acorn)。完整许可保存在 `app/vendor/python-editor-LICENSE.txt` 中。浏览器执行使用浏览器原生 Worker；源码包也包含下述 Pyodide 浏览器 Python 运行时。


## Pyodide

包含 [Pyodide 314.0.7](https://github.com/pyodide/pyodide/tree/314.0.7)（MPL-2.0）和 CPython 3.14.2 浏览器构建。
许可证位于 `app/vendor/pyodide/LICENSE` 和 `app/vendor/pyodide/CPython-LICENSE.txt`。
原始 ESM、WASM、标准库及官方 wheel 文件保存在 `app/vendor/pyodide/314.0.7/`；各 wheel 内保留其许可证、第三方声明。
`reader-pyodide.js` 由 `editor/build-pyodide.mjs` 将保留的上游 ESM 打包为经典 Worker 启动接口；未修改上游源码。
版本锁定、包依赖和校验信息在同目录的 `pyodide-lock.json`、`manifest.json`；`tools/fetch_pyodide.py` 可重新获取原始资源。


## TypeScript

包含 [TypeScript 6.0.3](https://github.com/microsoft/TypeScript/tree/v6.0.3) 的 JavaScript 编译器、语言服务和 ES2022 标准类型声明（Apache-2.0）。
保留的许可证与第三方声明位于 `app/vendor/typescript/6.0.3/LICENSE.txt` 和 `ThirdPartyNoticeText.txt`。
版本与 npm 来源锁定在 `editor/package-lock.json`；`editor/build-typescript.mjs` 可重建 Worker。
编译器仅按需在浏览器加载，用户代码由既有隔离 JavaScript 内核执行。


## Clang / LLD 浏览器构建

包含 [binji/wasm-clang](https://github.com/binji/wasm-clang/tree/648c4a89997a351eef75cdaec3ef5b89d4937dec) 原作者发布的 Clang 8.0.1、LLD、内存文件系统、WASI sysroot 及未修改的 JavaScript 适配器，固定提交 `648c4a89997a351eef75cdaec3ef5b89d4937dec`。这是较老的实验性浏览器移植，不是 LLVM 官方维护的最新浏览器发行版。

分发目录 `app/vendor/clang/8.0.1-648c4a8/` 保留上游 `LICENSE`、`LICENSE.llvm`；`licenses/` 同时保留 LLVM 8.0.1 的 libc++、libc++abi、compiler-rt 及 wasi-sdk-5 对应 wasi-libc 的许可证、cloudlibc 许可证和 musl 版权声明。各组件按自身许可证分发；许可证原文与下载来源见该目录及 `licenses/sources.json`。资源原始 Git blob 与压缩/解压内容校验值见 `manifest.json`，可使用 `tools/fetch_browser_clang.py` 重新获取并核对。


## Weblings / 浏览器 Rust

使用 [Weblings](https://github.com/AngelOnFira/weblings/tree/d0cd7a9f3af7d8249b3948ac0e19d2afc0d01633)（MIT）的 sysroot 格式及 WASI 运行适配方式，编译器由 [wasm-rustc artifacts-test-7](https://github.com/AngelOnFira/wasm-rustc/releases/tag/artifacts-test-7) 提供。实际版本为 rustc 1.96.0-dev / Cranelift 0.130.0，属于实验性修改构建，不是 Rust 官方稳定浏览器发行版。

`app/vendor/rust/weblings-test7-d0cd7a9/licenses/` 保留 Weblings 和 builder 的 MIT 许可证、Rust 的 MIT / Apache-2.0 / COPYRIGHT、browser_wasi_shim 的 MIT / Apache-2.0，以及官方 Rust 1.96.0 发行包的完整第三方 COPYRIGHT HTML（gzip 压缩）。后端额外 crate 的许可证与包校验来源位于 `extra-crates/` 和 `sources.json`；Rust 构建分支的 Cargo.lock 与 license-metadata 作为补充资料保留。各依赖适用其自身许可，不能将整个运行时一概视作 MIT。

编译器和 sysroot 原始发行包 SHA-256、分发文件 SHA-256、WASI 适配库 Git blob 均记录于 `manifest.json`。源码与实验限制详见 `docs/browser-rust.md`。升级构建时须同步审查依赖和版权文件。


## Tinymist

renderer 镜像在构建时下载 [Tinymist v0.15.0](https://github.com/Myriad-Dreamin/tinymist/tree/v0.15.0) 官方 Linux 二进制并核对 SHA-256；源码包不包含该二进制。上游采用 Apache-2.0，版权 2023–2025 Myriad Dreamin, Nathan Varner；完整许可副本位于 `renderer/tinymist-LICENSE.txt`，安装后为 `/usr/share/doc/tinymist/LICENSE`。代码仅通过 LSP 调用未修改的上游程序。


## JSXGraph 数学画板

JSXGraph 1.13.3 采用上游提供的 MIT 许可选项。本地浏览器包及完整许可证见 `app/vendor/visual/jsxgraph-1.13.3.js`、`JSXGraph-LICENSE.txt`；来源与校验值见 `jsxgraph-source.json`。源码：https://github.com/jsxgraph/jsxgraph 。


## Noto Serif SC 界面中文字体

字体来自 `@fontsource-variable/noto-serif-sc` 5.3.0（Google，OFL-1.1）。按字区分片的原始 WOFF2 与完整许可证在 `app/vendor/fonts`，来源与 SHA 校验见 `source.json`。可选 Riot 字体不包含在源码包内，取得和运行数据安装说明见 `docs/ui-fonts.md`。
