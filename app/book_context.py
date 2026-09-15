"""Read registered book sources in bounded pages. Never follow arbitrary URLs."""
import asyncio,hashlib,json,re,sqlite3,time
from urllib.parse import urljoin,urlsplit,unquote
from bs4 import BeautifulSoup
from .content import safe_path
from .external_books import adapt_source

class BookContext:
    def __init__(self,books,fetch,data):
        self.books=books;self.fetch=fetch
        self.db=sqlite3.connect(data/'context.sqlite3',check_same_thread=False)
        self.db.execute('CREATE TABLE IF NOT EXISTS pages(book TEXT,path TEXT,upstream TEXT,content TEXT,updated REAL,PRIMARY KEY(book,path))');self.db.commit()
        self.gate=asyncio.Semaphore(4)

    def path(self,book,chapter,link):
        origin=self.books[book]['upstream'].rstrip('/')+'/'
        url=urlsplit(urljoin(origin+chapter,link));base=urlsplit(origin)
        if url.scheme!=base.scheme or url.netloc!=base.netloc or url.query:return None
        if not url.path.startswith(base.path):return None
        try:return safe_path(url.path[len(base.path):])
        except ValueError:return None

    async def response(self,book,path):
        if book not in self.books:raise ValueError('书籍未注册。')
        path=safe_path(path)
        async with self.gate:r=await self.fetch(self.books[book],path)
        if r.status_code!=200:raise ValueError('书籍资源暂时不可读：'+path)
        if len(r.content)>16*1024*1024:raise ValueError('资源过大，请读取较小章节。')
        return r

    async def page(self,book,chapter):
        if book not in self.books:raise ValueError('书籍未注册。')
        chapter=safe_path(chapter)
        row=self.db.execute('SELECT content,updated,upstream FROM pages WHERE book=? AND path=?',(book,chapter)).fetchone()
        if row and time.time()-row[1]<60 and row[2]==self.books[book]['upstream']:return json.loads(row[0])
        r=await self.response(book,chapter)
        if 'text/html' not in r.headers.get('content-type',''):raise ValueError('请选择 HTML 正文章节。')
        source=r.content.decode('utf-8');soup=BeautifulSoup(adapt_source(source,self.books[book]),'html.parser');main=soup.find('main')
        if main is None:raise ValueError('页面没有正文区域。')
        title=soup.title.get_text(' ',strip=True)[:400] if soup.title else chapter
        nav=soup.select_one('nav.sidebar,nav#sidebar,#sidebar,.sidebar-scrollbox,nav.md-nav--primary')
        link_base=chapter
        if nav is not None and not nav.select('a[href]'):
            frame=soup.select_one('iframe.sidebar-iframe-outer[src]')
            toc_path=self.path(book,chapter,frame['src']) if frame else None
            if toc_path:
                toc=await self.response(book,toc_path)
                if 'text/html' in toc.headers.get('content-type',''):
                    toc_soup=BeautifulSoup(toc.content.decode('utf-8'),'html.parser')
                    nav=toc_soup.select_one('.chapter') or toc_soup;link_base=toc_path
        links=[];seen=set();outline_complete=bool(nav and nav.select('a[href]'))
        for a in (nav or main).select('a[href]'):
            if not a.get_text(' ',strip=True):continue
            path=self.path(book,link_base,a['href'])
            if path and (path.endswith('.html') or path.endswith('/')) and path not in seen and path.rsplit('/',1)[-1] not in ['print.html','toc.html','404.html']:
                seen.add(path);links.append({'chapter':path,'title':a.get_text(' ',strip=True)[:300] or path})
        # Preserve inline math and code in their original textual form.
        for tag in main.select('script[type^="math/tex"]'):tag.replace_with(tag.get_text())
        for tag in main.select('script,style,nav,button,aside,[aria-hidden="true"],.book-assistant'):tag.decompose()
        images=[]
        for tag in main.select('img[src]'):
            path=self.path(book,chapter,tag['src'])
            if path:
                identifier='image-'+str(len(images));images.append({'id':identifier,'path':path,'alt':tag.get('alt','')[:500]})
                tag.replace_with('[图片 '+identifier+'：'+tag.get('alt','')[:300]+']')
        blocks=[];section='';heading_level=0
        for tag in main.select('h1,h2,h3,h4,h5,h6,p,pre,table,li,blockquote,dt,dd,div.math,div.math-display'):
            if any(p.name in ['pre','table','li','blockquote','dt','dd'] or (p.name=='div' and any(c in p.get('class',[]) for c in ['math','math-display'])) for p in tag.parents if p is not main):continue
            text=tag.get_text('',strip=False).strip('\n') if tag.name=='pre' else tag.get_text('\n' if tag.name=='table' else ' ',strip=True)
            if not text:continue
            heading=tag.name.startswith('h') and len(tag.name)==2
            if heading:section=tag.get('id','') or 'block-'+str(len(blocks));heading_level=int(tag.name[1])
            # Long code/table blocks are split, so no content silently disappears.
            for offset in range(0,len(text),6000):
                blocks.append({'id':'block-'+str(len(blocks)),'section':section,'kind':tag.name,'heading_level':heading_level if heading else 0,'text':text[offset:offset+6000],'fragment':tag.get('id','') or (section if not section.startswith('block-') else ''),'part_offset':offset})
        if not blocks:
            text=main.get_text('\n',strip=True)
            blocks=[{'id':'block-'+str(i//6000),'section':'','kind':'text','heading_level':0,'text':text[i:i+6000],'fragment':'','part_offset':i} for i in range(0,len(text),6000)]
        result={'book':book,'chapter':chapter,'title':title,'sha256':hashlib.sha256(r.content).hexdigest(),'blocks':blocks,'images':images,'links':links,'outline_complete':outline_complete,'fetched_at':time.time()}
        self.db.execute('INSERT OR REPLACE INTO pages VALUES(?,?,?,?,?)',(book,chapter,self.books[book]['upstream'],json.dumps(result,ensure_ascii=False),time.time()));self.db.commit()
        return result

    async def outline(self,book,current,cursor=0,limit=60):
        page=await self.page(book,'index.html');links=page['links']
        if current not in {l['chapter'] for l in links}:links=[{'chapter':current,'title':current},*links]
        links=links or [{'chapter':'index.html','title':page['title']}]
        return {'book':book,'title':self.books[book]['title'],'chapters':links[cursor:cursor+limit],'total':len(links),'next_cursor':cursor+limit if cursor+limit<len(links) else None,'source_sha256':page['sha256'],'outline_complete':page.get('outline_complete',False),'note':'目录来自书籍导航；若 outline_complete=false，则只是已发现的正文链接。'}

    async def section(self,book,chapter,section='',cursor=0,limit=6,sha256=None):
        page=await self.page(book,chapter)
        if sha256 and sha256!=page['sha256']:raise ValueError('章节原文已变化，请从头读取目录和段落，勿沿用旧段落编号。')
        blocks=page['blocks']
        if section:
            at=next((i for i,b in enumerate(blocks) if b['id']==section or b['section']==section or b['fragment']==section),None)
            if at is None:raise ValueError('小节或段落不存在，请先读取本章目录。')
            level=blocks[at]['heading_level'];end=next((i for i in range(at+1,len(blocks)) if level and blocks[i]['heading_level'] and blocks[i]['heading_level']<=level),len(blocks))
            blocks=blocks[at:end]
        chosen=[];length=0
        for b in blocks[cursor:cursor+limit]:
            if chosen and length+len(b['text'])>24000:break
            chosen.append(b);length+=len(b['text'])
        next_cursor=cursor+len(chosen)
        return {'book':book,'chapter':chapter,'title':page['title'],'source_sha256':page['sha256'],'source_url':'/b/'+book+'/'+chapter,'sections':[{'id':b['section'],'title':b['text'],'level':b['heading_level']} for b in page['blocks'] if b['heading_level'] and b['part_offset']==0], 'images':[{k:v for k,v in i.items() if k!='path'} for i in page['images']],'blocks':chosen,'total_blocks':len(blocks),'next_cursor':next_cursor if next_cursor<len(blocks) else None}

    async def search(self,book,current,query,chapter='',cursor=0,pages=20):
        if not query.strip():raise ValueError('请输入需要搜索的词或短语。')
        outline=await self.outline(book,current,0,100000)
        paths=[chapter] if chapter else [c['chapter'] for c in outline['chapters']]
        batch=paths[cursor:cursor+pages];results=await asyncio.gather(*(self.page(book,path) for path in batch),return_exceptions=True)
        matches=[];failures=[];needle=query.strip().casefold()
        for path,page in zip(batch,results):
            if isinstance(page,Exception):failures.append({'chapter':path,'error':'章节暂时不可读取'});continue
            for block in page['blocks']:
                at=block['text'].casefold().find(needle)
                if at>=0:matches.append({'chapter':path,'title':page['title'],'block_id':block['id'],'section':block['section'],'source_sha256':page['sha256'],'excerpt':block['text'][max(0,at-180):at+len(query)+350]})
        next_cursor=cursor+len(batch)
        return {'query':query,'matches':matches[:30],'matching_blocks':len(matches),'truncated_matches':len(matches)>30,'scanned_chapters':batch,'failed_chapters':failures,'total_chapters':len(paths),'next_cursor':next_cursor if next_cursor<len(paths) else None,'complete':next_cursor>=len(paths) and cursor==0 and not failures and bool(chapter or outline['outline_complete']),'outline_complete':outline['outline_complete'],'note':'按词或短语原文匹配；有 next_cursor 时继续搜索，不能将当前批次无结果视为全书无结果。'}
