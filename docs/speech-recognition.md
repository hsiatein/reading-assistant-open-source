# 本机语音识别：Qwen3-ASR / ROCm

本机 GPU 服务已接入阅读助手：手动开启麦克风后，说“祥子，这一段是什么意思？”，由 Qwen ASR 转写、现有 AI 讲解接口回答，再通过祥子配音朗读。NAS 只转发请求、提供上下文和保存对话，模型推理在电脑完成。

## 在书页中使用

1. 从本机 `http://localhost:19540/` 打开书库和书页，进入「阅读助手 → AI 讲解」。
2. 点击「开启语音对话」，在浏览器提示中允许麦克风。刷新或打开新章节后需要重新点击；不会偷偷自动开始录音。
3. 连着说“祥子，问题”“祥祥，问题”或“小祥，问题”。也可以先单喊名字，再在 10 秒内说问题。单字“祥”需要单独喊或与问题用停顿分开，以减少普通词语误触。
4. 停顿约 0.9 秒后提交转写；一次问题控制在 25 秒内。识别出呼唤词后才发送问题给 AI，结合本页、当前小节、选中文字和本页对话历史；不发送编辑框中尚未提交的草稿和图片。
5. 回复在 AI 对话中保留，同时按句朗读、预取后续 3 句。使用现有 GPT-SoVITS 音色和缓存；配音服务不可用时回退到浏览器中文音色。可点击「重播回复」。

页面右下角持续显示语音状态，点击它或「关闭语音对话」即可停止。切换窗口、标签页或离开书页会关闭麦克风；AI 思考和回复期间暂停收音，播放结束后再接收下一次呼唤。朗读、讲课和语音对话互斥，陪读彩虹屁在语音对话期间让路。此版本不支持在祥子说话时用语音打断；可以点击停止。

呼唤词是在 Qwen 转写后匹配，并非始终在系统后台运行的专用唤醒模型。开启期间，本页把检测到的短语音片段发送给本机 ASR；没有呼唤词的转写不会交给 AI。收音缓冲与 ASR 解码均仅存在内存中，不写音频临时文件；被唤起的问题及回复按现有 AI 对话规则保存。不支持声纹判断，请避免同时播放其他人声。

实测中 Qwen 有时把“祥祥”写成“想想”。页面仅在其位于句首、后面紧跟明确提问或请求时兼容，例如“想想这一段是什么意思”；“我想想”“想想再说”不会唤起。使用“祥祥”时建议把名字和问题连着说；如果单喊名字没有响应，改叫“小祥”或“祥子”。

## 配置助手与 localhost 入口

在运行助手的 compose 环境中设置 `ASSIST_ASR_URL=http://PC_HOST:19893`，其中 `PC_HOST` 是执行推理的电脑局域网地址。已有 `ASSIST_SPEECH_URL` 继续用于祥子配音，不需要新配音模型。浏览器只请求同源 `/_assist/voice/status` 和 `/_assist/voice/transcribe`；ASR 不直接暴露给网页。

普通 HTTP 局域网入口不能申请麦克风权限。localhost 是浏览器认可的安全上下文，无需安装证书；其他设备访问时应使用 HTTPS。[浏览器说明](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)

1. 把 `reader-local/reader-local.env.example` 复制到 `runtime/reader-local/reader-local.env`，填写 `READER_UPSTREAM` 为 NAS 助手入口。
2. 在本机运行 `reader-local/start-reader-local.ps1`。
3. 使用 `http://localhost:19540/`。端口可用 `READER_LOCAL_PORT` 修改。

这个轻量 Nginx 容器只监听本机回环地址，将页面、音频、API 和流式回复转发到 NAS；书籍、笔记、成就和 AI 配置仍在 NAS。它不复制书库，不运行模型。`restart: unless-stopped` 随 Docker 恢复，无需保留脚本窗口。本机入口与 NAS 入口的浏览器偏好存储相互独立；服务器数据共享。

**Windows 的备选入口（本次实际采用）：** 如果 Docker 网络与 NAS 局域网重叠，导致容器无法访问 NAS，可以使用 Windows 自带 OpenSSH 隧道。先配置好能免密、验证主机密钥后连接 NAS 的 SSH 别名，再运行：

```powershell
.\reader-local\install-ssh-reader.ps1 -SshHost NAS_ALIAS -RemoteAddress NAS_HOST -StartNow
```

`NAS_HOST` 是 NAS 助手实际绑定的地址，端口默认 9540。安装器把该服务加入已有阅读助手托盘，登录后由计划任务通过无控制台启动器运行，SSH 断线后自动重试；不会弹出脚本窗口或复制书籍。只监听 `127.0.0.1:19540`。两种入口使用同一端口，请只启用一种；本次不改动其他项目的 Docker 网络。

## 模型与运行环境

- 模型：`Qwen/Qwen3-ASR-0.6B-hf`，Apache-2.0，使用 Transformers 原生格式。
- 本次权重版本：`7f1569a48a89f3e3f4dc3a5c9d28bddd903bc76c`；`model.safetensors` 的 SHA-256 为 `d3f212dd20abecd315d830bc54ae3865e56ebfc3276484e57b771288ba27fd35`，与本地 Git LFS 指针一致。
- 已实测：Windows Docker Desktop / WSL2，RX 7900 XTX，PyTorch `2.13.0+rocm10.0.0`、HIP `7.15.26333`、Transformers `5.17.0`、BF16 + SDPA。ROCm 在 PyTorch 中仍使用 `torch.cuda` 接口。
- 启动时预热，再报告就绪。GPU 不可用直接报错，不悄悄改用 CPU。
- 模型目录只读挂载，运行期间 Hugging Face 离线，`trust_remote_code=False`。依赖约束保护 AMD PyTorch，不安装 CUDA 版覆盖它。

原生调用方式见 [Transformers Qwen3 ASR 文档](https://huggingface.co/docs/transformers/v5.17.0/en/model_doc/qwen3_asr)。本目录的 ROCm 基础层针对 `gfx1100` 与 WSL `/dev/dxg`；其他 AMD 架构需要匹配的 ROCm wheel，原生 Linux 还需要调整设备映射。

## 启动和停止

1. 将完整的 `Qwen3-ASR-0.6B-hf` 权重目录准备好。
2. 复制 `asr-container/asr.env.example` 为私有的 `runtime/asr-container/asr.env`，填写 `ASR_MODEL_DIR`。NAS 调用时把 `ASR_BIND` 改为电脑局域网地址，默认端口 `19893`。
3. 准备基础镜像。可以通过 `ASR_BASE_IMAGE` 复用本机已经验证的 ROCm 镜像（需要同版本 torch/torchvision 和 FFmpeg）；本次部署复用了 `reading-formula-ocr:1.6` 的只读镜像层，新建 ASR 镜像，没有修改 OCR 容器。全新环境可在 `book-assistant` 目录构建：

   ```powershell
   docker build -f asr-container/Dockerfile.gpu -t reading-asr-gpu:local asr-container
   ```

4. 首次构建并后台启动：

   ```powershell
   .\asr-container\start-asr.ps1 -Build
   ```

   以后只启动时省略 `-Build`。脚本用 `up -d`，结束后无需保持终端窗口。

查看状态与日志、停止服务：

```powershell
docker compose --env-file runtime/asr-container/asr.env -f compose.asr.yaml ps
docker logs --tail 50 reading-asr-asr-1
docker compose --env-file runtime/asr-container/asr.env -f compose.asr.yaml stop
```

容器设置 `restart: unless-stopped`，Docker 启动后恢复。既有托盘若需要显式恢复被停止的服务，在私有配置 `DockerStartup.ContainerNames` 添加 `reading-asr-asr-1`，并在 `Services` 加入 `Id: asr`、`ControlMode: docker-compose`、本 compose/env 路径、`ComposeService: asr` 和 `/healthz` 地址。本次本机配置已经加入。托盘的「启动／重启」只操作 ASR 服务，不影响 OCR、朗读、代码或 Wolfram。

## HTTP 接口

将下面的 `PC_HOST` 换成电脑地址。

- `GET http://PC_HOST:19893/healthz`：就绪、忙碌状态、实际 GPU / ROCm 版本与上传限制。
- `GET http://PC_HOST:19893/v1/models`：模型 ID。
- `POST http://PC_HOST:19893/v1/audio/transcriptions`：兼容 OpenAI 音频转写接口的基本 multipart 表单。它不实现 OpenAI 的所有扩展选项。

```powershell
curl.exe http://PC_HOST:19893/v1/audio/transcriptions -F "file=@sample.wav" -F "model=Qwen/Qwen3-ASR-0.6B-hf" -F "language=zh" -F "prompt=人名：祥子、小祥。"
```

`file` 必填；`model` 可省略。`language` 支持语言代码或英文全名，省略／`auto` 自动判断。`prompt` 是可选上下文或术语提示，最长 2000 字符，不保证命中唤醒词。默认返回 JSON，`response_format=text` 返回纯文字，`verbose_json` 与 JSON 返回相同字段：

```json
{"text":"这是阅读助手的语音测试。","language":"Chinese","complete":true,"model":"Qwen/Qwen3-ASR-0.6B-hf","duration":6.48,"inference_seconds":0.391,"total_seconds":0.46,"peak_gpu_mib":1612.8}
```

`complete=false` 表示生成到达 token／时间上限，不能把它当作完整转写；纯文字模式此时返回 422 与 `partial_text`。目前没有逐词时间戳、说话人分离或流式返回。

单次最多 **16 MiB / 120 秒**，支持 WAV、MP3、FLAC、OGG、WebM 和 M4A，统一解码为 16 kHz 单声道。过长音频拒绝处理，不默默截短。串行执行，忙时返回 429 与 `Retry-After: 2`；调用端可稍后重试。音频完全在内存中解码，不保存转写历史、不缓存音频或记录正文。模型与配音、OCR 共享显卡，繁忙时延迟可能变化。

浏览器跨站请求被拒绝；后续阅读助手接入应使用同源后端转发。服务本身没有另设鉴权，部署在信任的本地网络内。

## GPU 解码优化与启动缓存

2026-09-23 起，默认使用 Qwen3-ASR-0.6B 专用的 BF16 GPU 图解码器，模型权重和贪心解码策略保持不变：

- 浏览器发送的 16 kHz、单声道 PCM16 WAV 直接读取采样；其他格式通过 PyAV 在内存中解码，取消临时文件和逐次启动 FFmpeg。
- 音频编码器在每个请求内共享注意力窗口长度，避免各层重复读取 GPU 元数据；音频编码、提示词首轮计算仍使用原模型。
- 单 token 解码预打包 QKV、Gate/Up 权重，编译固定 GPU 运算图；Triton 融合 KV 写入与分块注意力、词表投影与 argmax，复用 KV 工作空间。
- 启动时用原生运算预计算旋转位置编码，并保留 BF16 中间舍入，避免编译器三角函数近似改变长序列识别。
- 1、12、60、120 秒的合成静音仅用于启动预热；预热完成后 `/healthz` 才显示 `ready: true`，不保存这些音频或输出。

`asr-state` 数据卷保留 `/state/torchinductor` 和 `/state/triton` 编译缓存。容器重启仍需加载模型、分配显存和重新捕获 GPU 图，但可复用兼容的编译产物。更换 GPU、PyTorch、Triton 或代码后可能重新编译。缓存的是程序内核，不是识别答案；每次请求都实际推理。

`/healthz` 提供 `decoder`、`decoder_attention`、`audio_decode`、`warmup_seconds`、`compile_cache` 和 `fallback_requests`。快速路径容量为输入与输出合计 4096 token，单次输出上限仍为 2048；超出容量的长提示词请求自动使用完整 Transformers 解码，不截断音频或提示词，并增加回退计数、记录日志。需要诊断时，可在私有 ASR env 文件设置 `ASR_FAST_DECODE=0`，再通过启动脚本重新创建容器。GPU 或编译初始化失败会明确启动失败，不悄悄切到 CPU。

快速内核针对本文固定模型结构及已验证的 ROCm 环境；不保证更换模型后直接可用。虽然保留 BF16 精度，GPU 算子变化仍可能改变低置信度 token 的取舍，需用目标语言和实际录音复测。语音交互还包括约 0.9 秒的停顿判定、网络、AI 回答与配音；ASR 耗时不等于整条对话的等待时间。

## 初始版本实测

2026-09-23 优化版的同机 HTTP 对比（预热后每项 4 次，取中位数）：

| 音频 | 优化前 | 优化后 |
| --- | ---: | ---: |
| 3.52 秒中文短句 | 0.318 秒 | 0.093 秒 |
| 12.3 秒 RNN 讲解 | 0.865 秒 | 0.187 秒 |
| 29.2 秒习题讲解 | 2.072 秒 | 0.425 秒 |
| 55.12 秒长讲稿 | 3.584 秒 | 0.757 秒 |

20 组扩展回归全部完整返回，18 组逐字一致；另两组是“零点零一／0.01”与断句标点差异。正式对比样本的 PyTorch 张量分配峰值约 1903 → 3065 MiB。首次编译与预热约 27.8 秒，复用数据卷缓存后约 8.4 秒，均不含模型加载。结果只代表本次本机测试；完整记录位于开发目录的 `reports/asr-speed-20260923/`，不随公开源码分发。

以下为优化前初次部署记录：

2026-09-19，已有的祥子合成语音作为输入，模型预热后，通过本机 HTTP 上传实测：

| 输入 | 音频长度 | 完整 HTTP 耗时 | 结果 |
| --- | ---: | ---: | --- |
| 中文短句 | 6.48 秒 | 0.47–0.55 秒 | 与台词一致 |
| 神经网络中文讲解 | 60.6 秒 | 3.56 秒 | 去除标点后 252 字，1 处「用／有」差异 |
| 短句自动判断语言 | 6.48 秒 | 0.52 秒 | Chinese，文字一致 |

长段落峰值 PyTorch 张量分配约 1932 MiB；这不是整个进程或整张显卡的总显存占用。这里只验证了两段合成语音，不代表真人麦克风、方言或噪声环境准确率。

本地完整结果在 `reports/asr-container/benchmark.json`，格式与并发检查在 `reports/asr-container/formats-and-concurrency.json`，不随公开源码分发。复测脚本为 `asr-container/benchmark.py`；边界测试为 `tests/test_asr_service.py`，可在构建后的容器里运行，不加载模型权重。
