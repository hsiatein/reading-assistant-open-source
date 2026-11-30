"""Limits and render contract shared by the model, publisher and reader."""
from bs4 import BeautifulSoup

LIMITS={'width':[320,1280],'height':[240,900],'source_characters':60000,
        'seconds':[1,20],'output_bytes':32*1024*1024,'attachments_per_post':8,
        'render_seconds':180,'tool_wait_seconds':240,'ready_seconds':12}
INSTRUCTIONS='''可视化交付约定：width=320–1280，height=240–900，source 最多 60000 字符，生成视频 1–20 秒、文件最多 32 MiB，每张纸条最多 8 个附件。不要把超大 CSS/canvas 当作扩大输出视口的方法。
源码必须自包含，不支持外部资源、CDN、fetch、eval、Worker、localStorage、父页面或本地文件。运行环境是 sandbox="allow-scripts" 的不透明来源 iframe。仅预置 Three.js、OrbitControls 和 JSXGraph。
不允许自定义 importmap、base 或 meta[http-equiv]；使用预置模块导入。新作品会直接拒绝这些元素并说明原因，不会静默删除。
HTML/JS 完成首帧绘制及所有异步初始化后，必须调用 window.BookVisual.ready()；发生错误可以 BookVisual.fail(error)。12 秒内未就绪则失败。动态场景定义 renderFrame(t) 后先绘制 renderFrame(0)，再发 ready。Markdown 中的 HTML/代码块只是文字，不会生成作品。
只有 success=true、saved=true、实际 artifact/post ID 和 validation.static_preview=passed 才能说预览已验证。interaction=not_tested 表示尚未自动测试所有按钮、拖拽或长期运行，不能说全部交互已经测试。空白图、console.error、异步错误、资源拦截会使校验失败。
失败结果包含 attempt_id，原始参数和源码保留。用 read_visual_attempt 读取源码和错误；修复后再次调用，并用 retry_of 指向失败记录。不得在失败后声称作品已完成；无法修复要明确说明仍缺少什么。
'''

def source_warnings(source):
    soup=BeautifulSoup(source,'html.parser');items=[]
    for selector,message in [('base','不支持 base，资源必须自包含。'),('meta[http-equiv]','不支持自定义 meta[http-equiv]，安全策略由助手提供。'),('script[type="importmap"]','不支持自定义 importmap；three 与 three/addons/ 已预置。')]:
        if soup.select(selector):items.append(message)
    return items

def validation_ok(value):
    return (isinstance(value,dict) and value.get('version')==1
            and value.get('environment')=='sandbox-opaque'
            and value.get('readiness')=='explicit'
            and value.get('static_preview')=='passed')

def visual_intent(text):
    import re
    # Explicit UI actions supply the flag; this catches ordinary creation requests too.
    return bool(re.search(r'(?:生成|创建|绘制|画一个|画一张|画出|做一个|制作|用.{0,20}(?:写|画)).{0,80}(?:可视化|交互|动画|画板|three\.?js|图像|示意图)|(?:可视化|交互图|动画|three\.?js).{0,40}(?:生成|绘制|实现|画出来)',text,re.I)) and not bool(re.search(r'(?:不要|无需|不用)(?:生成|创建|绘制|画)',text))
