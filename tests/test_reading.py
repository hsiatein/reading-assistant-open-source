import asyncio,json,tempfile,time,unittest
from pathlib import Path
from unittest.mock import AsyncMock
from fastapi import FastAPI,HTTPException
from fastapi.testclient import TestClient
from app.store import Store
from app.reading import Reading,install_reading
from app.content import library_page

class ReadingTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(Path(self.temp.name)/'reader.sqlite3')
        self.books={'sample':{'id':'sample','title':'测试书'}}
        self.context=AsyncMock();self.context.page.return_value={'outline_complete':True,'links':[{'chapter':c,'title':c} for c in ['index.html','a.html','b.html']]}
        self.reading=Reading(self.store,'reader',self.books,self.context);app=FastAPI()
        def protect(r):
            if r.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        def book(slug):
            if slug not in self.books:raise HTTPException(404)
        install_reading(app,self.reading,protect,book);self.client=TestClient(app);self.headers={'X-Book-Assistant':'1'}
    def tearDown(self):self.client.close();self.store.db.close();self.temp.cleanup()
    def body(self,**kw):return {'book':'sample','chapter':'a.html','title':'第二章','block_id':'p2','index':2,'quote':'原始正文','offset':.3,'page_fraction':.5,'observed_at':time.time(),**kw}
    def save(self,**kw):return self.client.post('/_assist/reading/position',json=self.body(**kw),headers=self.headers)
    def test_settings_persist_and_restore_original(self):
        self.assertEqual(self.client.get('/_assist/reading/settings').json()['font_size'],None)
        self.assertEqual(self.client.post('/_assist/reading/settings',json={'font_size':23,'assistant_font_size':17},headers=self.headers).status_code,200)
        reopened=Reading(self.store,'reader',self.books,self.context);self.assertEqual(reopened.settings()['font_size'],23)
        self.client.post('/_assist/reading/settings',json={},headers=self.headers);self.assertEqual(reopened.settings()['font_size'],None)
    def test_latest_per_book_and_equal_chapter_percentage(self):
        first=self.save().json();self.assertEqual(first['percent'],50);self.assertEqual(first['url'],'/b/sample/a.html#ba-resume')
        self.assertEqual(first['chapter_count'],3)
        self.save(chapter='b.html',page_fraction=1)
        rows=self.client.get('/_assist/reading/history').json();self.assertEqual(len(rows),1);self.assertEqual(rows[0]['percent'],100)
        reopened=Reading(self.store,'reader',self.books,self.context);self.assertEqual(reopened.get('sample')['chapter'],'b.html')
        self.assertEqual(self.context.page.await_count,1)
    def test_search_preference_default_persistence_and_legacy_font_saves(self):
        path='/_assist/reading/settings'
        self.store.db.execute('INSERT INTO reading_preferences VALUES(?,?)',('reader',json.dumps({'font_size':23})));self.store.db.commit()
        self.assertEqual(self.client.get(path).json()['search_engine'],'google')
        for engine in ['bing','baidu','duckduckgo','google']:
            result=self.client.post(path,json={'font_size':23,'search_engine':engine},headers=self.headers)
            self.assertEqual(result.status_code,200)
            self.assertEqual(Reading(self.store,'reader',self.books,self.context).settings()['search_engine'],engine)
        self.client.post(path,json={'search_engine':'bing'},headers=self.headers)
        self.client.post(path,json={'font_size':25},headers=self.headers)
        self.assertEqual(self.client.get(path).json()['search_engine'],'bing')
        self.assertEqual(self.client.get(path).json()['font_size'],25)
        self.assertEqual(self.client.post(path,json={'search_engine':'https://other.test/'},headers=self.headers).status_code,422)
        self.assertIsNone(self.client.get(path).json()['formula_order'])
        self.client.post(path,json={'search_engine':'bing','formula_order':'latex'},headers=self.headers)
        self.client.post(path,json={'font_size':24},headers=self.headers)
        self.assertEqual(Reading(self.store,'reader',self.books,self.context).settings()['formula_order'],'latex')
        self.assertEqual(self.client.get(path).json()['search_engine'],'bing')
        self.assertEqual(self.client.post(path,json={'formula_order':'other'},headers=self.headers).status_code,422)
    def test_delayed_old_tab_does_not_replace_newer_position(self):
        now=time.time();self.save(observed_at=now,chapter='b.html')
        self.save(observed_at=now-10,chapter='index.html',page_fraction=0)
        self.assertEqual(self.reading.get('sample')['chapter'],'b.html')
    def test_partial_or_offline_outline_never_claims_whole_book_percentage(self):
        self.context.page.side_effect=ValueError('offline')
        r=self.save().json();self.assertIsNone(r['percent']);self.assertEqual(r['page_fraction'],.5)
        self.context.page.side_effect=None;self.context.page.return_value={'outline_complete':False,'links':[{'chapter':'a.html','title':'a'}]}
        self.assertIsNone(self.save().json()['percent'])
    def test_directory_alias_deduplication_and_unknown_chapter(self):
        self.context.page.return_value={'outline_complete':True,'links':[{'chapter':'index.html','title':'Home'},{'chapter':'a/','title':'A'},{'chapter':'a/index.html','title':'A again'}]}
        r=self.save(chapter='a/',page_fraction=.5).json();self.assertEqual(r['chapter_count'],2);self.assertEqual(r['percent'],75)
        self.assertIsNone(self.save(chapter='missing.html').json()['percent'])
    def test_validation_marker_and_path_confinement(self):
        self.assertEqual(self.client.post('/_assist/reading/position',json=self.body()).status_code,403)
        self.assertEqual(self.save(book='other').status_code,404)
        for chapter in ['../secret','%252e%252e/secret','https://evil/','a.html#x','print.html']:
            self.assertEqual(self.save(chapter=chapter).status_code,400)
        for field,value in [('page_fraction',2),('index',-1),('quote','x'*181)]:self.assertEqual(self.save(**{field:value}).status_code,422)
        self.assertEqual(self.client.post('/_assist/reading/settings',json={'font_size':100},headers=self.headers).status_code,422)
    def test_library_resume_links_escape_saved_titles(self):
        self.save(title='<img src=x onerror=alert(1)>')
        html=library_page(self.books.values(),self.reading.history())
        self.assertIn('/b/sample/a.html#ba-resume',html);self.assertIn('50.0%',html);self.assertIn('最近阅读',html)
        self.assertNotIn('<img src=x',html);self.assertIn('&lt;img',html)
        self.assertIn('开始阅读',library_page(self.books.values()))

if __name__=='__main__':unittest.main()
