"""Validate book paths and images, assemble server-side HTML, and select context."""
import base64,hashlib,html,io,json,re
from pathlib import PurePosixPath
from urllib.parse import unquote,urlsplit
from bs4 import BeautifulSoup
from PIL import Image,UnidentifiedImageError
from .lessons import lesson_fragment
from .external_books import external,adapt_source,rewrite_external_urls,add_search

def safe_path(path):
    value=path
    for _ in range(3):value=unquote(value)
    if value.startswith('/') or '\\' in value or any(ord(c)<32 for c in value) or '..' in value.split('/') or ':' in value:
        raise ValueError('无效书籍路径')
    return value or 'index.html'

def normalize_image(data_url):
    if not isinstance(data_url,str) or not re.match(r'^data:image/(png|jpeg|webp);base64,',data_url):raise ValueError('图片仅支持 PNG、JPEG 或 WebP')
    encoded=data_url.split(',',1)[1]
    if len(encoded)>12*1024*1024:raise ValueError('单张图片请控制在 8 MB 内')
    try:
        data=base64.b64decode(encoded,validate=True)
        if len(data)>8*1024*1024:raise ValueError('单张图片请控制在 8 MB 内')
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in ('PNG','JPEG','WEBP') or image.width*image.height>24_000_000:raise ValueError('图片尺寸过大或格式不支持')
            image.load();image.thumbnail((2400,2400));image=image.convert('RGB')
            out=io.BytesIO();image.save(out,'PNG');return out.getvalue()
    except (UnidentifiedImageError,OSError,Image.DecompressionBombError) as e:raise ValueError('图片无法解码，请重新截图或上传') from e

def chapter_context(source,selection,section='',book=None):
    soup=BeautifulSoup(adapt_source(source,book or {}),'html.parser');main=soup.find('main')
    if main is None:raise ValueError('此页面没有可讲解的正文')
    for tag in main.select('script,style,nav,button,aside,[aria-hidden="true"],.book-assistant'):tag.decompose()
    title=(soup.title.get_text(' ',strip=True) if soup.title else '')[:400]
    heading=main.find(id=section) if section else None
    heading_text=heading.get_text(' ',strip=True) if heading else ''
    text=main.get_text('\n',strip=True)
    normalized=re.sub(r'\s+',' ',text)
    quote=re.sub(r'\s+',' ',selection).strip()
    at=normalized.find(quote) if quote else -1
    section_at=normalized.find(re.sub(r'\s+',' ',heading_text)) if heading_text else -1
    if at>=0:context=normalized[max(0,at-3000):at+len(quote)+8000]
    elif section_at>=0:context=normalized[max(0,section_at-1000):section_at+14000]
    else:context=normalized[:14000]
    return {'title':title,'excerpt':context[:20000],'selection_found':at>=0,'sha256':hashlib.sha256(source.encode()).hexdigest()}

def compose_page(source,book,path,css,script,panel='',math_source='',speech_configured=True):
    if not external(book) and PurePosixPath(path).name in ('print.html','toc.html','404.html'):return source
    soup=BeautifulSoup(adapt_source(source,book),'html.parser')
    if not soup.body or not soup.find('main'):return str(soup) if external(book) else source
    # The assistant owns narration: do not execute a second, per-book player.
    for tag in soup.select('script[src],link[href]'):
        asset=urlsplit(tag.get('src') or tag.get('href','')).path
        if re.search(r'(?:^|/)read-aloud(?:-[0-9a-f]+)?\.(?:js|css)$',asset,re.I):tag.decompose()
    for legacy in soup.select('#mb-reader,#mb-reader-menu'):legacy.decompose()
    prefix='/b/'+book['id']
    if external(book):rewrite_external_urls(soup,book,path);add_search(soup)
    else:
        for tag in soup.find_all(True):
            for attr in ['href','src','action','poster']:
                v=tag.get(attr)
                if isinstance(v,str) and v.startswith('/') and not v.startswith('//'):tag[attr]=prefix+v
    # Non-mathematical books may have no typesetter; reuse a registered book's local library.
    if math_source and not any('tex-chtml' in s.get('src','') or 'MathJax.js' in s.get('src','') for s in soup.find_all('script')):
        config=soup.new_tag('script')
        config.string='window.MathJax={startup:{typeset:false},tex:{inlineMath:[["$","$"],["\\\\(","\\\\)"]],displayMath:[["$$","$$"],["\\\\[","\\\\]"]]}};'
        soup.head.append(config)
        engine=soup.new_tag('script',src=math_source,defer='');soup.head.append(engine)
    # Inline assembly: a book request already contains the auxiliary UI, CSS and code.
    supplement=lesson_fragment(book,path)
    if supplement:
        fragment=BeautifulSoup(supplement,'html.parser')
        heading=soup.find('main').find('h1')
        if heading:heading.insert_after(fragment)
        else:soup.find('main').insert(0,fragment)
    css_tag=soup.new_tag('style',id='book-assistant-style');css_tag.string=css;soup.head.append(css_tag)
    config=soup.new_tag('script',type='application/json',id='book-assistant-context')
    config.string=json.dumps({'book':book['id'],'bookTitle':book['title'],'chapter':path,'speechConfigured':speech_configured},ensure_ascii=False).replace('<','\\u003c')
    soup.body.append(config)
    fragment=BeautifulSoup(panel,'html.parser')
    for node in list(fragment.contents):soup.body.append(node)
    js=soup.new_tag('script',id='book-assistant-script');js.string=script;soup.body.append(js)
    return str(soup)

def library_page(books):
    cards=''.join(f'<a class="book" href="/b/{html.escape(b["id"])}/"><span>{i:02}</span><h2>{html.escape(b["title"])}</h2><p>打开阅读 · AI 讲解 · 朗读 · Python</p></a>' for i,b in enumerate(books,1))
    return '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>阅读助手 · 我的书库</title><style>
    *{box-sizing:border-box}body{margin:0;background:#f4f3ef;color:#203536;font:16px/1.65 system-ui,sans-serif}main{max-width:1120px;margin:auto;padding:70px 30px}.kicker{font-size:13px;letter-spacing:3px;color:#526f6b}h1{font-size:clamp(32px,5vw,54px);letter-spacing:-2px;margin:12px 0}.intro{max-width:650px;color:#617271;margin:0 0 36px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:16px}.book{color:inherit;text-decoration:none;display:block;background:#fff;border:1px solid #dfe4df;border-radius:14px;padding:25px;transition:transform .15s}.book:hover{transform:translateY(-3px);border-color:#23877d}.book span{color:#5c827a;font-size:12px;font-weight:700}.book h2{font-size:19px;line-height:1.5;margin:10px 0}.book p{color:#6e817e;font-size:13px;margin:20px 0 0}footer{font-size:13px;color:#6e817e;margin-top:35px}
    </style></head><body><main><div class="kicker">BOOK ASSISTANT</div><h1>读到不懂的地方，停下来问。</h1><p class="intro">打开一本书，选中疑惑的段落，或把公式截图交给阅读助手。结合上下文讲解，也可以接着追问。</p><div class="grid">'''+cards+'''</div><footer>正文由书籍服务提供 · 辅助功能在服务端合成 · AI 讲解由 Codex 提供</footer></main></body></html>'''
