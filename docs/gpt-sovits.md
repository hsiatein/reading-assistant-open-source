# 接入 GPT-SoVITS 与系统配音回退

## 不安装也能朗读

`ASSIST_SPEECH_URL` 留空，正文朗读与讲课直接使用浏览器的 SpeechSynthesis。系统没有中文语音包时，需要在操作系统安装中文音色，或在朗读页签主动允许联网音色。项目不会自动开启联网音色。

配置 GPT-SoVITS 后，已缓存的句子优先播放；引擎未连接且当前句没有缓存、推理失败或音频加载失败时，切换系统配音，从当前完整句重新开始。界面会说明发生了切换。后续可在配音选择框切回 GPT-SoVITS。浏览器禁止自动播放的错误会要求再次点击播放，而不会循环切换引擎。

讲课的 GPT-SoVITS 暂停可从同一音频时间续播。系统配音的跨浏览器暂停行为不一致，因此继续时从当前句开头播放；正文朗读也以完整句子作为暂停后的重读边界。

## 服务结构

```text
浏览器 → 阅读助手后端 → voice 缓存桥接服务 :19887 → GPT-SoVITS api_v2.py :19886
                  ↘ 系统音色由浏览器本地提供
```

`ASSIST_SPEECH_URL` 指向桥接服务。原始 GPT-SoVITS `/tts` 响应不能直接替代桥接协议。桥接层固定模型与参考配置，校验 WAV，并返回声音配置哈希；助手后端据此管理句级缓存与预取队列。原始引擎只监听 `127.0.0.1`。

## 准备自己的引擎与声音

1. 按 [GPT-SoVITS 官方仓库](https://github.com/RVC-Boss/GPT-SoVITS)安装适合硬件的环境、预训练组件和有权使用的模型。接口依据官方 [`api_v2.py`](https://github.com/RVC-Boss/GPT-SoVITS/blob/main/api_v2.py)，原引擎负责实际模型推理。
2. 复制 `voice/profile.example.json` 为 `voice/profile.json`。
3. 修改 `model_root` 为引擎目录；填写 GPT 权重、SoVITS 权重和参考 WAV 路径。路径可相对 `model_root`，也可为绝对路径。
4. `prompt_text` 必须填写参考音频实际说出的台词，`prompt_lang` 是该台词的语言。输出中文时保留 `inference.text_lang: zh`。
5. `version` 必须与模型匹配。GPU 环境通常设置 `device: cuda`、`is_half: true`；CPU 设置 `device: cpu`、`is_half: false`。AMD 需要你安装的 GPT-SoVITS/PyTorch 环境已支持该设备；本项目不捆绑 GPU 驱动或专用运行库。
6. 安装 FFmpeg 并确保命令可用，或在启动时指定 `--ffmpeg` 的可执行文件路径。

参考文件、权重和实际 profile 不包含在发布包，也不会被发布脚本收集。

## 无 WebUI 启动

在阅读助手目录运行，`--python` 指向 **GPT-SoVITS 已装好依赖的 Python**：

```sh
python voice/start.py --profile voice/profile.json --python /path/to/gpt-env/bin/python
```

PowerShell 示例：

```powershell
python voice/start.py --profile voice/profile.json --python "E:/GPT-SoVITS/.venv/Scripts/python.exe"
```

脚本依据 profile 生成引擎配置，启动 `api_v2.py`，等待就绪后启动缓存桥接；不会启动 WebUI。保持终端运行，按 Ctrl+C 结束这两个由脚本创建的进程。默认桥接和引擎都监听本机；端口被其他程序使用时拒绝接管。

AMD 专用环境若把 ROCm 库或 FFmpeg 放在额外目录，需要先按该发行版的方法设置 PATH 等环境，再运行此脚本。`--python` 可指向该环境，不强制切换到 CPU。

## 阅读助手在 NAS、语音在电脑

将桥接绑定到运行引擎的电脑的局域网地址：

```sh
python voice/start.py --profile voice/profile.json --python /path/to/gpt-python --host <电脑局域网IP>
```

尖括号是占位符，请替换后执行。助手 `.env` 中填写 `ASSIST_SPEECH_URL=http://<电脑局域网IP>:19887`，执行 `docker compose up -d assistant`。用系统防火墙允许助手主机访问桥接端口，保持在可信内网。

若助手 Docker 与桥接在同一台机器，可用 `http://host.docker.internal:19887`；桥接需要监听容器能够访问的宿主机接口。Linux Docker 不能通过宿主机回环绑定访问该服务，应绑定宿主机 LAN/网桥地址。Windows / macOS Docker Desktop 的行为依版本与网络设置而异，先从助手后端检查状态。

```text
GET http://localhost:9540/_assist/speech/status
```

返回 `configured: true` 且 `ready: true` 表示配置与连接可用。若返回不可用，优先检查 IP、监听接口、端口、引擎日志和防火墙。语音机日志在 `voice/.runtime/engine.log`，只在自己电脑检查，发布时不要包含它。

## 缓存与调整参数

助手后端一次准备当前句与后续 3 句。桥接将声音配置、模型/参考文件内容哈希、引擎源码、参数与文本计入缓存标识；更换参考文本、模型或推理参数后重启桥接，会使用新的缓存标识，避免混用声音。

桥接本地缓存位于 `voice/cache/`，助手缓存位于 Docker 数据卷的 `speech/`。默认不无限预生成整本书；跳转、暂停会释放不再需要的预取任务。系统 SpeechSynthesis 不提供可直接保存的音频字节，因此系统配音没有服务器 WAV 缓存。

更改语速选择框只改变播放速度；修改 `inference.speed_factor` 改变推理结果，需要重启桥接。示例参数是通用起点，清晰度仍取决于模型、参考录音和台词匹配。不同模型效果需要自己试听。

## Windows 登录自启

先配置 `voice/profile.json`，确认现有 GPT-SoVITS 环境可以用上面的命令推理，再运行：

```powershell
.\install-voice-autostart.ps1 -PythonPath "E:/GPT-SoVITS/.venv/Scripts/python.exe" -BindAddress '<本机局域网 IPv4>' -StartNow
```

可以用 `-ProfilePath` 选择本地配置，用 `-FFmpegPath` 指定 FFmpeg。默认只监听 localhost；通过另一台服务器使用时填写执行电脑实际的局域网地址，并配置助手的 `ASSIST_SPEECH_URL`。

当前用户登录后延迟 30 秒隐藏运行；失败后每隔 1 分钟重试，最多 3 次。不打开 WebUI，不安装依赖，不改变 profile 中的音色。此任务在后台持续提供语音，未设置执行时长上限；日志为 `voice/.runtime/startup.log` 和 `engine.log`。用户注销后需再次登录才能重新启动。

运行 `install-voice-autostart.ps1 -Remove` 可取消以后自启。发布包不包含个人 profile、模型、参考声音或计划任务记录。通用启动器沿用 `voice/start.py`，具体 GPU 可用性取决于使用者准备的环境；本项目实例的 AMD 专用启动流程另行验证。
