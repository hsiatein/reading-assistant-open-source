# 硬件实验室

阅读助手的「实验室 → 硬件」提供四类独立实验，四个工具放在同一个 `reading-hardware` 镜像和 `hardware` 容器内。复用代码服务的网关，由书库后端转发请求；运行电脑无须向浏览器开放新的端口。

## 使用

打开书页 → 阅读助手 → 实验室 → 实验类型选择「硬件」。较复杂的电路可点「独立窗口」或全屏。源码默认空白，每本书、每章、每种工具的草稿分别保存在当前浏览器，不会自动运行。实验源码可以导入，实验设置可以导出为 JSON。

* **电路画布 / CircuitJS**：拖放元件、接线、调参数、观察示波器。点击「保存本章电路」保存当前画布，再次打开章节可恢复。CircuitJS 静态资源完全随镜像提供，实时电路求解在浏览器中执行。
* **嵌入式固件 / Renode**：第一版提供 SiFive FE310 / RISC-V RV32IMAC，16 KB RAM。输入 C 裸机源码，可用逗号填写断点行号，运行或调试；暂停后可单步、执行一条指令、查看局部变量、CPU 寄存器、反汇编和 64 字节内存。UART0 输出显示在串口窗口。main 返回后停止。
* **机电模型 / OpenModelica**：顶层模型名为 `Main`，预装 Modelica 4.0 标准库。设置仿真结束时间及采样区间，求解后勾选变量、移动时间游标，下载 CSV。不同单位的曲线共享纵轴，建议分别选择同量纲变量。
* **FPGA / HDL / Verilator**：顶层模块名为 `Main`。仿真支持 SystemVerilog 时序控制；用 `$dumpfile("wave.vcd")` 与 `$dumpvars(0, Main)` 输出波形，测试平台用 `$finish` 结束。波形支持信号选择和时间游标，可下载原始 VCD。Verilator 的 X/Z 行为不能代替严格四态仿真。

「载入示例」提供 UART、GPIO、RC 充电、电源内阻和电机负载、标准库弹簧质量系统，以及计数器和寄存器交换等实验。已有源码需要确认后才会替换。

## 部署到执行电脑

```powershell
docker compose -f compose.code.yaml build hardware
# 以下地址填写执行电脑实际局域网地址；不填时默认只监听 localhost。
$env:CODE_BIND = '<执行电脑局域网地址>'
docker compose -f compose.code.yaml up -d hardware gateway
```

书库服务器设置 `HARDWARE_RUNNER_URL=http://<执行电脑局域网地址>:19888/hardware`，重建助手服务即可。Docker Desktop 登录启动后自动恢复已有硬件容器；`start-code-service.ps1 -WarmupOnly` 登录任务仅检查服务状态，不启动或重建容器。初次构建需要下载工具、编译 CircuitJS、安装 Modelica 标准库；完成后实验无需联网安装依赖。

部署关系：浏览器 → 书库助手后端 → 现有代码网关 → hardware 容器。只有 CircuitJS 的画布计算在浏览器进行，其资源也经过助手后端。无需修改或重新构建书籍。

容器无外部网络、根文件系统只读、最大 6 GB 内存、4 CPU。实验使用不同的非 root UID 和独立临时目录；同时运行一个实验，结果最多保留 10 分钟。停止、超时或结束后清理进程和临时文件。CSV/VCD 显示数据有采样/数量上限，下载保留允许大小内的原始数据。

## 当前边界

四个页面目前是独立实验，未实现电路、固件与机电模型间的实时联仿。Renode 引擎含更多板卡模型，但网页编译、启动和调试流程当前只针对 FE310 验证；不能直接把任意 STM32/ESP32 代码当作 FE310 代码运行。C 编译采用 freestanding 环境，没有操作系统和完整 libc。当前硬件源码编辑器提供行号和 Tab 缩进，尚未接入语言服务器智能提示。

机电模型是方程/组件模型编辑，尚无网页拖拽 Modelica 方框图。波形界面支持选信号、游标读值，暂未实现波形窗口缩放和断言定位。电路及源码草稿保存在浏览器，尚未自动同步进讨论板或 AI 工具上下文。

## 开源来源

* CircuitJS1：GPL-2.0-or-later；镜像保留 COPYING 和固定提交的源码链接。源码 https://github.com/pfalstad/circuitjs1 。
* Renode：MIT；源码与发行包 https://github.com/renode/renode 。
* OpenModelica：AGPLv3 / OSMC-PL 提供的许可选项；源码 https://github.com/OpenModelica/OpenModelica 。Modelica 标准库保留其发行版许可证。
* Verilator：LGPL-3.0 / Artistic-2.0 许可选项；源码 https://github.com/verilator/verilator 。

源码包包含构建文件和助手接入代码，不包含镜像、个人实验、书籍、登录凭据或第三方预编译发行包。分发构建后的镜像时，应一并提供对应工具的许可证和所需源码。
