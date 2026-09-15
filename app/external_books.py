"""Adapt explicitly registered external MkDocs sites without running their scripts."""
import re
from urllib.parse import urljoin,urlsplit,unquote
from bs4 import BeautifulSoup

def external(book):return book.get('adapter')=='mkdocs-external'

def adapt_source(source,book):
    if not external(book):return source
    soup=BeautifulSoup(source,'html.parser')
    content=soup.select_one('article.md-content__inner')
    if content:
        for main in soup.find_all('main'):main.name='div'
        content.name='main'
    for tag in soup.select('script,base,iframe,object,embed,meta[http-equiv],.md-search,label[for="__search"],input#__search,[data-md-component="palette"]'):
        tag.decompose()
    for tag in soup.select('link'):
        if not set(tag.get('rel',[]))&{'stylesheet','icon','shortcut','canonical','next','prev'}:tag.decompose();continue
        href=tag.get('href','');host=urlsplit(href).netloc
        if host and host!=urlsplit(book['upstream']).netloc and 'stylesheet' in tag.get('rel',[]):tag.decompose()
    for tag in soup.find_all(True):
        for key in list(tag.attrs):
            if key.lower().startswith('on') or key.lower() in ['srcdoc','nonce','formaction']:del tag[key]
        for key in ['href','src','action','poster','xlink:href']:
            value=tag.get(key)
            if not isinstance(value,str):continue
            check=re.sub(r'[\x00-\x20]','',unquote(value))
            if urlsplit(check).scheme.lower() not in ['','http','https','mailto']:del tag[key]
        if tag.name=='a' and urlsplit(tag.get('href','')).netloc and urlsplit(tag['href']).netloc!=urlsplit(book['upstream']).netloc:
            tag['target']='_blank';tag['rel']='noopener noreferrer'
    for form in soup.find_all('form'):
        form.name='div';form.attrs.pop('action',None);form.attrs.pop('method',None)
    return str(soup)

def rewrite_external_urls(soup,book,path):
    origin=book['upstream'].rstrip('/')+'/'
    base=urlsplit(origin);prefix='/b/'+book['id']+'/'
    def rewrite(value):
        if not value or value.startswith('#'):return value
        u=urlsplit(urljoin(origin+path,value))
        if u.scheme==base.scheme and u.netloc==base.netloc and u.path.startswith(base.path):
            return prefix+u.path[len(base.path):]+('?' +u.query if u.query else '')+('#'+u.fragment if u.fragment else '')
        return value
    for tag in soup.find_all(True):
        for attr in ['href','src','action','poster']:
            if attr in tag.attrs and not (tag.name=='link' and 'canonical' in tag.get('rel',[])):
                tag[attr]=rewrite(tag[attr])
        if tag.get('srcset'):
            tag['srcset']=', '.join(' '.join([rewrite(parts[0]),*parts[1:]]) for item in tag['srcset'].split(',') if (parts:=item.strip().split()))

def add_search(soup):
    header=soup.select_one('.md-header__inner')
    if header is None:return
    widget=BeautifulSoup('<button id="ba-site-theme" type="button">切换深色</button><form id="ba-site-search" role="search"><input name="q" aria-label="搜索本教程" placeholder="搜索本教程" maxlength="200" required><button type="submit">搜索</button></form><aside id="ba-site-search-results" hidden aria-label="教程搜索结果"></aside>','html.parser')
    header.append(widget)

PAGE_POLICY="default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'"
ASSET_POLICY="sandbox; default-src 'none'; style-src 'unsafe-inline'"
