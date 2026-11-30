"""Library home: server-rendered book cards, persisted shelf preferences and chapter search.

The page never crawls books while rendering. Chapter search builds its index lazily from
the same cached book outlines that reading positions use.
"""
import asyncio,hashlib,html,json,time
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from fastapi import HTTPException,Query,Request
from fastapi.responses import FileResponse
from pydantic import BaseModel,ConfigDict,Field
from .reading import resume_url

ROOT=Path(__file__).resolve().parent
ASSETS={'library.css','library.js'}
CATEGORY_ORDER = (
    '数学与统计', '优化与运筹', '编程与算法', '人工智能与机器学习',
    '计算机系统与网络', '物理与硬件', '金融与经济', '日语与考试',
    '人文与神话', '论文与研究',
)
CATEGORY_HUES = (212, 28, 160, 268, 196, 4, 140, 330, 44, 236)
# A position this close to the end means the reader reached the last chapters.
FINISHED_PERCENT = 95

class LibraryPreferences(BaseModel):
    model_config=ConfigDict(extra='forbid')
    view:Literal['columns','shelf','cards','list']='columns'
    group:Literal['category','status','none']='category'
    sort:Literal['default','recent','title','progress','added']='default'
    favorites:list[str]=Field(default_factory=list,max_length=1000)

def _hue(book,category):
    if category in CATEGORY_ORDER:base=CATEGORY_HUES[CATEGORY_ORDER.index(category)]
    else:base=int(hashlib.sha1(category.encode()).hexdigest()[:4],16)%360
    # Books in one field share a family colour; a small per-book shift tells covers apart.
    return (base+int(hashlib.sha1(book.encode()).hexdigest()[:4],16)%36-18)%360

def _status(record):
    if not record:return 'unread'
    percent=record.get('percent')
    return 'finished' if percent is not None and percent>=FINISHED_PERCENT else 'reading'

def render_library(books,history,prefs=None):
    books=list(books);known={b['id']:b for b in books};rows={r['book']:r for r in history if r['book'] in known}
    prefs=prefs or LibraryPreferences();favorites=set(prefs.favorites)
    esc=lambda value:html.escape(str(value),quote=True)
    categories=list(CATEGORY_ORDER)
    for b in books:
        category=(b.get('category') or '').strip() or '未分类'
        if category not in categories:categories.append(category)
    counts={c:sum(1 for b in books if ((b.get('category') or '').strip() or '未分类')==c) for c in categories}
    cards=[]
    for order,b in enumerate(books):
        category=(b.get('category') or '').strip() or '未分类';r=rows.get(b['id']);status=_status(r)
        base='/b/'+quote(b['id'],safe='')+'/';url=resume_url(b['id'],r['chapter']) if r else base
        percent=r.get('percent') if r else None
        fraction=percent if percent is not None else (r.get('page_fraction',0)*100 if r else 0)
        if r:
            label=f'全书位置约 {percent:.1f}%' if percent is not None else f'本章位置 {fraction:.0f}%'
            progress=(f'<p class="chapter">{esc(r.get("title") or r["chapter"])}</p>'
              f'<span class="progress-label">{label}</span><progress max="100" value="{fraction:.1f}" aria-label="阅读位置"></progress>'
              f'<div class="actions"><a class="resume" href="{esc(url)}">继续阅读 →</a><a class="toc" href="{esc(base)}">目录</a></div>')
        else:progress=f'<div class="actions"><a class="resume" href="{esc(base)}">开始阅读 →</a></div>'
        fav=b['id'] in favorites
        cards.append(
          f'<article class="book" data-id="{esc(b["id"])}" data-title="{esc(b["title"])}" data-category="{esc(category)}" '
          f'data-order="{order}" data-status="{status}" data-percent="{fraction:.1f}" data-updated="{r.get("updated_at",0) if r else 0}" '
          f'data-chapter="{esc((r.get("title") or r["chapter"]) if r else "")}" data-favorite="{int(fav)}" style="--hue:{_hue(b["id"],category)}">'
          f'<a class="cover" href="{esc(url)}" tabindex="-1" aria-hidden="true"><span class="cover-category">{esc(category)}</span>'
          f'<span class="cover-title">{esc(b["title"])}</span><span class="cover-progress" style="width:{fraction:.1f}%"></span></a>'
          f'<div class="info"><h3><a class="book-link" href="{esc(url)}">{esc(b["title"])}</a></h3>'
          f'<div class="meta"><span class="category-label">{esc(category)}</span><span class="status-label"></span><time></time></div>'
          f'{progress}</div>'
          f'<button type="button" class="favorite" aria-pressed="{str(fav).lower()}" title="收藏" aria-label="收藏《{esc(b["title"])}》">★</button></article>')
    category_chips=''.join(f'<button type="button" class="chip" data-category="{esc(c)}" aria-pressed="false">{esc(c)}<span>{counts[c]}</span></button>'
                           for c in categories if counts[c])
    reading_count=sum(1 for r in rows.values() if _status(r)=='reading');finished_count=sum(1 for r in rows.values() if _status(r)=='finished')
    recent=''.join(f'<a href="{esc(resume_url(r["book"],r["chapter"]))}"><strong>{esc(known[r["book"]]["title"])}</strong>'
                   f'<span>{esc(r.get("title") or r["chapter"])}</span>'
                   +(f'<em>{r["percent"]:.1f}%</em>' if r.get('percent') is not None else '')+'</a>' for r in history[:8] if r['book'] in known)
    option=lambda name,value,label:f'<option value="{value}"{" selected" if getattr(prefs,name)==value else ""}>{label}</option>'
    toolbar=(
      '<div class="toolbar" role="search">'
      '<label class="search"><span class="visually-hidden">搜索书名、领域或章节</span>'
      '<input id="library-search" type="search" placeholder="搜索书名、领域、章节…  按 / 聚焦" autocomplete="off" spellcheck="false" aria-describedby="library-summary"></label>'
      '<div class="controls">'
      '<div class="segmented" role="group" aria-label="显示方式">'
      +''.join(f'<button type="button" data-view="{v}" aria-pressed="{str(prefs.view==v).lower()}" title="{t}">{t}</button>'
               for v,t in (('columns','分栏'),('shelf','书架'),('cards','卡片'),('list','列表')))+'</div>'
      '<label class="select">分组<select id="library-group">'+option('group','category','按领域')+option('group','status','按阅读状态')+option('group','none','不分组')+'</select></label>'
      '<label class="select">排序<select id="library-sort">'+option('sort','default','默认顺序')+option('sort','recent','最近阅读')+option('sort','title','书名')
      +option('sort','progress','阅读进度')+option('sort','added','最新加入')+'</select></label>'
      '<button type="button" class="random" id="library-random" title="从当前筛选结果中随机打开一本">随便翻翻</button>'
      '</div></div>'
      '<div class="filters"><div class="status-filter" role="group" aria-label="阅读状态">'
      f'<button type="button" class="chip" data-status="all" aria-pressed="true">全部<span>{len(books)}</span></button>'
      f'<button type="button" class="chip" data-status="reading" aria-pressed="false">在读<span>{reading_count}</span></button>'
      f'<button type="button" class="chip" data-status="unread" aria-pressed="false">未开始<span>{len(books)-len(rows)}</span></button>'
      f'<button type="button" class="chip" data-status="finished" aria-pressed="false">读到末尾<span>{finished_count}</span></button>'
      f'<button type="button" class="chip" data-status="favorite" aria-pressed="false">收藏<span data-favorite-count>{len(favorites&set(known))}</span></button>'
      '</div><div class="category-filter" role="group" aria-label="书籍领域">'+category_chips+'</div></div>')
    catalog=('<div class="catalog-heading"><h2>全部书籍</h2><span id="library-summary" aria-live="polite">'
      f'{len(books)} 本书 · {sum(1 for c in categories if counts[c])} 个领域</span></div>'+toolbar+
      '<section class="chapter-results" id="chapter-results" hidden aria-label="章节匹配"></section>'
      f'<div class="library view-{prefs.view}" id="library" data-group="{prefs.group}" data-sort="{prefs.sort}">'
      '<div class="flat-books">'+''.join(cards)+'</div></div>'
      '<p class="empty" id="library-empty" hidden>没有符合条件的书。<button type="button" id="library-reset">清除筛选</button></p>') if books else '<p class="empty">书库还没有书籍。</p>'
    config=json.dumps({'favorites':sorted(favorites&set(known)),'finished':FINISHED_PERCENT},ensure_ascii=False).replace('<','\\u003c')
    return '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>阅读助手 · 我的书库</title>
<link rel="stylesheet" href="/_assist/assets/library/library.css"><link rel="stylesheet" href="/_assist/assets/achievements/welcome.css"><link rel="stylesheet" href="/_assist/assets/ui-fonts.css"><link rel="stylesheet" href="/_assist/assets/settings/site-navigation.css"></head><body class="ba-library-page"><main><div class="kicker ba-library-top">BOOK ASSISTANT<nav class="ba-site-nav" aria-label="页面导航"><a class="ba-site-link" href="/" aria-current="page">书库</a><a class="ba-site-link" href="/achievements">成就 <span class="ba-user-level" data-ba-user-level>Lv.—</span></a><a class="ba-site-link" href="/settings">设置</a></nav></div><h1>找本书，接着读。</h1><p class="intro">按书名、领域或章节搜索；切换书架、卡片、列表视图，按领域或阅读状态分组。阅读偏好在「设置」中调整。</p>'''+('<section class="recent" aria-label="最近阅读"><h2>最近阅读</h2><div>'+recent+'</div></section>' if recent else '')+catalog+'''<p class="note">全书位置按目录章节等权估算，表示当前位置，不代表跳过的章节已读完；目录不完整时显示本章位置。「读到末尾」指位置达到全书约 95%。</p><footer>正文由书籍服务提供 · 辅助功能在服务端合成 · 阅读历史与书库偏好保存在 助手服务器</footer></main><script type="application/json" id="library-config">'''+config+'''</script><script>addEventListener("pageshow",e=>{if(e.persisted)location.reload()});</script><script src="/_assist/assets/library/library.js"></script><script src="/_assist/assets/achievements/medals.js"></script><script src="/_assist/assets/achievements/welcome.js"></script></body></html>'''

class Library:
    """Shelf preferences and a lazily refreshed chapter-title index."""
    INDEX_TTL=1800
    def __init__(self,store,owner,books,reading):
        self.db=store.db;self.owner=owner;self.books=books;self.reading=reading
        self.index=None;self.built=0.0;self.task=None
        self.db.execute('CREATE TABLE IF NOT EXISTS library_preferences(owner TEXT PRIMARY KEY,settings TEXT NOT NULL)');self.db.commit()
    def preferences(self):
        row=self.db.execute('SELECT settings FROM library_preferences WHERE owner=?',(self.owner,)).fetchone()
        try:return LibraryPreferences(**(json.loads(row[0]) if row else {}))
        except ValueError:return LibraryPreferences()
    def set_preferences(self,body):
        data=body.model_dump();data['favorites']=list(dict.fromkeys(b for b in data['favorites'] if b in self.books))
        self.db.execute('INSERT OR REPLACE INTO library_preferences VALUES(?,?)',(self.owner,json.dumps(data,ensure_ascii=False)));self.db.commit()
        return LibraryPreferences(**data)
    async def _build(self):
        gate=asyncio.Semaphore(12)
        async def outline(book):
            async with gate:
                try:return book,(await self.reading.outline(book,'index.html'))['chapters']
                except Exception:return book,[]
        pairs=await asyncio.gather(*(outline(book) for book in self.books))
        self.index={book:chapters for book,chapters in pairs if chapters};self.built=time.monotonic()
    def warm(self):
        """Start (or refresh) the index in the background so the first search rarely waits."""
        if self.index is not None and time.monotonic()-self.built<self.INDEX_TTL:return
        if self.task is None or self.task.done():self.task=asyncio.create_task(self._build())
    async def ready(self):
        self.warm()
        # Serve a stale index while it refreshes; only a search before the first build waits.
        if self.index is None:await asyncio.shield(self.task)
    async def search(self,q,limit=60):
        terms=[t for t in q.casefold().split() if t]
        if not terms:return {'results':[],'total':0,'indexed':0,'books':len(self.books)}
        await self.ready();hits=[]
        for book,chapters in self.index.items():
            book_title=self.books[book]['title']
            for item in chapters:
                title=item['title'] or '';low=title.casefold();hay=book_title.casefold()+' '+low
                if not any(t in low for t in terms) or not all(t in hay for t in terms):continue
                phrase=' '.join(terms)
                rank=(0 if low==phrase else 1 if low.startswith(phrase) else 2 if phrase in low else 3,len(title))
                hits.append((rank,{'book':book,'book_title':book_title,'chapter':item['chapter'],'title':title,
                                   'url':'/b/'+quote(book,safe='')+'/'+quote(item['chapter'],safe='/')}))
        hits.sort(key=lambda h:h[0])
        return {'results':[h[1] for h in hits[:limit]],'total':len(hits),'indexed':len(self.index),'books':len(self.books)}

def install_library(app,library,protect):
    @app.get('/_assist/assets/library/{name}')
    async def library_asset(name:str):
        if name not in ASSETS:raise HTTPException(404)
        return FileResponse(ROOT/name,headers={'Cache-Control':'no-cache'})
    @app.get('/_assist/library/preferences')
    async def preferences():return library.preferences()
    @app.post('/_assist/library/preferences')
    async def preferences_save(body:LibraryPreferences,request:Request):protect(request);return library.set_preferences(body)
    @app.get('/_assist/library/search')
    async def search(q:str=Query(min_length=1,max_length=100)):return await library.search(q)
