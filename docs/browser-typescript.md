# 浏览器 TypeScript

习题工作台和代码实验室均可选择 **TypeScript · 浏览器**，计算电脑离线时仍可用。默认编辑区为空，标记为 `typescript` / `ts` 的书籍代码块可以导入代码实验室。

使用官方 TypeScript 6.0.3 的 JavaScript 编译器和语言服务 API（Apache-2.0），严格类型检查通过后编译为 ES2022，再交给既有浏览器 JavaScript 隔离内核执行。编译器只分析源代码，不运行它；服务器只提供文件和保存原始 TypeScript 源码、输出及版本，不执行或重新验证浏览器代码。

## 使用

- `Ctrl+Enter` 运行；`Ctrl+Space` 类型补全；`Ctrl+Shift+Space` 参数提示；悬停查看类型；`F12` 跳转本格定义。
- 支持接口、类型别名、泛型、枚举、标准数组、Map/Set、Math、JSON、Promise，以及 `console.log` / `print` / `display`。末尾表达式会显示结果，代码实验室可查看运行后的变量。
- 语法错误、严格模式类型错误会阻止执行，输出提供原始源码的行列位置。
- 同一习题的 TypeScript 内核跨格保留变量；仅成功运行的单元格参与其他单元格的类型提示。JavaScript、TypeScript、浏览器 Python 各有独立内核。
- 代码实验室每次新环境。习题内的 `let` / `const` 遵循 JavaScript 同名重声明规则，需要重新声明时使用「重启并运行全部」。改动类型声明后也应重启并顺序运行，避免类型与运行中的旧变量不一致。
- 中断、超时、刷新页面会清空变量和类型上下文；保存的源码和输出保留。刷新后先运行依赖单元格，才能恢复跨格补全。

不支持 DOM、文件、任意网络访问、npm 包、import/export、TSX/JSX、顶层 await、断点或单步。可用的类型声明只包含 ES2022 标准库与上述输出、定时器函数。编译分析上限 30 秒，计算上限 10 秒；可手动停止。运行时异常可能已经改变部分变量，此时建议重启内核。

## 加载与部署

普通阅读不会请求编译器。首次编辑或恢复一个 TypeScript 代码单元格时，语言服务需要按需下载本地 `typescript-worker.js`，约 **3.87 MiB**；另有约 4 KiB 的适配层，以及与 JavaScript 共用的约 219 KiB 运行组件。编译器响应使用一年 immutable 缓存，后续通常无需重新下载，清除浏览器缓存后例外。已经存有 TypeScript 单元格的页面会启动类型诊断，因而会触发首次加载。

NAS 无需安装 Node.js 或 TypeScript 服务；发布包已包含构建结果。开发时重建：

```sh
cd editor
npm ci
npm run build
```

`editor/build-typescript.mjs` 将官方编译器与 ES2022 类型声明打包进独立 Worker。版本固定在 `editor/package-lock.json`；产物、SHA-256 清单、许可证及第三方声明位于 `app/vendor/typescript/6.0.3/`。升级编译器或修改 Worker 逻辑时，同步更新适配器中的版本或请求版本参数，避免 immutable 缓存沿用旧构建。

编译 Worker 禁止联网；发射的 JavaScript 只进入 `sandbox="allow-scripts"` 的不透明来源 iframe 内部 Worker。该环境不能读取书页、助手接口或讨论板数据。运行记录标注 `runtime=browser`、`verification=reader-reported`，AI 批改不会声称服务端独立复现了结果。
