# 接入书籍与文档

阅读助手接入的是已经提供 HTTP(S) 服务的 HTML 书籍。PDF、EPUB、Markdown 源文件需要先转换或构建为网页，例如用 mdBook。示例书是项目原创 HTML，不依赖外部书库。

## 注册自己的 mdBook / HTML

首先让书籍网站运行起来。助手容器必须能访问它。例如，同一 Docker Compose 网络里的服务用服务名；宿主机上的网站用 `host.docker.internal`；另一台机器用那台机器的内网地址。容器中的 `localhost` 指容器自己。

可以复制 `config/books.example.json` 为 `config/books.local.json`，直接修改；也可以在装有 Python 3 的宿主机运行：

```sh
python tools/register_book.py --id my-book --title "我的书" --upstream http://host.docker.internal:8001
```

工具只修改本地清单，不会下载内容。相同记录重复注册不会重复添加；同一 ID 指向不同网站会拒绝覆盖，并要求手动修改。已有清单修改前保留本地备份。

`.env` 设置：

```dotenv
BOOK_REGISTRY_FILE=books.local.json
```

然后执行：

```sh
docker compose up -d assistant
docker compose restart assistant
```

访问 `http://localhost:9540/b/my-book/`。后续只修改清单内容时，重启 assistant 即可。清单目录整体挂载，原子保存文件不会留下旧文件挂载。

## 页面要求与稳定 ID

- 默认适配 mdBook 和带 `<main>` 正文的普通 HTML。标题建议有稳定的 `id`，例如 `<h2 id="gradient">梯度</h2>`。
- 新书无需修改源书的 JavaScript。只有通过 `/b/书籍ID/...` 进入的页面才会合成助手；直接打开源站不会注入。
- 书籍 ID、章节路径和标题锚点用于关联讨论与讲稿。已使用的书不要随意改 ID 或把同一个 ID 重新指向无关网站。
- 注册源必须可信。普通本地书的原始脚本仍会运行在助手页面同一来源下。

## 外部 MkDocs 网站

对 Material for MkDocs 风格的外部文档可使用：

```sh
python tools/register_book.py --id tutorial --title "学习文档" --upstream https://docs.example.org --adapter mkdocs-external
```

示例域名是占位符，须替换为实际网站。该适配器提取 `article.md-content__inner`，去掉原站脚本、表单等，重写同站链接，使用助手自己的搜索与主题开关。普通任意 SPA、需要登录的网站、依赖原站脚本的交互页面不保证可用；应增加对应适配器。

原网站内容仍由原网站提供，讨论、讲稿与附件存储在你自己的助手数据卷。注册只接入网页，不构成下载完整网站或获取内容再分发许可。

## 数学排版

优先沿用书中已有 MathJax。没有排版引擎时，可自行提供本地资源，再在 `.env` 设置 `ASSIST_MATHJAX_URL=/b/my-book/mathjax/tex-chtml.js`。确保这个路径真的存在。外部 MkDocs 的内容安全策略不允许随意加载外站脚本。

## 可选 Manim / 视频课件

项目保留动画播放器，不附带原部署的书籍动画或声音。将自己的资源放入 `app/static/lessons/my-lesson/`，在里面创建 `lesson.json`：

```json
{
  "title": "演示课件",
  "description": "说明这段动画要解决什么问题。",
  "video": "lesson.mp4",
  "poster": "poster.jpg",
  "narration": "browser",
  "cues": [
    {"start": 0, "end": 10, "title": "第一步", "text": "这里填写实际讲解内容。"}
  ]
}
```

省略 `poster` 即可不使用封面。`narration: browser` 使用系统配音；已把声音混入视频则设为 `embedded`，并让 cue 时间对应最终视频。每段 `start < end`，按视频时间顺序排列。

在对应书籍记录增加 `"lessons": {"chapters/ch01.html": "my-lesson"}`。重启后，该章正文开头出现课件。资源目录只读挂入容器；自有课件被 `.gitignore` 和发布工具默认排除。
