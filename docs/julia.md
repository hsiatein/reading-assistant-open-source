# Julia 与远程代码执行

在「实验室」中选择「代码」，即可切换 Python、Julia 和 Rust；每本书、每个章节、每种语言分别保存草稿。切换语言不会自动执行代码。运行或调试期间需先停止当前会话，再切换语言。Rust 的依赖和用法见 [Rust 代码实验室](rust.md)。

## 在电脑上执行，书库服务器负责转发

如果书库运行在性能较弱的 NAS 上，把执行容器放在另一台电脑即可。电脑需要 Docker Engine 或 Docker Desktop（Linux 容器）。不需要额外安装宿主机 Python、Julia 或编辑器。

Windows 双击 `start-code-service-lan.cmd`，或运行：

```powershell
.\start-code-service.ps1 -BindAddress 0.0.0.0 -Rebuild
```

第一次构建会安装并预编译数值库、绘图库及语言服务器；后续启动不需要重复构建。Linux 可使用：

```sh
CODE_BIND=0.0.0.0 docker compose -f compose.code.yaml up -d --build
```

在书库助手的 `.env` 中填写执行电脑的实际局域网地址：

```dotenv
PYTHON_RUNNER_URL=http://PC-LAN-IP:19888/python
JULIA_RUNNER_URL=http://PC-LAN-IP:19888/julia
```

然后在书库服务器运行 `docker compose up -d assistant`。使用远程 Python 后，可停止该服务器原有的 Python worker：`docker compose stop python`。未配置远程 Python 时仍使用原有本地 worker。Julia 需先启动单独的代码服务。

请求路径是：浏览器 → 阅读助手后端 → 执行电脑网关 → 对应语言容器。浏览器不直接访问执行电脑。关闭电脑只会使代码面板离线，书籍、讨论板等仍由原书库服务器提供。

网关默认只监听 `127.0.0.1:19888`，LAN 脚本监听所有本机接口。按需允许防火墙的 TCP 19888 入站，仅用于可信内网。网关拒绝带 Origin 的浏览器请求，并要求助手内部请求标记；该标记不是身份认证，不应将网关暴露公网。

## Julia 环境

- Julia 1.10.12；矩阵下标从 1 开始。
- `LinearAlgebra`、`SparseArrays`、`Statistics`、`Random`：矩阵、稀疏运算、统计、随机数。
- `DataFrames`、`CSV`：数据表与 CSV；输入文件可在代码内用 `IOBuffer` 构造。
- `FFTW`、`Optim`、`QuadGK`、`Roots`、`SpecialFunctions`：傅里叶变换、优化、积分、求根、特殊函数。
- `Plots`：绘图；用 `display(p)` 把图像显示在输出下方，点击可单独打开。
- `LanguageServer.jl` 提供补全、悬停、函数参数、定义跳转和诊断。首次启动有加载时间，空闲后会释放服务进程。
- `DebugAdapter.jl` 提供断点、单步进入／跳过／跳出、调用栈、局部与全局变量。依赖库用编译模式执行，主要调试本页代码。

初始编辑器保持空白；「矩阵与绘图示例」仅在点击后载入。页面中标记为 `language-julia` 的代码块也能直接载入。

```julia
using LinearAlgebra, Plots
A = [3.0 1.0; 1.0 2.0]
b = [9.0, 8.0]
x = A \ b
println(x)
t = range(0, 2π; length=200)
display(plot(t, sin.(t); label="sin(t)"))
```

这是独立脚本式运行环境：每次运行重新建立变量；运行中编辑器只读。调试主要针对当前文件，不提供完整多文件项目管理。图像最多 4 张，随执行会话暂存，服务重启或会话过期后需重新运行。

## 隔离与维护

各语言执行容器均无网络、无宿主机目录挂载、无书库数据或账号。网关只挂载私有控制套接字；每次执行使用不同的 Linux UID，限制时间、内存、进程数、文件大小和输出量，结束后清理临时目录。

Julia 会话最长 10 分钟，执行 CPU 时间上限 120 秒；Julia 容器内存上限 3 GB。Python 保持原有每次执行 512 MB／CPU 60 秒限制。修改依赖后重新构建对应镜像；运行面板里不联网安装包。

```sh
docker compose -f compose.code.yaml ps
docker compose -f compose.code.yaml logs --tail 80 julia
docker compose -f compose.code.yaml stop
```

Docker Desktop 通过自带功能在登录时启动，已有容器由 `restart: unless-stopped` 自动恢复。Windows 计划任务仅等待服务就绪，再检查并预热 Python、Julia、Rust 常用依赖、绘图及智能提示，不启动 Docker、不执行 Compose。镜像内已经安装并预编译依赖，后续启动无需重新下载。每次执行仍是独立脚本，需要写 `import`／`using`；预热不会改变空白编辑器。Julia 语言服务器空闲后仍会释放，下一次编辑时重新唤起。

## Windows 登录后自动启动

先在 Docker Desktop 的 **Settings → General** 启用 **Start Docker Desktop when you sign in to your computer**，并确认 Windows 启动应用中 Docker Desktop 未被禁用。首次构建并启动容器成功后，在此目录运行一次以注册预热任务：

```powershell
.\install-code-service-autostart.ps1 -BindAddress 0.0.0.0 -StartNow
```

这会注册或更新当前用户的 Windows 计划任务 `Reading Assistant Code Service`：登录后延迟 20 秒，在隐藏窗口中以 `-WarmupOnly` 运行脚本，等待 Linux 引擎和服务就绪，再预热依赖。Docker Desktop 和容器的启动由 Docker 自己负责；这个任务不会启动、重建或拉取容器。它是登录自启，尚未登录 Windows 时不会运行。

命令中的地址须与已有服务的监听地址对应。此处仅设置预热访问地址；修改监听范围需通过手动启动脚本或 Compose 配置更新容器。

任务最多等待 Docker 5 分钟，再等待服务 2 分钟。失败后每隔 1 分钟重试，最多 3 次；日志保存在 `runtime/code-service/startup.log`，超过 2 MB 时保留一份 `.previous`。如果已有代码正在执行或暂停，跳过相应语言的预热。预热完成后任务结束，容器继续运行。

手动停止的容器不会被 `unless-stopped` 或预热任务重新拉起；`compose down` 删除的容器也不会自动重建。需要时用手动启动脚本或 `docker compose -f compose.code.yaml up -d` 恢复。

手动启动可继续使用 `start-code-service-lan.cmd`；加 `-SkipWarmup` 跳过预热。更改安装目录后重新运行注册脚本，以更新任务路径。取消登录预热：

```powershell
.\install-code-service-autostart.ps1 -Remove
```

取消预热不会停止容器，也不会关闭 Docker Desktop 的登录自启或改变容器重启策略。

技术参考：[Julia 调试器](https://github.com/julia-vscode/DebugAdapter.jl)、[语言服务器](https://github.com/julia-vscode/LanguageServer.jl)、[Plots](https://docs.juliaplots.org/stable/)。
