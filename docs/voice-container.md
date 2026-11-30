# GPT-SoVITS AMD GPU 容器

在本机 Docker Desktop 的 Linux / WSL2 引擎运行；NAS 只调用 HTTP。容器内部同时管理 GPT-SoVITS 引擎、固定音色朗读接口和音频缓存。无 WebUI，无需常驻 PowerShell 窗口。

2026-09-19 本机试验已通过并切换正式朗读入口：RX 7900 XTX GPU 推理、短句 / 长段落、容器重启后的缓存、托盘重建容器、NAS 两句预取和音频哈希均验证通过。原生语音登录任务已停用；后续改由阅读助手托盘延迟拉起 Docker，详见 [Docker 启动管理](docker-tray-startup.md)。尚未再次重启整台电脑验证登录流程。

一次预热后的同文短句串行对照：容器服务端 2.37 秒、原生 3.55 秒；281 字段落约 14.12 / 25.05 秒。段落测试中原生运行期间有容器启动活动，因此它是使用场景观察值，不是严格性能基准。首次推理包含预热，不能把上述热运行耗时当成首次启动延迟。自动语音识别回读未发现整句缺失，但不等于人工音质评价。原始结果位于 `reports/voice-container/`。

## 适用环境

当前镜像固定为 Python 3.13、AMD PyTorch 2.13.0 / ROCm 10.0.0、gfx1100（本机 RX 7900 XTX）。需要已支持 WSL 的 AMD 驱动、`/dev/dxg` 和 Docker Desktop WSL 内的 `/usr/lib/wsl/lib`。其他显卡需要对应的 AMD wheel，并修改 GPU 检查；本配置不能直接推广到全部 AMD / NVIDIA 显卡。

启动时实际执行半精度矩阵运算、卷积和 STFT；GPU 检查失败会退出，避免静默使用 CPU。驱动接入依据 [AMD librocdxg](https://github.com/ROCm/librocdxg)，PyTorch wheel 依据 [AMD 安装说明](https://rocm.docs.amd.com/projects/ai-ecosystem/en/latest/frameworks/pytorch/install.html)。

## 构建与启动

在项目目录执行：

```powershell
./voice-container/build.ps1
# 复制 voice-container/voice.env.example 为本地私有文件，填写真实路径。
./voice-container/start.ps1 -EnvFile ./runtime/voice-container/voice.env
```

`SOVITS_ROOT` 是现有 GPT-SoVITS 源码和模型目录（当前使用已经修复 AMD 推理兼容性的版本），`VOICE_PROFILE` 是已验证的音色 JSON，包含 GPT / SoVITS 权重相对路径、参考 WAV、准确参考文本和推理参数。模型和参考音频只读挂载，不打进镜像。构建只复制推理桥接源码和依赖清单，不发送整个模型目录。

默认测试入口为 `127.0.0.1:19891`。验证完成后可在私有 env 文件设置 LAN 地址与正式端口；需先停止占用同一端口的原生服务。容器的 `restart: unless-stopped` 由 Docker Desktop 管理，Desktop 登录启动后容器会恢复；手动停止的容器需重新 `up -d`。无需再给语音脚本设置登录启动任务。

## 缓存与接口

- `GET /status`：状态、音色指纹。
- `POST /render`：`{"text":"一句或一段","profile":"状态接口返回的指纹"}`，请求头 `X-Book-Assistant: 1`；返回 32 kHz 单声道 WAV。每次最多 500 字。
- 原始 GPT-SoVITS API 只监听容器内部回环地址，不对主机公开。
- `voice-state` 卷保存运行配置、GPU / 分词器缓存，`voice-cache` 卷保存推理和后处理音频；重启、重新创建容器保留，勿执行 `down -v`。
- 相同模型、参考文本、参数、运行时和输入文本可复用缓存。并发未命中通过跨进程锁串行；损坏音频重新生成。
- Linux 的运行时和 FFmpeg 与 Windows 不同，音色指纹会变化。旧 Windows / NAS 缓存保留，新的指纹重新建立自己的缓存；不能直接复用旧键冒充相同推理结果。

## 推理加速与启动预热（2026-09-23）

固定音色服务默认开启推理加速，保留音色权重、参考音频及其文本、随机种子、采样设置和语速。加速源码放在 `voice-container/`，原有 GPT-SoVITS 目录仍为只读挂载。

- 语义解码使用静态 KV 存储、GPU 图重放和编译后的 Transformer；ROCm Triton 注意力内核只读取有效历史位置。采样仍使用原版随机数实现。当前快速路径限单样本、固定采样设置、4096 个上下文位置；不满足条件的请求回到原版解码。
- 固定参考的说话人向量、VITS 条件和条件卷积结果在内存中复用，按张量对象及修改版本校验并限制容量。移除推理中重复计算的 weight norm，不修改模型权重文件。
- 中文 BERT 只计算实际使用的层；G2PW 对同一句中的多个多音字共享一次句子编码。G2PW 权重保持 FP32，派生 ONNX 在本机生成，不附带发布。
- 不再每句执行全量 Python GC 和清空 GPU 分配器。正常临时张量仍会释放，分配器保留空闲块用于后续请求；因此空闲显存占用会高于反复清空的方式。
- 模型加载后主动预热两段中文，再开放 HTTP 入口。首次升级可能需要较久编译，健康检查宽限为 600 秒。

`voice-state` 持久卷还保存 `optimized-models/`、`torchinductor/`、`triton/` 和 GPU 算法缓存。派生 G2PW 约 606 MiB，编译产物另占少量空间。重启复用这些磁盘产物，但模型装载、GPU 图捕获、内存参考特征和预热仍需重新执行，不能把 GPU 图当作跨进程保存的文件。

`GET /status` 的 `optimization` 字段列出实际启用功能；`/state/optimization.json` 保存启动时间、显存统计和回退警告。加速源码、参数及模型信息纳入语音指纹；升级会建立新音频缓存，保留原缓存。G2PW 或语义加速初始化失败会写日志并回退，正式验收应确认启动记录没有警告。

排查兼容性时可在 Compose 的 `environment` 中设置 `VOICE_FAST: "0"` 并重建语音服务；这会保留启动预热，关闭本轮推理优化。`VOICE_G2PW_THREADS` 默认 4，可按主机调整。性能测试应绕过成品音频缓存，并把首次编译、已预热推理、HTTP 后处理与缓存命中分别报告。

## 验证命令

```powershell
python voice-container/benchmark.py --endpoint http://127.0.0.1:19891 --label container
docker --context desktop-linux logs --tail 100 reading-voice-voice-1
docker --context desktop-linux compose --env-file ./runtime/voice-container/voice.env -f compose.voice.yaml restart voice
```

基准测试生成短句、长段落并各重复请求一次，检查 WAV、哈希和缓存命中。音频与测量结果写入 `reports/voice-container/`。实际推理速度受首次模型预热、GPU 占用、文本长度影响，应区分冷启动与已预热请求。

已迁移本机如需恢复原生服务，可执行 `./voice-container/restore-native.ps1`；它读取本地迁移备份，只恢复语音的托盘配置和登录任务，并保留容器镜像、数据卷。私有路径保存在 `runtime/voice-container/voice.env`，切勿随开源源码发布。日志用 `docker logs` 查看；托盘的语音“启动 / 重启”已转为 Compose 操作。
