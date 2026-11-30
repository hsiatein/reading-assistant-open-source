# Wolfram 代码实验室与 AI 工具

Wolfram 是可选的本机数学计算服务。阅读助手后端连接装有 Wolfram 的电脑，浏览器只访问阅读助手。未配置时，其余功能照常工作；AI 不会被提供不可用的 Wolfram 工具。

## 使用

打开书籍 → 阅读助手 → **实验室 → 代码** → 语言选择 **Wolfram Language**。草稿默认空白，按书籍、章节和语言分开保存在浏览器。可以手动载入示例，也可载入正文里标为 `wolfram`、`mathematica`、`wl` 或 `wls` 的代码。

支持运行、停止、语法高亮、内置函数补全、常用函数参数提示、本页定义跳转，以及计算后的变量、文本、LaTeX 和 PNG 图形。目前没有 Wolfram 断点、单步或动态 `Manipulate`；三维图也以静态 PNG 返回。补全是本地函数表与草稿分析，不是完整的 Wolfram LSP。

```wolfram
integral = Integrate[Sin[x], {x, 0, Pi}];
Print[integral];
Print[Solve[x^2 == 2, x]];
Plot[Sin[x], {x, 0, 2 Pi}, AxesLabel -> {"x", "y"}]
```

多条语句用分号分隔。最后一个未以分号结束的表达式和 `Print` 的参数会显示；最多输出 4 张图。每次使用独立内核，之前运行的变量不会保留。默认计算时限 45 秒，AI 可指定 1–90 秒；启动及导出另有总时限。当前一次只执行一项计算。

**AI 讲解、讨论板 AI 与备课**都可调用 `wolfram_evaluate`。例如：“用 Wolfram 验证这个积分并画出函数，再解释结果。”AI 每次回答最多计算 4 次；需要时自行调用。服务离线、符号未开放或计算失败会回传真实错误。已有 AI 对话遇到工具集升级时会创建新内核对话并带入最近的文字上下文，助手数据库中的原有记录保留。

普通讲解的图附在 AI 消息上，讨论板的图作为作品附件保存。计算代码、结果和 PNG 位于助手数据目录的 `wolfram/<运行编号>/`；完成结果由后端主动保存，不依赖网页一直打开。读取已保存结果不要求计算电脑在线。代码草稿本身仍保存在浏览器。

## 本机服务

需要 Windows、Python 3.10 或更高版本，以及可正常执行脚本的本机 Wolfram 安装。源码发行包只提供连接器，不包含 Wolfram 程序或许可证。原生桥接不放入现有 Linux Docker 容器。

在阅读助手源码目录执行；路径请替换为实际安装位置：

```powershell
.\start-wolfram-service.ps1 -KernelPath 'C:\Wolfram\wolfram.exe'
```

默认仅监听 `127.0.0.1:19889`。如果助手部署在另一台机器，用电脑的具体局域网 IP 作为 `-ListenAddress`，用助手服务器的 IP 作为 `-AllowPeer`：

```powershell
.\start-wolfram-service.ps1 -KernelPath 'C:\Wolfram\wolfram.exe' `
  -ListenAddress '<计算电脑的局域网 IP>' -AllowPeer '<助手服务器的局域网 IP>'
```

`-PythonPath` 可指定 Python 可执行文件。连接器只用 Python 标准库，不需要 WebUI 或额外 Python 依赖。

登录后自动启动并立即启动一次：

```powershell
.\install-wolfram-autostart.ps1 -KernelPath 'C:\Wolfram\wolfram.exe' `
  -ListenAddress '<计算电脑的局域网 IP>' -AllowPeer '<助手服务器的局域网 IP>' -StartNow
```

任务名为 `Reading Assistant Wolfram`，在当前用户登录 30 秒后以普通用户运行。可用 `Get-ScheduledTask -TaskName 'Reading Assistant Wolfram'` 查看状态；用 `Stop-ScheduledTask` 停止、`Start-ScheduledTask` 启动。执行 `.\install-wolfram-autostart.ps1 -Remove` 停止并移除这项任务。

## 助手后端配置

在助手 `.env` 中配置：

```dotenv
WOLFRAM_RUNNER_URL=http://<计算电脑的局域网 IP>:19889
```

然后执行 `docker compose up -d --build assistant`。检查 `/_assist/wolfram/status`，`ready` 应为 `true`。若助手和服务在同一台 Windows 电脑、助手运行于 Docker，可使用 Docker 可达的电脑地址；桥接的来源地址限制须与实际容器出口地址相符。

主要接口：`GET /_assist/wolfram/status`、`POST /_assist/wolfram/sessions`、`GET /_assist/wolfram/sessions/{id}`、`POST /_assist/wolfram/sessions/{id}/command`（`action=stop`），以及 `/figures/1` 至 `/figures/4`。已保存的源码和结果通过 `GET /_assist/wolfram/results/{id}` 返回 JSON。

## 执行边界

这是单用户、私有网络服务，没有新增账号鉴权。只绑定指定的私有或回环地址，并检查来源 IP；浏览器不能跨站直接调用计算桥接。助手仍保留同源写请求校验。

代码先以 `HoldComplete` 解析，再逐个检查符号；仅开放 `wolfram-runner/symbols.py` 中明确列出的数学功能与用户变量。文件读写、网络、包加载、反射、动态字符串求值、外部程序和内部驱动上下文不开放。此限制会使部分合法 Wolfram 程序无法运行；报错会列出未开放的符号。

函数白名单不等于操作系统沙箱。内核仍以本机用户身份运行，适合自己的阅读与数学实验，不能作为公开、多租户或运行敌对代码的服务。Windows Job Object 限制该次内核及子进程总内存 2 GiB，并在停止或结束时一并清理；计算本身另有 768 MiB 增量内存限额。临时运行目录在结束后清理。

## 验证

`tests/test_wolfram.py` 检查持久化、图片附件、取消、公式处理和路由校验；前端测试检查空白草稿、语言隔离和功能入口。原生测试需显式配置可用的内核：

```powershell
$env:WOLFRAM_TEST_KERNEL = 'C:\Wolfram\wolfram.exe'
python tests/test_wolfram_runner.py
```

包含实际符号计算、函数定义、独立内核、PNG、停止、超时和未开放能力的拒绝测试。
