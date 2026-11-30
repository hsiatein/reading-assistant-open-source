import tempfile,unittest
from pathlib import Path
from unittest.mock import AsyncMock
from fastapi import FastAPI,HTTPException
from fastapi.testclient import TestClient
from app.store import Store
from app.reading import Reading
from app.reading_library import Library,install_library,render_library

class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(Path(self.temp.name)/'reader.sqlite3')
        self.books={'calc':{'id':'calc','title':'微积分','category':'数学与统计'},
                    'net':{'id':'net','title':'计算机网络','category':'计算机系统与网络'}}
        outlines={'calc':['傅里叶变换','极限'],'net':['傅里叶分析在信号中的应用','TCP 拥塞控制']}
        self.context=AsyncMock()
        async def page(book,path):
            if book=='net' and self.offline:raise OSError('down')
            return {'outline_complete':True,'links':[{'chapter':f'c{i}.html','title':t} for i,t in enumerate(outlines[book])]}
        self.offline=False;self.context.page.side_effect=page
        self.reading=Reading(self.store,'reader',self.books,self.context)
        self.library=Library(self.store,'reader',self.books,self.reading);app=FastAPI()
        def protect(r):
            if r.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_library(app,self.library,protect);self.client=TestClient(app);self.headers={'X-Book-Assistant':'1'}
    def tearDown(self):self.client.close();self.store.db.close();self.temp.cleanup()
    def test_preferences_persist_drop_unknown_books_and_reject_bad_values(self):
        path='/_assist/library/preferences'
        self.assertEqual(self.client.post(path,json={'view':'shelf'}).status_code,403)
        self.assertEqual(self.client.post(path,json={'view':'grid'},headers=self.headers).status_code,422)
        saved=self.client.post(path,json={'view':'list','group':'status','sort':'title','favorites':['net','gone','net']},headers=self.headers).json()
        self.assertEqual(saved['favorites'],['net'])
        reopened=Library(self.store,'reader',self.books,self.reading).preferences()
        self.assertEqual((reopened.view,reopened.group,reopened.sort,reopened.favorites),('list','status','title',['net']))
        page=render_library(self.books.values(),[],reopened)
        self.assertIn('class="library view-list"',page);self.assertIn('data-id="net" ',page)
        self.assertIn('<option value="title" selected>',page)
    def test_chapter_search_needs_a_chapter_term_and_ranks_exact_titles_first(self):
        found=self.client.get('/_assist/library/search',params={'q':'傅里叶变换'}).json()
        self.assertEqual([r['title'] for r in found['results']],['傅里叶变换'])
        self.assertEqual(found['results'][0]['url'],'/b/calc/c0.html')
        both=self.client.get('/_assist/library/search',params={'q':'傅里叶'}).json()['results']
        self.assertEqual([r['book'] for r in both],['calc','net'])
        # A book-title term alone must not list every chapter of that book.
        self.assertEqual(self.client.get('/_assist/library/search',params={'q':'微积分'}).json()['total'],0)
        self.assertEqual([r['title'] for r in self.client.get('/_assist/library/search',params={'q':'网络 tcp'}).json()['results']],['TCP 拥塞控制'])
    def test_offline_book_is_skipped_not_fatal(self):
        self.offline=True
        found=self.client.get('/_assist/library/search',params={'q':'傅里叶'}).json()
        self.assertEqual((found['indexed'],found['books'],[r['book'] for r in found['results']]),(1,2,['calc']))

if __name__=='__main__':unittest.main()
