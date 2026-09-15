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
