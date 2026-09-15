import unittest
from bs4 import BeautifulSoup
from app.content import compose_page,chapter_context
from app.external_books import adapt_source

BOOK={'id':'external','title':'外部教程','upstream':'https://tutorial.test','adapter':'mkdocs-external'}
HTML='''<html><head><script src="assets/bundle.js"></script><script>fetch('/_assist/conversations')</script><link rel="stylesheet" href="../assets/main.css"><base href="https://evil.test"></head><body onload="evil()"><header><nav class="md-header__inner"><div class="md-search"><input type="search"></div></nav></header><main class="md-main"><aside><nav class="md-nav md-nav--primary"><a href="../">目录旁栏</a></nav></aside><article class="md-content__inner md-typeset"><h1 id="intro">正文标题</h1><p>目标正文 $x+y$。</p><a href="https://tutorial.test/chapter/">下一页</a><img src="/images/a.png" srcset="/images/a.png 1x, /images/b.png 2x" onerror="evil()"><a href="javascript:evil()">无效链接</a><iframe src="https://other.test"></iframe></article></main></body></html>'''

class ExternalBookTests(unittest.TestCase):
    def test_only_article_is_main_and_source_scripts_are_removed(self):
        soup=BeautifulSoup(adapt_source(HTML,BOOK),'html.parser')
        self.assertEqual(len(soup.find_all('main')),1);self.assertNotIn('目录旁栏',soup.main.get_text())
        self.assertFalse(soup.select('script,iframe,base,.md-search'));self.assertFalse(any(k.startswith('on') for t in soup.find_all(True) for k in t.attrs))
        context=chapter_context(HTML,'目标正文',book=BOOK);self.assertIn('$x+y$',context['excerpt']);self.assertNotIn('目录旁栏',context['excerpt'])
    def test_internal_urls_and_resources_stay_in_gateway(self):
        soup=BeautifulSoup(compose_page(HTML,BOOK,'chapter/index.html','/*css*/','/*assistant*/','<aside id="panel">助手</aside>'),'html.parser')
        self.assertEqual(soup.select_one('link[rel=stylesheet]')['href'],'/b/external/assets/main.css')
        self.assertEqual(soup.main.find('a')['href'],'/b/external/chapter/')
        self.assertEqual(soup.img['src'],'/b/external/images/a.png');self.assertIn('/b/external/images/b.png 2x',soup.img['srcset'])
        self.assertIsNotNone(soup.select_one('#ba-site-search'));self.assertIsNotNone(soup.select_one('#book-assistant-script'))
        self.assertNotIn('javascript:',str(soup));self.assertNotIn('fetch(',str(soup))
    def test_non_article_html_and_toc_paths_are_still_sanitized(self):
        for path in ['toc.html','print.html','other.html']:
            html=compose_page('<html><body><script>evil()</script><p>内容</p></body></html>',BOOK,path,'','')
            self.assertNotIn('<script>',html);self.assertIn('内容',html)

if __name__=='__main__':unittest.main()
