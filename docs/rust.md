# Rust 代码实验室

阅读助手的「实验室 → 代码」可切换 Python、Julia、Rust。Rust 编辑器默认空白，每本书、每个章节、每种语言分别保存代码与输入。页面中标记为 `language-rust`／`language-rs` 的代码块可以载入助手，载入不会自动运行，也不会直接覆盖已经修改的草稿。

## 部署与自启

Rust 在执行电脑的独立 Docker 容器里编译和运行。NAS 上的助手后端转发请求，浏览器继续访问同一个书库地址。

在执行电脑第一次安装或升级镜像：

```powershell
.\start-code-service.ps1 -BindAddress 0.0.0.0 -Rebuild
```

配置书库助手的 `.env`，再运行 `docker compose up -d assistant`：

```dotenv
RUST_RUNNER_URL=http://PC-LAN-IP:19888/rust
```

先启用 Docker Desktop 自带的登录启动，已有容器由重启策略恢复。注册 Windows 登录后的依赖预热任务：

```powershell
.\install-code-service-autostart.ps1 -BindAddress 0.0.0.0 -StartNow
```

启动任务会检查依赖、实际编译运行一段验证代码、生成测试图像并预热智能提示；依赖已保存在镜像中，不会每次下载。已有代码正在运行或暂停时跳过该语言的预热。详见 [登录自启和日志](julia.md#windows-登录后自动启动)。执行电脑关机时，书库阅读功能仍可使用，代码服务显示离线。

## 程序与依赖

Rust 工具链固定为 **1.98.1**，使用 **2024 edition**。这是单文件程序环境，输入完整的 `fn main()`；编译器错误会显示在输出区域，行号与编辑器一致。

```rust
use nalgebra::{Matrix2, Vector2};

fn main() {
    let a = Matrix2::new(3.0, 1.0, 1.0, 2.0);
    let b = Vector2::new(9.0, 8.0);
    let x = a.lu().solve(&b).expect("矩阵可逆");
    println!("解：{x:?}");
}
```

镜像预装并编译了以下依赖，可直接 `use`；无需编辑 Cargo.toml：

| 依赖 | 用途 |
| --- | --- |
| 标准库 `std` | 集合、字符串、文件与标准输入 |
| `serde`、`serde_json` | 序列化、JSON，支持 serde derive |
| `rand`、`regex`、`itertools` | 随机数、正则表达式、迭代器 |
| `ndarray`、`nalgebra` | 多维数组、矩阵与线性代数 |
| `rayon` | 多线程并行迭代、并行排序；`ndarray` 已启用 `rayon` 特性 |
| `num_bigint`、`num_rational`、`num_integer`、`num_traits` | 大整数、有理数、整数算法和数值类型工具 |
| `rand_distr`、`statrs` | 随机分布采样、概率分布、统计与特殊函数 |
| `approx` | 浮点近似比较与断言 |
| `num_complex`、`rustfft` | 复数、FFT |
| `plotters` | PNG 绘图 |

完整依赖树和校验信息由 `rust-runner/Cargo.lock` 固定。修改依赖后重新构建镜像；运行面板不联网安装 crate，不提供多文件 Cargo 项目或自定义 build.rs。空白编辑器不会自动插入 `use`。

以上库也预配置到习题工作台的本机 Rust 内核，可直接 `use`，无需先写 `:dep`。工作台首次使用新内核时仍需为其编译依赖，之后同一内核继续复用；代码实验室使用镜像内的预编译库。依赖下载只发生在镜像构建阶段，执行环境继续离线运行。`rand_distr` 使用与现有 `rand 0.8` 兼容的 0.4 分支；`statrs 0.18` 与现有 `nalgebra 0.33` 配套，避免升级破坏已有习题代码。

例如在代码实验室直接运行：

```rust
use rayon::prelude::*;

fn main() {
    let total: i64 = (1_i64..=1000).into_par_iter().map(|x| x * x).sum();
    println!("平方和 = {total}");
}
```

这些依赖属于 **Rust · 本机**。浏览器版使用不同的实验性编译器，目前只有标准库，没有 Cargo 或外部 crate 加载，也没有多线程执行能力。Rayon 的 WebAssembly 默认行为是顺序回退；本机版才提供这里验证过的并行运行。

## 智能提示与调试

- **rust-analyzer**：代码补全、悬停说明、函数参数、本页定义跳转。首次连接会加载索引，空闲后释放服务进程。
- **编译诊断**：使用 rustc 的 metadata 检查，显示语法、类型与借用等错误；不会执行 `main()`。自动分析不运行用户提供的构建脚本；过程宏补全未启用，实际编译支持预装的 serde derive。
- **断点与单步**：点击行号设置断点。「运行」会在断点停下；「调试」先停在 `main`。支持继续、单步跳过、进入、跳出、调用栈切换和变量查看。
- **变量**：显示当前作用域的类型和值，字符串显示内容，向量与结构体显示一层有数量限制的成员。调试主要针对本页未优化的代码，依赖已预编译，宏展开处的单步会按编译器映射定位。
- **输入**：在运行前填写标准输入，程序可用 `std::io::stdin().read_line(...)` 或 `read_to_string(...)` 读取；运行过程中不提供交互终端。

调试使用 LLDB 14 的 DAP 接口。当前工具链的 Rust 格式化器需要较新的地址读取方法，服务在缺少该方法时使用 LLDB 的无符号值读取接口兼容；这项处理仅存在于调试进程。

## 绘图

将 PNG 写到 `figures/1.png` 至 `figures/4.png`，运行结束或断点暂停时会显示在输出下方，点击可以打开：

```rust
use plotters::prelude::*;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let area = BitMapBackend::new("figures/1.png", (640, 360)).into_drawing_area();
    area.fill(&WHITE)?;
    let mut chart = ChartBuilder::on(&area)
        .margin(20).caption("sin(x)", ("sans-serif", 24))
        .x_label_area_size(30).y_label_area_size(40)
        .build_cartesian_2d(0.0..6.3, -1.1..1.1)?;
    chart.configure_mesh().draw()?;
    chart.draw_series(LineSeries::new(
        (0..200).map(|i| { let x = i as f64 * 6.3 / 199.0; (x, x.sin()) }),
        &BLUE,
    ))?;
    area.present()?;
    Ok(())
}
```

最多保留 4 张图，每张不超过 4 MB、400 万像素；图像随执行会话暂存，服务重启或会话过期后需重新运行。

## 资源与隔离

Rust 容器无网络、无宿主机数据或账号挂载，保留 Docker 默认 seccomp，不使用特权模式或 `SYS_PTRACE`。每次编译、运行和语言分析使用隔离的临时目录与非 root 用户。仅 Rust 的 `/runs` 临时挂载允许执行，以便运行编译得到的二进制。

会话最长 10 分钟；编译及运行进程分别限制 CPU 120 秒，容器内存上限 3 GB，临时执行空间 256 MB，输出上限 64 KB。停止会终止该会话及其子进程。源文件与二进制在结束后删除；执行结果不进入开源分发包。

参考：[Rust 发布说明](https://blog.rust-lang.org/releases/)、[rust-analyzer 配置](https://rust-analyzer.github.io/book/configuration.html)、[LLDB DAP](https://lldb.llvm.org/use/lldbdap.html)。
