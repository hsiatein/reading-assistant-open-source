import tempfile,unittest
from pathlib import Path
from fastapi import HTTPException
import httpx
from app.store import Store
from app.book_context import BookContext
from app.lectures import Lectures,GenerateLecture

class LectureSourceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp=tempfile.TemporaryDirectory();root=Path(self.temp.name);self.store=Store(root/'test.sqlite3');self.extra=''
        self.html='<html><title>测试课程</title><main><h1 id="chapter">章标题</h1><h2 id="before">前节</h2><p>不应读入前节</p><h2 id="selected">本节</h2><p>'+('正文解释。'*1500)+'</p><h3 id="sub">子节</h3><p>保留本节子节的完整内容和末尾标记。</p><h2 id="after">后节</h2><p>不应读入后节</p></main></html>'
        async def fetch(book,path):return httpx.Response(200,text=self.html+self.extra,headers={'content-type':'text/html'})
        self.library=BookContext({'book':{'upstream':'http://book','title':'书'}},fetch,root);self.calls=[]
        def start(row,source):self.calls.append(source);self.service.bind(row['id'],'conversation-'+row['id'])
        self.service=Lectures(self.store,self.library,'reader',{}, {},start,lambda:None)
    async def asyncTearDown(self):self.library.db.close();self.store.db.close();self.temp.cleanup()
    async def test_full_section_crosses_pages_but_stops_before_adjacent_section(self):
        source=await self.service.source('book','index.html','selected')
        self.assertIn('末尾标记',source['text']);self.assertEqual(source['text'].count('正文解释。'),1500)
        self.assertNotIn('不应读入',source['text']);self.assertEqual(source['title'],'本节')
    async def test_cache_regeneration_and_source_change_preserve_old_scripts(self):
        body=GenerateLecture(book='book',chapter='index.html',section='selected')
        first=await self.service.generate(body);self.assertEqual(len(self.calls),1)
        running=await self.service.generate(body);self.assertEqual(running['id'],first['id'])
        self.service.finish(first['id'],'课堂讲稿。'*30,'completed')
        reused=await self.service.generate(body);self.assertTrue(reused['reused']);self.assertEqual(reused['id'],first['id'])
        second=await self.service.generate(body.model_copy(update={'regenerate':True}));self.assertNotEqual(second['id'],first['id']);self.service.finish(second['id'],'第二份课堂讲稿。'*20,'completed')
        self.extra='updated';self.library.db.execute('UPDATE pages SET updated=0');self.library.db.commit()
        third=await self.service.generate(body);self.assertNotIn(third['id'],[first['id'],second['id']]);self.assertEqual(self.service.get(first['id'])['text'],'课堂讲稿。'*30)
    async def test_invalid_section_and_oversized_scope_never_start_a_model(self):
        for section in ['missing']:
            with self.assertRaises(HTTPException):await self.service.generate(GenerateLecture(book='book',chapter='index.html',section=section))
        self.html=self.html.replace('正文解释。'*1500,'很长的正文。'*15000);self.library.db.execute('UPDATE pages SET updated=0');self.library.db.commit()
        with self.assertRaises(HTTPException) as e:await self.service.generate(GenerateLecture(book='book',chapter='index.html',section='selected'))
        self.assertEqual(e.exception.status_code,422);self.assertFalse(self.calls)
    async def test_restart_marks_only_running_scripts_interrupted(self):
        first=await self.service.generate(GenerateLecture(book='book',chapter='index.html',section='selected'))
        other=Lectures(self.store,self.library,'reader',{}, {},lambda *a:None,lambda:None)
        self.assertEqual(other.get(first['id'])['status'],'interrupted')
