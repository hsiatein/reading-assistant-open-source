# 托盘管理 Docker 启动

此模式由阅读助手托盘统一安排 Docker 和依赖预热，适合需要延迟启动、隐藏控制台、检查就绪状态和有限重试的 Windows 电脑。

登录后，现有 `Reading Assistant Tray` 计划任务延迟 10 秒显示托盘；托盘再等待 30 秒，检查 Docker Linux 引擎。引擎未运行时执行 `docker desktop start --timeout 90`，失败最多尝试 3 次，间隔 15 秒。就绪后用 `docker start` 确保配置中指定的助手容器运行，再执行依赖预热。已有引擎与运行中的容器直接复用，不执行 Docker restart、WSL shutdown、强制结束引擎或 Compose 重建。

## 安装

已经安装服务任务与 Docker Desktop 后，在项目目录执行：

```powershell
./install-service-tray.ps1 -EnableDockerStartup -StartNow
```

安装器会备份已有任务，编译带源码哈希的新版托盘程序，保留旧程序供运行中的服务使用，并停用独立的 `Reading Assistant Code Service` 登录任务，避免重复预热。MMA 和其他服务进程不需要停止。

启用时 Docker 和需要自启的助手容器应已运行。安装器只记录当时正在运行、属于 `reading-code-service`、`reading-voice`、`reading-ocr` 和 `reading-asr` 的容器名称，存入私有配置的 `DockerStartup.ContainerNames`。其他项目和当时已停止的容器不会被加入。加入清单的容器即使后来手动停止，下次托盘启动或点击启动按钮时也会恢复；永久停用时从清单移除对应名称。**通过面板「释放显存」停止的 GPU 容器例外：它们会被跳过，直到点击「恢复 GPU 服务」。** 这样既能处理 Docker 正常退出将容器标记为停止的情况，也不会覆盖主动释放显存的选择。

在 Docker Desktop → Settings → General 中关闭 **Start Docker Desktop when you sign in to your computer** 和 **Open Docker Dashboard when Docker Desktop starts**。Docker 自带自启关闭后，启动由阅读助手托盘负责；Windows 未登录时此流程不会运行。

如果不使用 Ubuntu 终端里的 Docker 命令，可在 Resources → WSL Integration 中关闭 Ubuntu / 默认发行版集成。Docker 的 WSL2 引擎继续开启；关闭发行版集成不等于关闭 WSL2。Docker 引擎运行在自己的 `docker-desktop` 发行版中，Windows 端调用容器不依赖 Ubuntu 集成。

本机使用的持久配置字段是 `AutoStart=false`、`OpenUIOnStartupDisabled=true`、`EnableIntegrationWithDefaultWslDistro=false`。手动编辑 Docker 设置文件前必须先正常退出 Docker，并保留完整备份，避免被仍在运行的进程覆盖。

## 操作与日志

托盘面板增加 **启动 Docker** 按钮和启动状态；菜单中的 **Docker 启动日志** 打开日志目录。按钮在自动启动期间禁用；通过代码项再次请求时，进程锁也会阻止重复启动。自动启动只在托盘启动时执行一次，失败后提示用户，不持续拉起用户主动关闭的 Docker。

- `runtime/tray/docker-startup.json`：当前阶段，包括 checking、starting、retrying、restoring、warming、ready、failed。
- `runtime/tray/docker-bootstrap.stdout.log` / `.stderr.log`：Docker 启动与预热输出。
- `runtime/tray/docker-bootstrap.json`：启动包装器退出结果。
- `runtime/tray/services.local.json` 的 `DockerStartup`：延迟、重试与超时配置，属于本机私有文件。

主窗口关闭后服务继续工作；退出托盘也不会停止已经运行的 Docker 和容器。Docker 自带托盘图标仍然存在。

## 验证与回退

`tests/test_docker_tray_startup.py` 使用真实 Windows 隐藏子进程验证：已运行时不重复拉起、暂时失败后恢复、达到重试上限后退出、卡死命令超时；预热只在引擎就绪后执行。`tests/test_windows_background.py` 验证窗口隐藏、参数传递、日志和退出码。

切回 Docker 自带启动时，先重新启用 Docker 的登录启动，再将私有配置中的 `DockerStartup.Enabled` 改为 `false`，启用原 `Reading Assistant Code Service` 任务并重启托盘。原生语音任务是否启用由其部署方式决定，不要随之启用已经迁入容器的语音任务。完成启动管理权移交后，才可用 `install-service-tray.ps1 -Restore` 移除托盘。

相关资料：[Docker 启动命令](https://docs.docker.com/reference/cli/docker/desktop/start/)、[WSL 集成](https://docs.docker.com/desktop/features/wsl/)。
