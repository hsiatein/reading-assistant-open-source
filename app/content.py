"""Validate book paths and images, assemble server-side HTML, and select context."""
import base64,hashlib,html,io,json,re
from pathlib import PurePosixPath
from urllib.parse import unquote,urlsplit
from bs4 import BeautifulSoup
from PIL import Image,UnidentifiedImageError
from .lessons import lesson_fragment
from .external_books import external,adapt_source,rewrite_external_urls,add_search
from .source_length import annotate_source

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

def compose_page(source,book,path,css,script,panel='',math_source=''):
    if not external(book) and PurePosixPath(path).name in ('print.html','toc.html','404.html'):return source
    soup=BeautifulSoup(adapt_source(source,book),'html.parser')
    if not soup.body or not soup.find('main'):return str(soup) if external(book) else source
    source_extent=annotate_source(soup)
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
    soup.head.append(soup.new_tag('link',rel='stylesheet',href='/_assist/assets/ui-fonts.css'))
    config=soup.new_tag('script',type='application/json',id='book-assistant-context')
    config.string=json.dumps({'book':book['id'],'bookTitle':book['title'],'chapter':path,'sourceExtentRevision':source_extent['revision']},ensure_ascii=False).replace('<','\\u003c')
    soup.body.append(config)
    fragment=BeautifulSoup(panel,'html.parser')
    for node in list(fragment.contents):soup.body.append(node)
    js=soup.new_tag('script',id='book-assistant-script');js.string=script;soup.body.append(js)
    return str(soup)

def library_page(books,history=(),prefs=None):
    from .reading_library import render_library
    return render_library(books,history,prefs)
