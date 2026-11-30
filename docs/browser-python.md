# 浏览器 Python（Pyodide）

在习题工作台的「代码语言」或代码实验室的「运行语言」中选择 **Python · 浏览器**。
它与 **Python · 本机** 使用不同的内核与草稿，不会自动转换已有代码。
计算发生在当前浏览器，NAS 只提供静态资源并保存工作台答案和输出；本机代码服务离线时仍可使用。

## 常用库

已提供 NumPy、SciPy、SymPy、pandas、Matplotlib、NetworkX、scikit-learn，以及它们的依赖。
用普通 `import` / `from ... import ...` 导入，运行前按源码中的导入语句加载包。
这是固定的本地包集，不能任意安装 PyPI 包；动态构造的导入名不会被提前识别。
Python 标准库有浏览器限制，不能当作完整的桌面 Python 或 PyTorch/CUDA 环境。

```python
import numpy as np
import matplotlib.pyplot as plt

x = np.linspace(0, 2 * np.pi, 200)
plt.plot(x, np.sin(x))
plt.show()
```

Matplotlib 使用 Agg 后端，以 PNG 显示。省略 `plt.show()` 时也会在格子结束后显示尚未关闭的图像。
每次最多显示 4 张图，单图 base64 上限 2 MB，总计 4 MB；过大时请降低尺寸或 DPI。
表格、SymPy 结果先以文本显示，不执行任意 HTML 输出。

## 内核、补全与保存

- 同一习题工作台的 Python 浏览器格子共用变量，执行编号逐次递增；不同工作台互相隔离。
- 代码实验室每次运行使用新环境。默认空白，示例只在点击示例按钮后载入。
- 刷新页面、切换章节、关闭内核或中断都会清空浏览器变量。工作台代码和已经保存的输出、图像仍在 NAS；读取旧输出不会重新运行代码。
- 运行前提供基础补全。启动内核后，提供 Python 语法检查和 Jedi 的当前单元格静态补全、参数提示、文档与本格定义；同一内核已有变量名也可参与补全。
- 尚未支持浏览器断点、单步、交互 `input()` 和跨语言文件交换。浏览器虚拟文件随内核销毁，不代表电脑或 NAS 的实际文件。
- 加载运行时或包最多 120 秒，正式计算最多 60 秒。手动停止会终止 Worker 并清空该内核变量；耗时计算适合显式选用本机环境。
- AI 批改可读取源码及保存的文本和 PNG，但浏览器上报的输出不是服务器独立复现；批改验证明确标为未执行。

## 缓存与部署

版本固定为 Pyodide **314.0.7 / Python 3.14.2**。核心和预置包共约 56 MiB；不会在打开书页时一次加载。
选用浏览器 Python 只加载接口，第一次运行才启动解释器；库按需下载，Jedi 在首次语义提示时加载。
资源通过带版本的 URL 和长期 HTTP 缓存重复使用。浏览器可以清理缓存，因此这不是完整离线书库；第一次仍需要连接助手。
所有资源由助手本地提供，普通局域网 HTTP 也能运行，不依赖外部 CDN。无需在 NAS 安装 Python 库或执行用户代码。

源码分发包含已经准备的资源。重建资源时，在项目根目录执行：

```sh
python tools/fetch_pyodide.py
cd editor
npm ci
node build-pyodide.mjs
```

随后重新构建并启动 assistant 容器。脚本按官方锁文件校验 wheel 的 SHA-256，并记录核心文件哈希。
兼容启动文件由官方 ESM 通过 esbuild 打包为经典 Worker 脚本，官方源码文件保留在同一版本目录。
资源不全时 Python 浏览器选项会置灰；服务器重启后重新检测资源。
执行 iframe 不拥有书页同源权限，Worker 只能下载该版本的本地资源目录，不能访问助手 API 或任意网络地址。

官方资料：[包清单](https://pyodide.org/en/stable/usage/packages-in-pyodide.html)、[浏览器限制](https://pyodide.org/en/stable/usage/wasm-constraints.html)。
