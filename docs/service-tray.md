# Windows 服务托盘

登录后，阅读助手使用一个托盘图标管理本机服务，默认没有控制台窗口。双击右下角的绿色书本图标打开状态面板；关闭面板回到托盘。右键菜单可打开日志、启动或重启服务。退出托盘只关闭界面，服务继续运行。

`install-service-tray.ps1 -StartNow` 会读取本目录已安装的阅读助手计划任务，备份原操作，再把其入口改为本地编译的 `ReadingAssistantTray.exe --job`。原有触发延迟、失败重试、运行身份和 Docker Desktop 的登录自启保持不变。新增的 `Reading Assistant Tray` 任务在登录 10 秒后显示图标。

启动器使用 Windows GUI 子系统与 `CreateNoWindow`，并捕获标准输出、错误流和退出码。CPU/GPU 服务仍由原有脚本和容器提供；代码项的「检查依赖」不会重启 Docker 或停止容器。

可使用 `install-service-tray.ps1 -EnableDockerStartup -StartNow` 将 Docker 的启动也交给托盘。此模式增加延迟、就绪检查和有限重试，并在 Docker 就绪后统一预热；独立预热登录任务停用。需要同时关闭 Docker 自带登录启动，详见 [托盘管理 Docker 启动](docker-tray-startup.md)。

## 一键释放与恢复显存

服务面板上方增加「释放显存」和「恢复 GPU 服务」，托盘右键菜单中也有同名入口。

- 「释放显存」停止本助手配置的 GPU 容器：默认是 GPT-SoVITS 朗读、公式 OCR 和 Qwen ASR。正在进行的推理请求会中断。不会退出 Docker，也不停止代码、硬件、Typst、Wolfram 或书库入口。
- 关闭前保存正在运行的容器身份；「恢复 GPU 服务」只启动这次关闭的容器。原先就关闭的容器保持关闭，重复点击释放也不会丢失恢复记录。
- 恢复容器后仍需加载模型和预热，面板按实际健康检查显示就绪数量。已有编译缓存、模型目录和数据卷均保留。
- 显存释放状态会跨托盘重启和登录保存；托盘的「启动 Docker／检查依赖」会跳过这组 GPU 容器。恢复前，单个被暂停的 GPU 服务的重启按钮停用。
- 部分操作失败时，保留未完成的记录以便重试；不会把同名但身份不同的容器当作原容器启动。若容器已被手动删除或替换，须核对配置与保存的记录，不能自动恢复旧容器。

控制器只接受配置为 `docker-compose` 的服务，并核实它确有 GPU 设备。现有 `voice`、`ocr`、`asr` 自动识别；添加其他 GPU 服务时可在私有服务配置中设置 `UsesGpu: true`，`UsesGpu: false` 可显式排除。不会扫描并停止其他项目的 GPU 容器。

`tools/gpu-services.ps1 -Config <私有配置路径> -Action release` / `restore` 是两个按钮共用的实现；通过共享互斥锁与 Docker 启动、单服务重启互斥。恢复快照保存在 `runtime/tray/gpu-services.json`，原子更新并保留一份 `.previous`；日志为 `gpu-control.stdout.log` / `gpu-control.stderr.log`，可从托盘的「GPU 操作日志」打开。这些本机状态文件不进入公开源码包。

## 安装与日志

先安装需要的服务和其登录计划任务，再执行：

```powershell
.\install-service-tray.ps1 -StartNow
```

支持本目录已有的 `Reading Assistant Code Service`、`Reading Assistant Wolfram` 任务，以及配置好的 `Reading Assistant GPT-SoVITS` 本机任务。没有安装的服务不会出现在面板中。工具不会猜测模型路径或替用户安装语音模型。自定义语音任务需要自行提供与其启动方式配套的停止脚本；本地 GPU 语音部署使用 `voice/stop-reading.ps1` 停止已记录并核实身份的进程。

无需 Node、额外 Python GUI 库或联网下载。安装器用 Windows 自带 .NET Framework C# 编译器构建托盘程序；程序文件名带源码哈希，升级时无需结束旧版本承载的原生服务。新脚本、模型和服务仍应使用原有服务安装流程。

- `runtime/tray/services.local.json`：本机任务原操作、地址和日志目录，属于私人配置，不进入源码包。
- `runtime/tray/backup-*/*.xml`：改造前的计划任务快照。
- `runtime/tray/*.stdout.log` / `*.stderr.log`：任务输出与错误日志。
- `runtime/tray/status.json`：最近一次 HTTP 状态检查。
- `voice/.runtime`：本机 GPU 语音部署的日志和进程记录。

后台每 15 秒检查服务状态。`HTTP 在线（访问受限）` 表示服务回答了 403，不等于内核实际计算已经通过。朗读与 MMA 的「启动 / 重启」会中断该服务正在进行的任务；读取和打开日志不会中断服务。

需要恢复原入口时执行 `.\install-service-tray.ps1 -Restore`。如果 Docker 由托盘启动，须先按上述文档将 Docker 启动管理权移回自带自启。恢复操作移除托盘自启，保留日志、数据、模型、镜像和容器；原任务入口在下一次启动服务时生效。

## 开发验证

`tests/test_windows_background.py` 验证真正的 Windows 子进程没有控制台窗口，包含参数传递、日志捕获和错误退出码测试。托盘程序需要另行检查面板布局、状态刷新、关闭后进程继续运行及单实例行为。重新登录的最终行为须在实际登录后确认，手动触发任务不等同于重新登录验证。

`tests/test_gpu_services.py` 用有状态的模拟 Docker 运行真实 PowerShell 控制器，覆盖部分失败、重复操作、原先已关闭的容器、身份变化、损坏快照和无控制台窗口。`tests/test_docker_tray_startup.py` 验证自启动不会重新拉起处于显存释放状态的 GPU 容器。
