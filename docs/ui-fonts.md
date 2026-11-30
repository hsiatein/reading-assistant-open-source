# 助手字体与浅色成就界面

成就陈列室、欢迎卡片、成就提醒和彩虹屁采用象牙白、浅金与柔和绿色的浅色表面。勋章保留按等级渐变的稀有度颜色和最高级炫彩，内盘改为浅色、文字和图标改为深色。音效、计数和触发规则不变。

字体仅应用于阅读助手、书库和成就界面；书籍正文、数学排版与代码编辑器继续使用原字体。

- 英文标题和等级数字：安装可选字体后使用 **Beaufort for LoL**。
- 英文界面文字：安装可选字体后使用 **Spiegel**。
- 中文：使用 **Noto Serif SC**，中文宋体与英文展示字体配搭。中文字体来自 `@fontsource-variable/noto-serif-sc` 5.3.0，遵循 OFL-1.1，许可证与来源校验保存在 `app/vendor/fonts`。

中文字体在助手服务器本地托管，以 Unicode 字区分片按需加载；不是每次打开页面下载全部字体，也不请求外部字体 CDN。字体文件可缓存一天，样式表会重新验证。缺少可选字体时自动使用随源码提供的 Noto 字体和系统宋体，不请求不存在的字体文件。

## 可选 LOL 字体

Riot 在[官方下载页](https://www.leagueoflegends.com/en-us/league-of-legends-downloads/)提供字体资源，选择 **Fonts_Package.zip**。这些字体不属于本项目的开源字体，源码包不包含它们。部署者可按其适用使用条款自行取得，作为自己的运行数据安装。

在项目根目录执行：

```sh
python tools/vendor_ui_fonts.py --riot-archive /path/to/Fonts_Package.zip
```

默认将六个未修改的 OTF 文件存入 `.state/ui-fonts`，由助手的 `/data/ui-fonts` 挂载读取。使用其他 `ASSIST_DATA` 位置时，以 `--private-font-dir` 指定该数据目录下的 `ui-fonts`。同一脚本会下载并校验固定版本的开源中文字体；离线可用 `--noto-archive` 传入已下载的对应 npm 包。

可选文件名为 `Beaufort-Regular.otf`、`Beaufort-Medium.otf`、`Beaufort-Bold.otf`、`Spiegel-Regular.otf`、`Spiegel-SemiBold.otf`、`Spiegel-Bold.otf`。安装后刷新页面即可；无需操作系统安装字体、改动容器镜像或开启新的容器。不要将自己的运行字体目录加入开源源码包。
