import asyncio,tempfile,unittest
from pathlib import Path
import httpx
from app.book_context import BookContext

INDEX='''<html><title>测试书</title><nav id="sidebar"><a href="index.html">第一章</a><a href="chapter2.html">第二章</a><a href="https://evil.test/x.html">外站</a><a href="print.html">打印</a></nav><main><h1 id="intro">第一章</h1><p>初始内容</p><script>不要读取恶意脚本</script></main></html>'''
SECOND='''<html><title>第二章</title><main><h1 id="math">推导</h1><p>公式 <script type="math/tex">h_t=Ax_t</script></p><pre>'''+('long code\n'*1700)+'''</pre><h2 id="later">后续</h2><p>detach 保留数值，切断梯度路径。</p><img src="images/figure.png" alt="状态图"></main></html>'''

class BookContextTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp=tempfile.TemporaryDirectory();self.changed=False
        async def fetch(book,path):
            return httpx.Response(200,text=(INDEX if path=='index.html' else SECOND)+('changed' if self.changed else ''),headers={'content-type':'text/html'})
        self.lib=BookContext({'book':{'title':'书','upstream':'http://upstream:80'}},fetch,Path(self.temp.name))
    async def asyncTearDown(self):self.lib.db.close();self.temp.cleanup()
    async def test_outline_and_section_pagination_preserve_math_and_code(self):
        outline=await self.lib.outline('book','index.html');self.assertEqual([c['chapter'] for c in outline['chapters']],['index.html','chapter2.html'])
        first=await self.lib.section('book','chapter2.html',limit=2)
        self.assertIn('h_t=Ax_t',first['blocks'][1]['text']);self.assertEqual(first['next_cursor'],2)
        code=await self.lib.section('book','chapter2.html',cursor=2,limit=4,sha256=first['source_sha256'])
        self.assertEqual(''.join(b['text'] for b in code['blocks'] if b['kind']=='pre'),('long code\n'*1700).strip())
        self.assertEqual(first['images'][0]['id'],'image-0')
        later=await self.lib.section('book','chapter2.html','later');self.assertIn('detach',later['blocks'][1]['text'])
    async def test_search_exposes_coverage_and_continuation(self):
        first=await self.lib.search('book','index.html','detach',pages=1)
        self.assertFalse(first['complete']);self.assertEqual(first['next_cursor'],1);self.assertEqual(first['matches'],[])
        second=await self.lib.search('book','index.html','detach',cursor=1,pages=1)
        self.assertEqual(second['matches'][0]['chapter'],'chapter2.html');self.assertIsNone(second['next_cursor'])
    async def test_dynamic_mdbook_sidebar_uses_declared_noscript_toc(self):
        async def fetch(book,path):
            html='<ol class="chapter"><li><a href="chapter2.html">第二章</a></li></ol>' if path=='toc.html' else '<html><nav class="sidebar"><mdbook-sidebar-scrollbox></mdbook-sidebar-scrollbox><iframe class="sidebar-iframe-outer" src="toc.html"></iframe></nav><main><h1>首页</h1></main></html>'
            return httpx.Response(200,text=html,headers={'content-type':'text/html'})
        self.lib.fetch=fetch
        outline=await self.lib.outline('book','index.html');self.assertTrue(outline['outline_complete']);self.assertIn('chapter2.html',[c['chapter'] for c in outline['chapters']])
    async def test_source_changes_and_unregistered_paths_fail_closed(self):
        old=await self.lib.section('book','chapter2.html');self.changed=True
        self.lib.db.execute('UPDATE pages SET updated=0');self.lib.db.commit()
        with self.assertRaisesRegex(ValueError,'原文已变化'):await self.lib.section('book','chapter2.html',sha256=old['source_sha256'])
        for chapter in ['../secret','http://evil.test/','%2e%2e/private']:
            with self.assertRaises(ValueError):await self.lib.page('book',chapter)
        with self.assertRaises(ValueError):await self.lib.page('unknown','index.html')

if __name__=='__main__':unittest.main()
