# 公式截图 → LaTeX / Typst

在阅读助手选择「公式 OCR」，粘贴、拖放或上传 PNG / JPEG / WebP 截图，点击右侧同一行的「识别公式」。截图直接显示在粘贴框内，整块区域仍支持点击选择图片、拖放及粘贴，图片不提供独立交互。也可以从正文统一右键菜单打开。建议每次裁剪一条公式或一组相连公式，文件上限 8 MB。

OCR 面板打开时，可在书页正文按住鼠标右键拖出矩形，松开后自动截图并识别，随后自动转换为 Typst。任意方向都可框选；普通右键单击仍使用统一菜单，Shift＋右键不启用框选。Esc、窗口失焦、滚动、切换功能或关闭面板会取消未完成的截图。编辑器、输入框、导航及助手面板保留原有右键行为，识别忙碌时不会重复提交。

区域截取在浏览器内使用随助手提供的 [html2canvas 1.4.1](https://github.com/niklasvh/html2canvas)（MIT）根据当前页面 DOM 渲染，第一次打开 OCR 面板才加载约 199 KB 的脚本，不访问公共 CDN；适用于 HTTP 局域网入口，无需录屏权限。固定 npm SHA-512 及文件 SHA-256，许可证、来源清单和重新获取脚本 `tools/vendor_formula_capture.py` 随源码发布。考虑页面滚动、缩放和设备像素比，截图排除助手面板与框选遮罩，最长边不超过既有的 2400 像素处理预算。截图只在内存中传递，不写入截图或 OCR 结果缓存。

长章节只复制与选区相交的内容块及其祖先路径，并保持内容块原来的视口位置；不复制整章公式。松开鼠标后先移除遮罩并让浏览器刷新，再执行截取。临时副本会把现代 CSS 颜色转换为截图组件可识别的 RGB，并排除 MathJax 隐藏的辅助 MathML，防止截图重影；原页面的样式和无障碍公式保持不变。截图过程有 8 秒超时及内容复杂度上限，失败、取消或超时均清理临时副本并恢复按钮，可重新框选。

DOM 截图并非浏览器原生像素截屏，复杂 CSS 不保证完全一致；包含嵌入式页面、视频或未授权跨站图片的区域会明确提示使用系统截图后粘贴。截图失败时保留已有公式，不把失败当作识别成功。

识别后同时保留 LaTeX 与转换得到的 Typst，各自可以修改源码、预览、复制和带入 AI 提问。「复制 Typst / 复制 LaTeX」固定在面板顶部，滚动时仍可操作；复制成功只在按钮上短暂显示「已复制」。也可直接在 LaTeX 框粘贴已有公式，无需截图或启动 OCR 模型。LaTeX 支持复制原文或带 `$$` 的 Markdown 公式；Typst 源码包含 `$ ... $` 数学定界符，可直接粘贴到 Typst 工作台或纸条。带入 AI 提问保留原草稿，由读者确认发送。

在「设置 → 公式 OCR」选择 Typst 优先或 LaTeX 优先，两种格式都会保留。默认 Typst 在上；未设置过全局顺序时继续沿用当前浏览器的旧选择。在设置页修改后自动保存到助手，刷新、换书和其他浏览器都会沿用；同源已打开的书页立即调整顺序。

LaTeX 停止输入后自动转换。手动改过 Typst 时不会再自动覆盖；点击「LaTeX → Typst」才会将它替换为当前 LaTeX 的转换结果。转换失败保留源码并显示原因；修改后的源码和转换结果不写回 OCR 图片缓存。自定义宏、包命令和完整 LaTeX 文档不保证支持，请核对两侧预览。

转换使用 [tex2typst 0.6.2](https://github.com/qwinsi/tex2typst)，Apache-2.0，固定 npm SHA-512 完整性值和文件 SHA-256，随源码包附带许可证及来源清单。原始库未修改；适配层用标准 `operatorname` 补全双曲函数名，并保留分段函数的条件列间距；启用严格模式，未知命令报错而不默默按普通文字处理。适配层还去掉数组、矩阵和对齐环境末尾多余的行结束符，避免嵌套 `array` 的合法 LaTeX 被转换为无法编译的 Typst；不删除实际行之间的分隔符或单元格内容。转换在浏览器 Worker 中完成，超过 5 秒终止；不调用 AI 或 NAS 编译器。库约 74 KB，首次转换时才从本机书库地址加载，后续缓存，不请求公共 CDN。`python tools/vendor_formula_converter.py` 可校验并重新获取固定版本。

LaTeX 预览继续使用书页 MathJax。Typst 预览复用习题工作台的本机隔离渲染服务与 NAS 结果缓存，以 SVG 图片显示；NAS 不执行编译。电脑渲染服务离线时，之前缓存的相同预览仍可使用，新的转换结果仍可编辑、复制，连接恢复后可点「重新预览」。

书页已有 MathJax 源码的公式，继续使用选中/复制功能即可，不必先截图识别。

## 选型依据（2026-09-19 核查）

采用 [PaddleOCR-VL-1.6 官方权重](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6)，代码和模型均为 Apache 2.0。固定模型提交 `c5630abae1d940eafe0697512a0325494b02ab42`，模型及分词器约 1.93 GB。使用 Transformers 原生模型加载，`trust_remote_code=False`，运行期离线，不下载或执行模型仓库的 Python 文件。默认采用 SDPA、1 个 PyTorch CPU 线程和启动预编译；在已验证的 ROCm / RX 7900 XTX 上，`OCR_FAST_DECODE=auto` 进一步启用本项目的 GPU 内核与贪心解码图。其他设备自动保留 Transformers 路径。`OCR_FAST_DECODE=0` 恢复上一版编译解码；同时设置 `OCR_COMPILE_DECODE=0` 恢复未编译 SDPA。模型、BF16 精度、图像分辨率、40 像素留边及输出上限不变；不同浮点执行次序可能改变 LaTeX 排版写法，不承诺任意图片逐字相同。

[OmniDocBench 官方榜单](https://github.com/opendatalab/OmniDocBench) 的 `v1.6_full` 整页解析表中，公式 CDM 为：

| 模型 | 公式 CDM ↑ |
| --- | ---: |
| PaddleOCR-VL-1.6 | 97.5304 |
| OvisOCR2 | 97.4854 |
| MinerU2.5-Pro | 97.45 |
| GLM-OCR | 97.18 |

这些数据支持把 PaddleOCR-VL-1.6 作为当前首选候选；CDM 不是整条公式完全正确率，整页流水线成绩也不等于本服务的裁剪截图成绩。官网当前公式单模块表仍是 v1.0，不能与上表混比。TeleOCR 的整页总分更高，但其公式 CDM 为 96.5895，因此没有按总分选择它。

[官方模型卡](https://huggingface.co/PaddlePaddle/PaddleOCR-VL-1.6#paddleocr-vl-16-09b-usage-with-transformers) 提供公式元素识别接口，本服务采用 `Formula Recognition:`，BF16，确定性解码，最多 2048 个输出 token、生成时间约 90 秒。限额结束但未遇到终止 token 时，明确标记可能截断，不写入成功缓存。矩阵、上下标、负号、分母仍需读者核对；没有自动求解或推测缺字步骤。

## 部署到计算机

NAS 仅做转发和结果存储。下面的 Docker 配置面向已经支持 WSL GPU 的 AMD RDNA3（gfx1100）电脑；其他显卡须使用对应的 PyTorch 基础镜像和设备映射，不能直接照搬这份硬件配置。

1. 下载并逐文件校验官方模型（Python 环境需要 `httpx`）：

   ```sh
   python ocr-container/download_model.py --output /absolute/path/to/PaddleOCR-VL-1.6
   ```

   可通过 `HTTPS_PROXY` 指定下载代理。只在安装时联网；权重、分词器和许可放在同一目录。

2. 构建 GPU 基础层与服务。已有同版本 ROCm 基础层时可以通过 `OCR_BASE_IMAGE` 复用，OCR 的 Transformers 依赖仍安装在独立镜像中。

   ```sh
   docker build -f ocr-container/Dockerfile.gpu -t reading-ocr-gpu:local ocr-container
   ```

3. 复制 `ocr-container/ocr.env.example` 到私有配置文件，填写 `OCR_MODEL_DIR`。NAS 调用时把 `OCR_BIND` 设置为电脑的局域网地址。

   ```sh
   docker compose --env-file /path/to/ocr.env -f compose.ocr.yaml up -d --build
   ```

4. 在 NAS 助手的 `.env` 中填写 `ASSIST_OCR_URL=http://PC_HOST:19892`，然后重建或重建容器以加载更新后的源码、环境变量。这里的 localhost 指助手容器自身。

健康接口：`GET /healthz`（包括就绪状态、注意力后端、CPU 线程数及预热耗时）；推理接口：`POST /recognize`，JSON 为 `{"image":"PNG/JPEG/WebP 的原始 base64"}`。阅读器统一通过同源的 `/_assist/formula-ocr/status` 和 `/_assist/formula-ocr/recognize` 访问，后者输入 data URL，并要求既有的 `X-Book-Assistant: 1` 与同源检查。浏览器不会直接请求计算机端口。

## 普通文字 OCR 接口

普通 OCR 与公式 OCR 共用现有模型、GPU 快速解码和串行请求锁。采用官方 `OCR:` 任务提示词，识别中文、英文和混合文字；返回识别文本，保留换行、标点、金额和代码定界符，不做 LaTeX／Typst 转换。当前提供接口，不改变公式 OCR 面板。

| 调用位置 | 状态接口 | 识别接口 | 输入 |
| --- | --- | --- | --- |
| 电脑 OCR 服务（默认端口 19892） | `GET /healthz` | `POST /recognize/text` | `{"image":"原始 base64"}` |
| 阅读助手（NAS，同源） | `GET /_assist/ocr/status` | `POST /_assist/ocr/recognize` | `{"image":"data:image/png;base64,..."}` |

阅读助手 POST 需要 `Content-Type: application/json` 和 `X-Book-Assistant: 1`，由后端转发到配置的 `ASSIST_OCR_URL`。电脑端仅供后端或脚本调用，带浏览器 Origin 的请求仍会被拒绝。输入支持 PNG、JPEG、WebP，单图不超过 8 MB、2400 万像素；不接受远程图片 URL。NAS 保持原始图片字节，电脑在内存中完成解码和推理。

返回示例：

```json
{
  "text": "阅读助手\nHello OCR!",
  "complete": true,
  "seconds": 0.4,
  "request_seconds": 0.45,
  "model": "PaddlePaddle/PaddleOCR-VL-1.6",
  "profile": "PaddlePaddle/PaddleOCR-VL-1.6@c5630abae1d940eafe0697512a0325494b02ab42:text-v1-pad40",
  "cached": false
}
```

`complete` 表示生成遇到结束 token，不能当作识别准确率。最多输出 2048 token、24,000 字符，生成约 90 秒限额；达到上限时 `complete=false`，已识别文字仍返回。纯文字模式返回识别正文；文字区域坐标通过下方 Spotting 模式提供。普通文字与公式请求共享并发限制：忙碌返回 429，无文字返回 422，图片无效返回 400，模型尚未就绪或服务离线返回 503。两端响应均为 `Cache-Control: no-store`，不保存上传图片或识别结果。`GET /healthz` 新增 `tasks` 与 `text_profile`，启动时三个任务提示词均完成预热后才就绪。

## 原生文字定位（Spotting）

现有 PaddleOCR-VL-1.6 权重通过官方 `Spotting:` 提示词，一次生成文字与四边形位置标记。该任务共用公式／文字 OCR 的模型、ROCm 快速解码、GPU 图、词表投影、视觉编码优化和 GPU 请求锁。启动预热覆盖三个任务；输出容量及输入范围沿用快速解码器的预算，超出预算时由普通推理路径处理，并在电脑响应的 `metrics.decode_engine` 中注明实际引擎。

| 调用位置 | 状态接口 | 定位接口 |
| --- | --- | --- |
| 电脑 OCR 服务 | `GET /healthz`（含 `spotting_profile`、`tasks`） | `POST /recognize/spotting` |
| NAS 阅读助手 | `GET /_assist/ocr/spotting/status` | `POST /_assist/ocr/spotting` |

定位接口使用原有图片输入格式。也可在普通文字接口 `POST /recognize/text` 或 `POST /_assist/ocr/recognize` 的 JSON 中加入 `"coordinates": true`，由同一个 Spotting 请求返回文字和坐标。省略此参数时继续使用 `OCR:` 文字识别。NAS POST 使用 `Content-Type: application/json` 与 `X-Book-Assistant: 1`。

```json
{
  "image": "data:image/png;base64,...",
  "coordinates": true
}
```

返回示例：

```json
{
  "text": "Hello OCR",
  "rec_texts": ["Hello OCR"],
  "rec_polys": [[[50, 40], [250, 40], [250, 80], [50, 80]]],
  "width": 500,
  "height": 200,
  "coordinate_space": "exif_oriented_pixels",
  "complete": true,
  "unparsed_regions": 0,
  "warnings": [],
  "seconds": 0.2
}
```

`rec_texts[i]` 与 `rec_polys[i]` 成对对应同一个文字区域，保留模型顺序。`rec_polys` 给出四个角的像素坐标，适合斜排文字；区域粒度由模型决定。`width`、`height` 对应经过 EXIF 朝向修正、进行推理缩放之前的原图。坐标原点位于左上角，x 向右、y 向下；带 EXIF 朝向的照片应按相同朝向显示后叠加坐标。最长边缩小至 2400 像素、Spotting 小图放大等预处理均映射回这个原图坐标系。

Spotting 按官方预处理保留图片边界，使用独立的 1,605,632 像素视觉预算；公式／普通文字的 40 像素白边流程继续保持原有行为。解码保留 `<|LOC_…|>` 等特殊标记，解析官方带 TEXT／LOC 标签格式及其纯文字＋LOC 兼容格式。有效区域完整返回；定位输出截断或部分区域格式异常时，`complete=false`、`unparsed_regions` 与 `warnings` 明确说明状态。全部区域解析失败返回 422。NAS 校验文字、四边形、尺寸、有限数值和原图范围，异常响应返回 502。

坐标与内容在两端内存中处理，每次请求都实际执行推理。文字定位增加了坐标 token 的生成量，实际耗时随图片及区域数量变化。

## 内存处理、自启与隐私

预处理会铺白透明背景、修正 EXIF 朝向、限制最长边为 2400 像素，并在推理前加 40 像素白边。实测中，紧裁剪的 2×2 矩阵曾被错认成二项式和分数，增加白边后该样例恢复了正确矩阵结构。这个修正不代表其他矩阵或手写公式必然正确，也没有进行完整公开基准的复测。

模型常驻 GPU。容器启动时先用内置小公式进行最多 16 token 的普通推理预热；启用快速内核时，还会打包固定权重、编译完整解码步骤、捕获 GPU 图，并跑完整快速路径。全部完成后才报告就绪，耗时可在 `/healthz` 的 `warmup_seconds` 和容器日志查看。预热不写入用户识别缓存。首次打开书页不会下载模型，也不会自动发起 OCR。服务串行使用 GPU，忙时明确提示。模型与配音、ASR 共享显卡，繁忙程度、截图大小和输出长度仍会影响延迟。

OCR 请求不读取或写入图片、图片指纹数据库或识别结果文件。NAS 只检查上传格式与字节上限，将原始图片转交电脑；完整图片解码、EXIF 朝向、透明背景和尺寸处理在电脑内存中做一次，避免 NAS 重复解码和 PNG 压缩。相同截图再次点击识别也会重新推理。两端识别接口返回 `Cache-Control: no-store`。旧版本留下的 OCR 结果数据库/卷不再访问，容器不再挂载结果缓存卷。

识别响应的 `seconds` 是本次模型推理耗时，`request_seconds` 是本次请求耗时；电脑的 `metrics` 给出预处理、生成、后处理耗时与 token 数，NAS 的 `proxy_metrics` 给出上传检查及转发耗时。耗时保留在接口中，界面不再显示耗时、操作说明和重复的成功提示；公式预览随后异步完成，失败原因仍显示。模型权重常驻、GPU 内核编译缓存和单次生成用到的内存 KV 状态继续保留；它们不保存用户上传截图或识别历史。Typst 预览复用的渲染服务与预览缓存属于单独的显示流程，不向其传递原截图。

容器为 `restart: unless-stopped`。若使用阅读助手托盘负责启动 Docker，还需把 `reading-ocr-ocr-1` 加入托盘私有配置的 `DockerStartup.ContainerNames`，并可添加 `ControlMode: docker-compose` 的 OCR 服务行，指向本 compose/env 文件与 `/healthz`。托盘启动脚本会显式恢复容器，不增加控制台窗口。不要向发布包加入私有配置、模型、缓存或识别结果。


输入截图只发给配置的电脑，未接入第三方 OCR API。点击「带入 AI 提问」之后，后续 AI 提问遵循当前 AI 服务配置。

## 性能策略与边界

快速路径使用以下优化：

- 自定义 Triton split-K 注意力内核，只处理单 token 解码时实际有效的 KV 范围；在 ROCm 上编译为 AMD GPU 程序。
- 合并 Q/K/V、gate/up 权重投影；打包仅发生在启动时，保留原权重与 BF16 精度。
- 自定义词表投影＋argmax 内核，保持 BF16 logits 舍入与相同值选最小索引的规则。
- 将计算下一 token、选择 token、更新位置和写输出一起捕获为 GPU 图；固定内存异步传回结果，停止检查延后一拍，丢弃 EOS 后的前瞻结果。
- 单图视觉注意力跳过逐层读取分块长度；把独立 14×14 图块的卷积写成等价线性投影。不改变图块、位置编码、分辨率或白边。
- 无透明度图片跳过 RGBA 铺白。透明 PNG、调色板透明色和 EXIF 仍按原语义处理。

临时 KV 区使用 8192 容量的共享存储，启动录制 4096／8192 两张解码图。按 `输入 token + 输出上限 - 1` 选择容量，常用输入使用 4096 图的原有 32 分块归约，边界输入使用 8192 图。输出预算保持 2048 token；例如 2061 token 的定位输入可直接使用快速解码。每次请求先重置全部 KV 与长度，固定存储仅承担本次请求的临时计算。超出快速容量的输入使用普通生成。关闭快速路径时使用 Transformers 静态 KV＋自动解码编译。启动预热允许最多 300 秒的普通生成，普通请求保留约 90 秒限额；Docker 健康检查提供 600 秒启动宽限。

`OCR_EXACT_PREPROCESS=1` 在启动时用官方处理器生成 3×256 项 BF16 查找表。每张图片沿用官方缩放、patch 排列和像素预算，传输 uint8 patch 后由 Triton 查表生成 BF16。该图像传输量为原 float32 路径的四分之一。`OCR_EXACT_PREPROCESS=0` 可单独恢复官方预处理。

`OCR_FAST_PREFILL=1` 对单图、完整 attention mask、空 KV 的 SDPA 预填充启用 CPU 几何规划，提前准备位置编码、插值索引与权重；视觉编码后直接调用原 projector 与语言模型层。其他形状使用官方预填充。`OCR_FAST_PREFILL=0` 可单独恢复原路径。健康接口提供 `decode_graph_capacities`、`pixel_preprocessing`、`prefill`，单次响应指标记录实际预处理与预填充路径。参数默认在已验证的快速解码设备上启用。


编译器产物和 GPU 内核存入已有 `/state` 卷中的 `torchinductor`、`triton` 目录，可用于下次启动；其中不保存上传图片或 OCR 结果。首次部署或更换 PyTorch、模型代码、显卡后，启动准备可能明显变长。健康接口返回 `compiled_decode`、`fast_decode` 与 `decode_engine`；请求细分指标记录实际采用的引擎。`OCR_FAST_DECODE=1` 强制要求已验证设备，不支持时启动明确报错；一般使用 `auto`。

对同一组本地截图分别测量模型推理、NAS 转发、LaTeX→Typst 转换和 Typst 预览。每次模型对比都实际推理；不使用同图答案缓存表示识别速度。快速内核源码随项目发布，由镜像中的 Triton 本地编译，不下载第三方运行代码。CPU 线程数针对已验证的 AMD 主机默认设为 1，其他硬件可显式调整。

没有启用自动紧裁剪、降低图像分辨率或降低输出上限：实测紧裁剪会把某些矩阵误识别为二项式与分数。单独使用静态 KV、较大的 token 检查批次、视觉 QKV 合并、视觉编译和 max-autotune 均做过独立筛选，不因配置看起来更激进就默认启用。速度结论来自真实服务 A/B，并另测多张不同公式、EOS/输出上限、连续请求隔离及启动后不新增编译图。

`complete=true` 只表示生成遇到了结束 token，不能证明图片里的每条公式均被识别。几组相隔很远的公式应分别截图；目前模型在这类输入上仍可能漏读。速度优化没有把这种局限改写成“识别完全正确”。
