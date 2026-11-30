"""Persistent reader preferences and one latest reading position per book."""
import asyncio,json,math,time
from typing import Literal
from urllib.parse import quote
from fastapi import HTTPException,Request
from pydantic import BaseModel,ConfigDict,Field
from .content import safe_path

class Preferences(BaseModel):
    model_config=ConfigDict(extra='forbid')
    font_size:int|None=Field(default=None,ge=12,le=32)
    assistant_font_size:int|None=Field(default=None,ge=12,le=28)
    search_engine:Literal['google','bing','baidu','duckduckgo']='google'
    formula_order:Literal['typst','latex']|None=None

class Position(BaseModel):
    model_config=ConfigDict(extra='forbid',allow_inf_nan=False)
    book:str=Field(min_length=1,max_length=200)
    chapter:str=Field(min_length=1,max_length=2000)
    title:str=Field(default='',max_length=400)
    block_id:str=Field(default='',max_length=500)
    index:int=Field(default=0,ge=0,le=100000)
    quote:str=Field(default='',max_length=180)
    offset:float=Field(default=0,ge=0,le=1)
    page_fraction:float=Field(ge=0,le=1)
    observed_at:float=Field(gt=0)

def chapter_key(value):
    path=safe_path(value)
    if any(c in path for c in '?#') or path.rsplit('/',1)[-1] in ('print.html','toc.html','404.html'):
        raise ValueError('请选择正文章节。')
    return path+'index.html' if path.endswith('/') else path

def resume_url(book,chapter):return '/b/'+quote(book,safe='')+'/'+quote(chapter,safe='/')+'#ba-resume'

class Reading:
    def __init__(self,store,owner,books,context):
        self.db=store.db;self.owner=owner;self.books=books;self.context=context;self.outlines={};self.locks={}
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS reading_preferences(owner TEXT PRIMARY KEY,settings TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reading_positions(owner TEXT,book TEXT,observed REAL NOT NULL,record TEXT NOT NULL,PRIMARY KEY(owner,book));
        ''');self.db.commit()
    def settings(self):
        row=self.db.execute('SELECT settings FROM reading_preferences WHERE owner=?',(self.owner,)).fetchone()
        return {**Preferences().model_dump(),**(json.loads(row[0]) if row else {})}
    def set_settings(self,body):
        data=body.model_dump()
        # Older, already-open pages omit newly added preferences. Preserve them.
        current=self.settings()
        for name in ('search_engine','formula_order'):
            if name not in body.model_fields_set:data[name]=current[name]
        self.db.execute('INSERT OR REPLACE INTO reading_preferences VALUES(?,?)',(self.owner,json.dumps(data)));self.db.commit();return data
    def get(self,book):
        row=self.db.execute('SELECT record FROM reading_positions WHERE owner=? AND book=?',(self.owner,book)).fetchone()
        return json.loads(row[0]) if row else None
    def history(self):
        return [json.loads(row[0]) for row in self.db.execute('SELECT record FROM reading_positions WHERE owner=? ORDER BY observed DESC',(self.owner,)) if json.loads(row[0])['book'] in self.books]
    async def outline(self,book,chapter):
        async with self.locks.setdefault(book,asyncio.Lock()):
            cached=self.outlines.get(book)
            if cached and time.monotonic()-cached[0]<600:return cached[1]
            try:
                page=await asyncio.wait_for(self.context.page(book,'index.html'),8)
                links=[];seen=set()
                for link in page['links']:
                    path=chapter_key(link['chapter'])
                    if path not in seen:links.append({'chapter':path,'title':link['title']});seen.add(path)
                data={'chapters':links,'complete':bool(page.get('outline_complete'))}
            except Exception:
                # Saving a bookmark must still work when the original site is offline.
                data={'chapters':[],'complete':False}
            if data['chapters']:self.outlines[book]=(time.monotonic(),data)
            return data
    async def info(self,book,chapter):
        data=await self.outline(book,chapter);paths=[x['chapter'] for x in data['chapters']]
        key=chapter_key(chapter)
        return {'chapter_index':paths.index(key) if key in paths else None,'chapter_count':len(paths),
                'outline_complete':data['complete'] and key in paths}
    async def save(self,body):
        now=time.time();data=body.model_dump();data['chapter']=chapter_key(body.chapter)
        info=await self.info(body.book,data['chapter']);data.update(info)
        data['observed_at']=min(body.observed_at,now+5)
        data['updated_at']=now;data['book_title']=self.books[body.book]['title']
        data['url']=resume_url(body.book,data['chapter'])
        data['percent']=round(100*(info['chapter_index']+body.page_fraction)/info['chapter_count'],1) if info['outline_complete'] else None
        self.db.execute('''INSERT INTO reading_positions VALUES(?,?,?,?)
          ON CONFLICT(owner,book) DO UPDATE SET observed=excluded.observed,record=excluded.record
          WHERE excluded.observed>=reading_positions.observed''',(self.owner,body.book,data['observed_at'],json.dumps(data,ensure_ascii=False)))
        self.db.commit();return self.get(body.book)

def install_reading(app,reading,protect,book_record):
    @app.get('/_assist/reading/settings')
    async def settings():return reading.settings()
    @app.post('/_assist/reading/settings')
    async def settings_save(body:Preferences,request:Request):protect(request);return reading.set_settings(body)
    @app.get('/_assist/reading/history')
    async def history():return reading.history()
    @app.get('/_assist/reading/state')
    async def state(book:str,chapter:str='index.html'):
        book_record(book)
        try:return {'settings':reading.settings(),'position':reading.get(book),'outline':await reading.info(book,chapter)}
        except ValueError as e:raise HTTPException(400,str(e))
    @app.post('/_assist/reading/position')
    async def save(body:Position,request:Request):
        protect(request);book_record(body.book)
        try:return await reading.save(body)
        except ValueError as e:raise HTTPException(400,str(e))
