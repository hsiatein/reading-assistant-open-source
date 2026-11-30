import asyncio,base64,io,json,os,sys,tempfile,time,unittest,uuid
from pathlib import Path
from unittest.mock import patch,AsyncMock
import httpx
from bs4 import BeautifulSoup
from PIL import Image
from fastapi.testclient import TestClient
from app.content import safe_path,normalize_image,compose_page,chapter_context
from app.codex import Codex
from app.render import render_answer

TEMP=tempfile.TemporaryDirectory();os.environ['ASSIST_DATA']=TEMP.name
bookfile=Path(TEMP.name)/'books.json';bookfile.write_text(json.dumps([{'id':'sample','title':'样条','upstream':'http://book:80'}]))
os.environ['BOOK_REGISTRY']=str(bookfile);os.environ['CODEX_WORKSPACE']=TEMP.name
from app import main

HTML='<!doctype html><html><head><title>样条章节</title></head><body><main><h1>样条</h1><p>基函数的和为 $1$。</p><script>恶意资料</script><img src="/assets/f.png"><a href="https://example.org/">来源</a></main></body></html>'
def image_url():
    out=io.BytesIO();Image.new('RGB',(32,32),'red').save(out,'PNG')
    return 'data:image/png;base64,'+base64.b64encode(out.getvalue()).decode()


def rendered_image():
    out=io.BytesIO();im=Image.new('RGB',(32,32),'red');im.putpixel((0,0),(0,0,255));im.save(out,'PNG')
    return {'data':base64.b64encode(out.getvalue()).decode(),'mime':'image/png','validation':{'version':1,'environment':'sandbox-opaque','readiness':'explicit','static_preview':'passed','interaction':'not_tested'}}

class ContentTests(unittest.TestCase):
    def test_tex_row_breaks_and_norms_survive_markdown(self):
        tex=r'$A=\begin{bmatrix}0.5&2\\0&0.5\end{bmatrix},\quad\|A\|_2$'
        result=BeautifulSoup(render_answer(tex),'html.parser').get_text().strip()
        self.assertEqual(result,tex)
        self.assertNotIn('<em>',render_answer('$a_b+c_d$'))
    def test_code_is_not_typeset_and_dangerous_math_links_are_code(self):
        self.assertIn('<code>$a_b$</code>',render_answer('`$a_b$`'))
        self.assertIn('<code>',render_answer(r'$\href{javascript:alert(1)}{x}$'))
    def test_path_normalization(self):
        self.assertEqual(safe_path(''),'index.html');self.assertEqual(safe_path('chapters/a.html'),'chapters/a.html')
        for path in ['../secret','%2e%2e/secret','%252e%252e/secret','/etc/passwd','https://evil/a','a\\b','a\x00b']:
            with self.subTest(path=path):self.assertRaises(ValueError,safe_path,path)
    def test_image_validation_and_reencoding(self):
        data=normalize_image(image_url());self.assertTrue(data.startswith(b'\x89PNG'))
        self.assertEqual(Image.open(io.BytesIO(data)).size,(32,32))
        for value in ['https://evil/a.png','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,***','data:image/png;base64,YWJj']:
            self.assertRaises(ValueError,normalize_image,value)
    def test_context_excludes_scripts_keeps_math(self):
        c=chapter_context(HTML,'基函数的和为 $1$。');self.assertNotIn('恶意资料',c['excerpt']);self.assertTrue(c['selection_found']);self.assertIn('$1$',c['excerpt'])
    def test_context_follows_scrolled_section_when_quote_does_not_match(self):
        source='<html><head><title>长章节</title></head><body><main><p>'+('前文。'*8000)+'</p><h2 id="later">末尾推导</h2><p>这里解释稳定性的条件。</p></main></body></html>'
        result=chapter_context(source,'渲染后的公式','later')
        self.assertIn('这里解释稳定性的条件',result['excerpt'])
        self.assertLessEqual(len(result['excerpt']),20000)
    def test_server_assembly_and_root_links(self):
        result=compose_page(HTML,{'id':'sample','title':'样条'},'ch.html','/* CSS */','/* JS */','<aside id="panel">AI 讲解</aside>')
        soup=BeautifulSoup(result,'html.parser');self.assertIsNotNone(soup.find('aside',id='panel'))
        self.assertEqual(soup.img['src'],'/b/sample/assets/f.png');self.assertEqual(soup.find('a')['href'],'https://example.org/')
        self.assertIsNotNone(soup.find('style',id='book-assistant-style'));self.assertIn('/* JS */',result)
        self.assertEqual(soup.find('main').get_text(),BeautifulSoup(HTML,'html.parser').find('main').get_text())
    def test_print_is_not_augmented(self):self.assertEqual(compose_page(HTML,{'id':'sample'},'print.html','',''),HTML)
    def test_legacy_reader_is_replaced_before_browser_execution(self):
        original=HTML.replace('</head>','<script src="../theme/read-aloud-0abc1234.js?v=2"></script><link rel="stylesheet" href="/theme/read-aloud.css"><script src="keep.js"></script></head>').replace('</body>','<aside id="mb-reader">旧控件</aside><div id="mb-reader-menu"></div></body>')
        result=BeautifulSoup(compose_page(original,{'id':'sample','title':'样条'},'ch.html','','',main.panel),'html.parser')
        self.assertFalse(result.select('#mb-reader,#mb-reader-menu'))
        self.assertFalse(result.select('script[src*="read-aloud"],link[href*="read-aloud"]'))
        self.assertIsNotNone(result.select_one('script[src="keep.js"]'))
        self.assertEqual(len(result.select('#ba-feature-read #ba-read-play')),1)
        self.assertEqual(len(result.select('[role="tab"]')),7)
        self.assertIsNone(result.select_one('#ba-comment-card'))
        self.assertIn('添加讨论板',result.select_one('#ba-read-comment').text)
        self.assertEqual(result.main.get_text(),BeautifulSoup(HTML,'html.parser').main.get_text())
    def test_typesetter_is_added_only_when_missing(self):
        args=({'id':'sample','title':'样条'},'ch.html','','','', '/b/paper-translations-zh/mathjax/tex-chtml.js')
        result=BeautifulSoup(compose_page(HTML,*args),'html.parser')
        self.assertEqual(len(result.select('script[src]')),1)
        with_math=HTML.replace('</head>','<script src="mathjax/tex-chtml.js"></script></head>')
        result=BeautifulSoup(compose_page(with_math,*args),'html.parser')
        self.assertEqual(len(result.select('script[src]')),1)
    def test_config_cannot_close_script(self):
        result=compose_page(HTML,{'id':'sample','title':'</script><script>evil()</script>'},'ch.html','','')
        self.assertNotIn('<script>evil()',result)

    def test_lesson_is_scoped_to_registered_chapter_and_keeps_original_prose(self):
        book={'id':'d2l-pytorch-zh','title':'动手学深度学习'}
        result=BeautifulSoup(compose_page(HTML,book,'chapters/ch08-recurrent-neural-networks/index.html','',''),'html.parser')
        lesson=result.select_one('#ba-lesson');self.assertIsNotNone(lesson)
        self.assertEqual(lesson.video.source['src'],'/_assist/lessons/d2l-rnn/rnn-memory-narrated.mp4')
        self.assertEqual(lesson['data-narration'],'embedded')
        cues=json.loads(lesson.select_one('#ba-lesson-cues').string)
        self.assertEqual(len(cues),12);self.assertGreater(cues[-1]['end'],200)
        self.assertEqual(cues[0]['start'],0)
        for i,cue in enumerate(cues):
            self.assertGreater(cue['end']-cue['start'],cue['audio']['seconds'])
            if i:self.assertAlmostEqual(cue['start'],cues[i-1]['end'])
        lesson.decompose()
        self.assertEqual(result.main.get_text(),BeautifulSoup(HTML,'html.parser').main.get_text())
        for path in ['chapters/ch01/index.html','print.html']:
            self.assertNotIn('id="ba-lesson"',compose_page(HTML,book,path,'',''))

class ServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Keep the same provider adapter used in production; only replace its
        # native protocol peer, so status, routing and cleanup remain exercised.
        main.codex.codex=Codex([sys.executable,'-X','utf8',str(Path(__file__).with_name('fake_codex.py'))])
        cls.client=TestClient(main.app).__enter__()
        cls.original_http=main.http
        async def handler(request):
            if request.url.path.endswith('.png'):return httpx.Response(200,content=b'PNG',headers={'content-type':'image/png'})
            return httpx.Response(200,text=HTML,headers={'content-type':'text/html;charset=utf-8'})
        main.http=httpx.AsyncClient(transport=httpx.MockTransport(handler))
        cls.headers={'X-Book-Assistant':'1'}
    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None,None,None)
    def setUp(self):
        self.client.cookies.clear()
    def test_lesson_video_supports_byte_ranges_and_static_paths_are_confined(self):
        for name in ['rnn-memory.mp4','rnn-memory-narrated.mp4']:
            video=main.ROOT/'static/lessons/d2l-rnn'/name
            r=self.client.get('/_assist/lessons/d2l-rnn/'+name,headers={'Range':'bytes=0-31'})
            self.assertEqual(r.status_code,206);self.assertEqual(r.content,video.read_bytes()[:32])
            self.assertEqual(r.headers['content-range'],f'bytes 0-31/{video.stat().st_size}')
            self.assertEqual(r.headers['content-type'],'video/mp4')
        self.assertEqual(self.client.get('/_assist/lessons/%2e%2e/%2e%2e/main.py').status_code,404)
    def wait_done(self,key):
        r=self.client.get('/_assist/jobs/'+key+'/events');self.assertEqual(r.status_code,200)
        events=[]
        for block in r.text.split('\n\n'):
            lines=block.splitlines();event=next((l[7:] for l in lines if l.startswith('event: ')),None);data=next((l[6:] for l in lines if l.startswith('data: ')),None)
            if event and data:events.append((event,json.loads(data)))
        self.assertEqual(events[-1][0],'done');return events[-1][1]
    def test_grade_sends_extended_context_and_explicit_reference_lookup_instructions(self):
        key=uuid.uuid4().hex
        blocks=[{'id':f'block-{i}','section':'exercise','fragment':'exercise','heading_level':0,'part_offset':0,'text':f'原文段落 {i}'} for i in range(140)]
        blocks[-1].update(text='本章参考答案：题 1 的提示',section='answers',heading_level=2)
        source={'chapter':'index.html','title':'习题与提示','sha256':'b'*64,'blocks':blocks,'links':[]}
        document={'title':'批改上下文测试','prompt':'题 1','anchor':{'version':1,'block_id':'','index':5,'quote':'原文段落 5','edge':'after','dy':0,'ratio':1,'x':.5,'fallback_y':0},'cells':[{'id':uuid.uuid4().hex,'kind':'markdown','source':'我的推导'}]}
        created=self.client.post('/_assist/notebooks',headers=self.headers,json={'id':key,'book':'sample','chapter':'index.html','document':document})
        self.assertEqual(created.status_code,200)
        with patch.object(main.context_library,'page',AsyncMock(return_value=source)), patch.object(main.codex,'call',wraps=main.codex.call) as calls:
            response=self.client.post('/_assist/notebooks/'+key+'/grade',headers=self.headers,json={'revision':1,'verify':False})
            self.assertEqual(response.status_code,200)
            for _ in range(100):
                grade=self.client.get('/_assist/notebooks/'+key).json()['grades'][0]
                if grade['job']:break
                time.sleep(.01)
            self.assertIsNotNone(grade['job']);self.assertEqual(self.wait_done(grade['job'])['status'],'completed')
            started=next(c.args[1] for c in calls.call_args_list if c.args[0]=='thread/start')
            self.assertIn('后续章节、书末或附录',started['developerInstructions'])
            self.assertIn('即使查到了书中完整答案',started['developerInstructions'])
            self.assertTrue({'read_exercise','read_section','search_book','get_book_outline'} <= {t['name'] for t in started['dynamicTools']})
            turn=next(c.args[1] for c in calls.call_args_list if c.args[0]=='turn/start')
            payload=json.loads(turn['input'][0]['text'].split('\n',1)[1].split('\n\n读者的问题：',1)[0])
            self.assertIn('题 1 的提示',payload['source_excerpt'])
            self.assertTrue(payload['book_context']['coverage']['full_chapter'])
            self.assertEqual(payload['book_context']['possible_reference_sections'][0]['id'],'answers')
            self.assertEqual(payload['reader_answer_snapshot']['cells'][0]['source'],'我的推导')

    def test_anonymous_can_read_and_ask_without_login(self):
        r=self.client.get('/b/sample/');self.assertEqual(r.status_code,200)
        self.assertIn('id="ba-panel"',r.text);self.assertIn('server-composed',r.headers['x-book-assistant'])
        self.assertFalse(BeautifulSoup(r.text,'html.parser').select('input[type="password"]'))
        self.assertEqual(self.client.get('/_assist/status').status_code,200)
        result=self.client.post('/_assist/ask',headers=self.headers,json={'book':'sample','chapter':'index.html','question':'解释'})
        self.assertEqual(result.status_code,200);self.assertNotIn('set-cookie',result.headers)
        self.assertEqual(self.wait_done(result.json()['job'])['status'],'completed')
        self.assertFalse(self.client.cookies)
        self.assertEqual(self.client.post('/_assist/login',headers=self.headers,json={'key':'unused'}).status_code,404)
        self.assertFalse((main.DATA/'access-key.txt').exists());self.assertFalse((main.DATA/'session-secret').exists())
    def test_mutations_still_require_same_origin_and_request_header(self):
        body={'book':'sample','chapter':'index.html','question':'解释'}
        for headers in [{},{**self.headers,'Origin':'http://evil.test'},{**self.headers,'Sec-Fetch-Site':'cross-site'}]:
            self.assertEqual(self.client.post('/_assist/ask',headers=headers,json=body).status_code,403)

    def test_lecture_generate_save_reuse_and_keep_chat_history_separate(self):
        body={'book':'sample','chapter':'lecture-example.html','section':'','focus':'用日常例子补足基础'}
        sections=self.client.get('/_assist/lectures/sections',params={'book':'sample','chapter':body['chapter']})
        self.assertEqual(sections.status_code,200);self.assertTrue(sections.json()['sections'])
        first=self.client.post('/_assist/lectures',json=body,headers=self.headers)
        self.assertEqual(first.status_code,200,first.text);row=first.json();self.assertTrue(row['active_job'])
        self.assertEqual(self.wait_done(row['active_job'])['status'],'completed')
        saved=self.client.get('/_assist/lectures/'+row['id']).json();self.assertEqual(saved['status'],'completed');self.assertIn('我们先想一个问题',saved['text']);self.assertNotIn('source_text',saved)
        repeat=self.client.post('/_assist/lectures',json=body,headers=self.headers).json();self.assertEqual(repeat['id'],row['id']);self.assertTrue(repeat['reused']);self.assertIsNone(repeat['active_job'])
        history=self.client.get('/_assist/lectures',params={k:body[k] for k in ['book','chapter','section']}).json();self.assertEqual(history[0]['id'],row['id'])
        chats=self.client.get('/_assist/conversations',params={'book':'sample','chapter':body['chapter']}).json();self.assertNotIn(row['conversation'],[r['id'] for r in chats])
        again=self.client.post('/_assist/lectures',json={**body,'regenerate':True},headers=self.headers).json();self.assertNotEqual(again['id'],row['id']);self.wait_done(again['active_job'])
        self.assertEqual(self.client.get('/_assist/lectures/'+row['id']).json()['text'],saved['text'])

    def test_lecture_guards_and_cancel_keep_partial_script(self):
        body={'book':'sample','chapter':'lecture-cancel.html','focus':'慢速讲解'}
        for headers in [{},{**self.headers,'Origin':'http://external.invalid'}]:self.assertEqual(self.client.post('/_assist/lectures',json=body,headers=headers).status_code,403)
        for changes,status in [({'book':'missing'},404),({'chapter':'../private'},400),({'focus':'x'*1001},422),({'section':'not-found'},400)]:
            self.assertEqual(self.client.post('/_assist/lectures',json={**body,**changes},headers=self.headers).status_code,status)
        result=self.client.post('/_assist/lectures',json=body,headers=self.headers).json()
        duplicate=self.client.post('/_assist/lectures',json=body,headers=self.headers).json();self.assertEqual(duplicate['id'],result['id'])
        self.client.post('/_assist/jobs/'+result['active_job']+'/cancel',json={},headers=self.headers);self.wait_done(result['active_job'])
        self.assertEqual(self.client.get('/_assist/lectures/'+result['id']).json()['status'],'interrupted')

    def comment_body(self,**changes):
        body={'book':'sample','chapter':'notes-test.html','text':'这里的样条为什么连续？',
              'anchor':{'version':1,'block_id':'spline','index':2,'quote':'基函数','edge':'after','dy':12,'ratio':1,'x':1.05,'fallback_y':0.25}}
        return {**body,**changes}

    def test_anonymous_comments_csrf_and_input_validation(self):
        self.client.cookies.clear();url='/_assist/comments/'+uuid.uuid4().hex
        self.assertEqual(self.client.get('/_assist/comments/status').json(),{'ready':True})
        self.assertEqual(self.client.get('/_assist/comments?book=sample&chapter=notes-test.html').status_code,200)
        self.assertEqual(self.client.post(url,json=self.comment_body(),headers=self.headers).status_code,200)
        self.assertEqual(self.client.post(url,json=self.comment_body()).status_code,403)
        self.assertEqual(self.client.post(url,json=self.comment_body(),headers={**self.headers,'Origin':'http://evil.test'}).status_code,403)
        for changes,expected in [({'text':'   '},400),({'text':'x'*8001},422),({'chapter':'../private'},400),({'book':'missing'},404),({'owner':'other'},422)]:
            self.assertEqual(self.client.post(url,json=self.comment_body(**changes),headers=self.headers).status_code,expected)
        body=self.comment_body();body['anchor']['x']=99
        self.assertEqual(self.client.post(url,json=body,headers=self.headers).status_code,422)

    def test_comment_create_retry_edit_and_conflict(self):
        key=uuid.uuid4().hex;url='/_assist/comments/'+key;body=self.comment_body()
        first=self.client.post(url,json=body,headers=self.headers);self.assertEqual(first.status_code,200);self.assertEqual(first.json()['revision'],1)
        retry=self.client.post(url,json=body,headers=self.headers);self.assertEqual(retry.json()['id'],key);self.assertEqual(retry.json()['revision'],1)
        edited={**body,'text':'二阶导数也连续吗？','revision':1}
        self.assertEqual(self.client.post(url,json=edited,headers=self.headers).json()['revision'],2)
        self.assertEqual(self.client.post(url,json=edited,headers=self.headers).status_code,409)
        changed_retry=self.client.post(url,json={**body,'text':'修改过的重试草稿'},headers=self.headers);self.assertEqual(changed_retry.status_code,409)
        rows=self.client.get('/_assist/comments',params={'book':'sample','chapter':'notes-test.html'}).json()
        self.assertEqual(next(r for r in rows if r['id']==key)['text'],edited['text'])

    def test_comment_soft_delete_restore_and_conflict(self):
        key=uuid.uuid4().hex;url='/_assist/comments/'+key
        self.client.post(url,json=self.comment_body(),headers=self.headers)
        deleted=self.client.post(url+'/state',json={'deleted':True,'revision':1},headers=self.headers);self.assertTrue(deleted.json()['deleted'])
        rows=self.client.get('/_assist/comments',params={'book':'sample','chapter':'notes-test.html'}).json();self.assertNotIn(key,[r['id'] for r in rows])
        rows=self.client.get('/_assist/comments',params={'book':'sample','chapter':'notes-test.html','deleted':'true'}).json();self.assertIn(key,[r['id'] for r in rows])
        self.assertEqual(self.client.post(url+'/state',json={'deleted':False,'revision':1},headers=self.headers).status_code,409)
        restored=self.client.post(url+'/state',json={'deleted':False,'revision':2},headers=self.headers).json();self.assertFalse(restored['deleted']);self.assertEqual(restored['revision'],3)

    def test_comment_owner_chapter_boundaries_and_persistence(self):
        key=uuid.uuid4().hex;body=self.comment_body(chapter='unique-'+key+'.html')
        self.client.post('/_assist/comments/'+key,json=body,headers=self.headers)
        self.assertIsNone(main.store.comment(key,'other'))
        self.assertEqual(main.store.comments('other','sample',body['chapter']),[])
        self.assertEqual(self.client.get('/_assist/comments',params={'book':'sample','chapter':'different.html'}).json(),[])
        from app.store import Store
        reopened=Store(Path(TEMP.name)/'reader.sqlite3')
        try:self.assertEqual(reopened.comment(key,'reader')['anchor'],body['anchor'])
        finally:reopened.db.close()

    def test_legacy_personal_data_is_available_without_a_valid_cookie(self):
        key=uuid.uuid4().hex;body=self.comment_body(chapter='legacy-'+key+'.html')
        main.store.save_comment(key,'reader',body['book'],body['chapter'],body['text'],body['anchor'],None)
        row=main.store.create('reader',body['book'],body['chapter'],'旧对话')
        main.store.message(row['id'],'user','旧问题')
        for cookie in [None,'obsolete.invalid']:
            self.client.cookies.clear()
            if cookie:self.client.cookies.set('ba_reader',cookie)
            notes=self.client.get('/_assist/comments',params={'book':body['book'],'chapter':body['chapter']})
            self.assertEqual(notes.status_code,200);self.assertEqual(notes.json()[0]['text'],body['text'])
            history=self.client.get('/_assist/conversations/'+row['id'])
            self.assertEqual(history.status_code,200);self.assertEqual(history.json()['messages'][0]['text'],'旧问题')
            self.assertNotIn('set-cookie',history.headers)
            listed=self.client.get('/_assist/conversations',params={'book':body['book'],'chapter':body['chapter']}).json()
            self.assertEqual(listed[0]['id'],row['id'])

    def test_comment_text_remains_literal_and_missing_ids_are_rejected(self):
        key=uuid.uuid4().hex;literal='<img src=x onerror=alert(1)>\n<script>evil()</script>'
        saved=self.client.post('/_assist/comments/'+key,json=self.comment_body(text=literal),headers=self.headers).json()
        self.assertEqual(saved['text'],literal);self.assertNotIn('html',saved)
        self.assertEqual(self.client.post('/_assist/comments/not-an-id',json=self.comment_body(),headers=self.headers).status_code,404)
        self.assertEqual(self.client.post('/_assist/comments/'+uuid.uuid4().hex+'/state',json={'deleted':True,'revision':1},headers=self.headers).status_code,404)
    def test_python_available_without_login_and_still_checks_origin(self):
        with patch.object(main.python_runner,'request',new_callable=AsyncMock) as call:
            call.return_value={'ready':True,'id':'a'*32,'state':'paused','line':1}
            self.assertEqual(self.client.get('/_assist/python/status').status_code,200)
            self.assertEqual(self.client.post('/_assist/python/analysis',json={'code':'x','kind':'complete'},headers=self.headers).status_code,200)
            self.assertEqual(self.client.post('/_assist/python/sessions',json={'code':'pass'},headers=self.headers).status_code,200)
            self.assertEqual(self.client.get('/_assist/python/sessions/'+'a'*32).status_code,200)
            self.assertEqual(self.client.post('/_assist/python/sessions/'+'a'*32+'/command',json={'action':'next'},headers=self.headers).status_code,200)
            self.assertEqual(call.await_count,5)
        self.assertEqual(self.client.post('/_assist/python/sessions',json={'code':'pass'}).status_code,403)
        self.assertEqual(self.client.post('/_assist/python/sessions',json={'code':'pass'},headers={**self.headers,'Origin':'http://evil.test'}).status_code,403)
        self.assertEqual(self.client.post('/_assist/python/analysis',json={'code':'x','kind':'complete'}).status_code,403)
    def test_intellisense_proxy_and_validation(self):
        with patch.object(main.python_runner,'request',new_callable=AsyncMock) as call:
            call.return_value={'items':[{'label':'append','type':'function'}]}
            result=self.client.post('/_assist/python/analysis',json={'code':'a = []\na.app','kind':'complete','line':2,'column':5},headers=self.headers)
            self.assertEqual(result.status_code,200);self.assertEqual(call.await_args.args[1],'/analysis')
            self.assertEqual(self.client.post('/_assist/python/analysis',json={'code':'x','kind':'execute'},headers=self.headers).status_code,422)
            self.assertEqual(self.client.post('/_assist/python/analysis',json={'code':'x','kind':'complete','line':0},headers=self.headers).status_code,422)
    def test_python_proxy_validation_and_worker_failure(self):
        with patch.object(main.python_runner,'request',new_callable=AsyncMock) as call:
            call.return_value={'id':'a'*32,'state':'paused','line':1}
            result=self.client.post('/_assist/python/sessions',json={'code':'x = 1','mode':'debug','breakpoints':[1]},headers=self.headers)
            self.assertEqual(result.status_code,200);self.assertEqual(call.await_args.args[1],'/sessions')
            self.assertEqual(self.client.post('/_assist/python/sessions',json={'code':'pass','mode':'shell'},headers=self.headers).status_code,422)
            self.assertEqual(self.client.get('/_assist/python/sessions/not-a-key').status_code,404)
            self.assertEqual(self.client.post('/_assist/python/sessions/'+'a'*32+'/command',json={'action':'exec'},headers=self.headers).status_code,422)
    def test_image_question_and_thread_continuation(self):
        payload={'book':'sample','chapter':'index.html','question':'解释这张图','selection':'基函数的和为 $1$。','images':[image_url()]}
        first=self.client.post('/_assist/ask',headers=self.headers,json=payload);self.assertEqual(first.status_code,200,first.text);data=first.json()
        done=self.wait_done(data['job']);self.assertEqual(done['status'],'completed');self.assertIn('True',done['text'])
        row=main.store.conversation(data['conversation'],'reader');thread=row['thread']
        second=self.client.post('/_assist/ask',headers=self.headers,json={**payload,'images':[],'question':'再举一个例子','conversation':data['conversation']});self.assertEqual(second.status_code,200,second.text)
        self.wait_done(second.json()['job']);self.assertEqual(main.store.conversation(data['conversation'],'reader')['thread'],thread)
        history=self.client.get('/_assist/conversations/'+data['conversation']).json();self.assertEqual(len(history['messages']),4)
        image_id=history['messages'][0]['images'][0];self.assertEqual(self.client.get('/_assist/images/'+image_id).status_code,200)
        self.client.cookies.clear();self.assertEqual(self.client.get('/_assist/images/'+image_id).content,normalize_image(image_url()))
    def test_unknown_book_thread_and_extra_fields(self):
        for payload,code in [({'book':'evil','chapter':'a','question':'x'},404),({'book':'sample','chapter':'a','question':'x','conversation':'NAS-existing-thread'},404),({'book':'sample','chapter':'a','question':'x','cwd':'/'},422),({'book':'sample','chapter':'../secret','question':'x'},400)]:
            self.assertEqual(self.client.post('/_assist/ask',headers=self.headers,json=payload).status_code,code)
    def test_cancel(self):
        r=self.client.post('/_assist/ask',headers=self.headers,json={'book':'sample','chapter':'index.html','question':'慢速'}).json()
        self.assertEqual(self.client.post('/_assist/jobs/'+r['job']+'/cancel',headers=self.headers,json={}).status_code,200)
        done=self.wait_done(r['job']);self.assertEqual(done['status'],'interrupted')
    def test_assistant_markdown_cannot_inject_html(self):
        rendered=main.markdown.render('<script>alert(1)</script>\n[x](javascript:alert(1))')
        self.assertNotIn('<script>',rendered);self.assertNotIn('href="javascript:',rendered)
    def test_invalid_image_starts_no_conversation(self):
        count=main.store.db.execute('SELECT COUNT(*) FROM conversations').fetchone()[0]
        r=self.client.post('/_assist/ask',headers=self.headers,json={'book':'sample','chapter':'index.html','images':['data:image/png;base64,YWJj']})
        self.assertEqual(r.status_code,400);self.assertEqual(main.store.db.execute('SELECT COUNT(*) FROM conversations').fetchone()[0],count)

    def discussion(self,**changes):
        key=uuid.uuid4().hex;body=self.comment_body(chapter='index.html',**changes)
        result=self.client.post('/_assist/discussions/'+key,json=body,headers=self.headers)
        self.assertEqual(result.status_code,200,result.text);return key,result.json()

    def test_discussion_roundtrip_revision_images_and_trash(self):
        upload=self.client.post('/_assist/discussions/images',json={'images':[image_url()]},headers=self.headers)
        self.assertEqual(upload.status_code,200);ids=upload.json()['images']
        key,row=self.discussion(images=ids,text='**解释** $a_b$ <script>evil()</script>')
        post=row['posts'][0];self.assertEqual(post['assets'][0]['id'],ids[0]);self.assertNotIn('<script>',post['html']);self.assertIn('$a_b$',post['html'])
        url='/_assist/discussions/'+key+'/posts/'+uuid.uuid4().hex
        body={'text':'我的推导','images':[],'reply_to':key}
        reply=self.client.post(url,json=body,headers=self.headers);self.assertEqual(reply.status_code,200)
        again=self.client.post(url,json=body,headers=self.headers);self.assertEqual(again.json()['id'],reply.json()['id'])
        change={**body,'text':'修改推导','revision':1}
        self.assertEqual(self.client.post(url,json=change,headers=self.headers).status_code,200)
        self.assertEqual(self.client.post(url,json=change,headers=self.headers).status_code,409)
        state='/_assist/discussions/'+key+'/state'
        self.assertEqual(self.client.post(state,json={'revision':1,'deleted':True},headers=self.headers).status_code,200)
        self.assertEqual(self.client.post(url,json=change,headers=self.headers).status_code,409)
        restored=self.client.post(state,json={'revision':2,'deleted':False},headers=self.headers).json()
        self.assertEqual(len(restored['posts']),2);self.assertEqual(restored['posts'][0]['created'],post['created'])

    def test_typst_paper_format_persists_through_edits_and_history(self):
        key,row=self.discussion(text='= 推导\n$ sum_(i=1)^n i $',kind='typst')
        self.assertEqual(row['posts'][0]['kind'],'typst');self.assertEqual(row['posts'][0]['html'],'')
        base='/_assist/discussions/'+key+'/posts/'+key
        edited=self.client.post(base,json={'text':'$ x^2 $','revision':1},headers=self.headers)
        self.assertEqual(edited.status_code,200,edited.text);self.assertEqual(edited.json()['kind'],'typst')
        changed=self.client.post(base,json={'text':'**Markdown**','kind':'markdown','revision':2},headers=self.headers)
        self.assertEqual(changed.status_code,200);self.assertIn('<strong>',changed.json()['html'])
        old=self.client.get(base+'/versions/1').json()
        self.assertTrue(old['format_changed']);self.assertEqual(old['snapshot']['kind'],'typst')
        restored=self.client.post(base+'/restore',json={'revision':3,'target_revision':1},headers=self.headers)
        self.assertEqual(restored.status_code,200,restored.text);self.assertEqual(restored.json()['kind'],'typst')
        self.assertEqual(restored.json()['text'],row['posts'][0]['text'])

    def test_legacy_snapshot_restores_markdown_and_format_matters_for_retry(self):
        key,row=self.discussion(text='同一源码')
        base='/_assist/discussions/'+key+'/posts/'+key
        snap=main.discussions.versions.get(key,1)['snapshot'];snap.pop('kind')
        main.store.db.execute('UPDATE discussion_post_versions SET snapshot=? WHERE post=? AND revision=1',(json.dumps(snap),key));main.store.db.commit()
        retry=self.client.post(base,json={'text':'同一源码','kind':'typst'},headers=self.headers)
        self.assertEqual(retry.status_code,409)
        self.assertEqual(self.client.post(base,json={'text':'同一源码','kind':'typst','revision':1},headers=self.headers).status_code,200)
        restored=self.client.post(base+'/restore',json={'revision':2,'target_revision':1},headers=self.headers)
        self.assertEqual(restored.json()['kind'],'markdown')

    def test_paper_format_limits_and_markdown_preview_protection(self):
        body=self.comment_body(chapter='index.html',text='x',kind='html')
        url='/_assist/discussions/'+uuid.uuid4().hex
        self.assertEqual(self.client.post(url,json=body,headers=self.headers).status_code,422)
        body.update(kind='typst',text='x'*60001)
        self.assertEqual(self.client.post(url,json=body,headers=self.headers).status_code,422)
        self.assertEqual(self.client.get(url).status_code,404)
        preview='/_assist/discussions/markdown'
        data={'text':'**粗体** <script>evil()</script> $a_b$'}
        r=self.client.post(preview,json=data,headers=self.headers)
        self.assertEqual(r.status_code,200);self.assertIn('<strong>',r.json()['html']);self.assertNotIn('<script>',r.json()['html'])
        self.assertEqual(self.client.post(preview,json=data,headers={**self.headers,'Origin':'https://evil.test'}).status_code,403)

    def test_ai_tools_read_and_preserve_typst_and_can_append_typst(self):
        key,row=self.discussion(text='$ x^2 $',kind='typst')
        call=lambda name,args:asyncio.run(main.discussion_tools.call(key,key,name,args))
        read=call('read_post',{'post_id':key});self.assertIn('"kind": "typst"',read['contentItems'][0]['text'])
        call('update_post',{'post_id':key,'revision':1,'text':'$ x^3 $','reason':'修正'})
        self.assertEqual(main.discussions.post(key,key)['kind'],'typst')
        call('append_post',{'text':'= 补充\n$ x^4 $','kind':'typst'})
        self.assertEqual(main.discussions.posts(key)[-1]['kind'],'typst')

    def test_discussion_move_preserves_posts_history_and_rejects_stale_or_invalid_requests(self):
        ids=self.client.post('/_assist/discussions/images',json={'images':[image_url()]},headers=self.headers).json()['images']
        key,row=self.discussion(images=ids,text='移动时保留文字和附件')
        url='/_assist/discussions/'+key
        history=self.client.get(url+'/posts/'+key+'/versions').json()
        anchor={**row['anchor'],'block_id':'new-section','quote':'新的落点段落','index':12,'edge':'before','ratio':0,'dy':0}
        payload={'revision':1,'anchor':anchor}
        for headers in [{},{**self.headers,'Origin':'http://evil.test'}]:
            self.assertEqual(self.client.post(url+'/position',json=payload,headers=headers).status_code,403)
        self.assertEqual(self.client.post(url+'/position',json={**payload,'chapter':'elsewhere.html'},headers=self.headers).status_code,422)
        self.assertEqual(self.client.post(url+'/position',json={**payload,'anchor':{**anchor,'index':-1}},headers=self.headers).status_code,422)
        response=self.client.post(url+'/position',json=payload,headers=self.headers);self.assertEqual(response.status_code,200,response.text)
        moved=response.json();self.assertEqual(moved['revision'],2);self.assertEqual(moved['anchor'],anchor)
        for field in ['book','chapter','conversation','created','posts']:self.assertEqual(moved[field],row[field])
        self.assertEqual(self.client.get(url+'/posts/'+key+'/versions').json(),history)
        self.assertEqual(self.client.get(url).json()['anchor'],anchor)
        self.assertEqual(self.client.post(url+'/position',json=payload,headers=self.headers).status_code,409)
        self.client.post(url+'/state',json={'revision':2,'deleted':True},headers=self.headers)
        self.assertEqual(self.client.post(url+'/position',json={**payload,'revision':3},headers=self.headers).status_code,409)
        self.assertEqual(self.client.post('/_assist/discussions/'+uuid.uuid4().hex+'/position',json=payload,headers=self.headers).status_code,404)

    def test_discussion_ai_uses_reader_thread_images_and_persists_without_sse(self):
        ids=self.client.post('/_assist/discussions/images',json={'images':[image_url()]},headers=self.headers).json()['images']
        key,row=self.discussion(images=ids,text='这张图为什么这样？')
        url='/_assist/discussions/'+key+'/ask';result=self.client.post(url,json={'post':key},headers=self.headers)
        self.assertEqual(result.status_code,200,result.text);task=result.json()
        # No EventSource client: backend must still persist the reply.
        for _ in range(100):
            board=self.client.get('/_assist/discussions/'+key).json()
            if not board['active_job']:break
            time.sleep(.03)
        self.assertIsNone(board['active_job']);reply=board['posts'][-1]
        self.assertEqual(reply['role'],'assistant');self.assertEqual(reply['status'],'completed');self.assertIn('True',reply['text'])
        self.assertEqual(reply['reply_to'],key)
        thread=main.store.conversation(task['conversation'],'reader')['thread']
        second=self.client.post(url,json={'post':key,'question':'再解释一个例子'},headers=self.headers).json()
        self.wait_done(second['job']);self.assertEqual(task['conversation'],second['conversation'])
        self.assertEqual(main.store.conversation(task['conversation'],'reader')['thread'],thread)

    def test_discussion_ai_busy_cancel_and_input_validation(self):
        key,row=self.discussion(text='慢速解释')
        url='/_assist/discussions/'+key
        task=self.client.post(url+'/ask',json={'post':key},headers=self.headers).json()
        self.assertEqual(self.client.post(url+'/ask',json={'post':key},headers=self.headers).status_code,409)
        self.assertEqual(self.client.post(url+'/state',json={'deleted':True,'revision':1},headers=self.headers).status_code,409)
        self.assertEqual(self.client.post(url+'/position',json={'anchor':row['anchor'],'revision':1},headers=self.headers).status_code,409)
        self.client.post('/_assist/jobs/'+task['job']+'/cancel',json={},headers=self.headers)
        self.wait_done(task['job']);board=self.client.get(url).json()
        self.assertEqual(board['posts'][-1]['status'],'interrupted')
        self.assertEqual(self.client.post(url+'/ask',json={'post':uuid.uuid4().hex},headers=self.headers).status_code,404)
        for headers in [{},{**self.headers,'Origin':'http://evil.test'}]:
            self.assertEqual(self.client.post(url+'/ask',json={'post':key},headers=headers).status_code,403)
            self.assertEqual(self.client.post('/_assist/discussions/images',json={'images':[image_url()]},headers=headers).status_code,403)
        self.assertEqual(self.client.post(url+'/posts/'+uuid.uuid4().hex,json={'text':'x','images':['missing']},headers=self.headers).status_code,400)

    def test_note_migration_keeps_original_rows_and_is_idempotent(self):
        from app.store import Store
        from app.discussions import Discussions
        with tempfile.TemporaryDirectory() as folder:
            s=Store(Path(folder)/'test.sqlite3');key=uuid.uuid4().hex;body=self.comment_body()
            old=s.save_comment(key,'reader',body['book'],body['chapter'],body['text'],body['anchor'],None)
            s.set_comment_deleted(key,'reader',1,True);before=s.comment(key,'reader')
            repo=Discussions(s);row=repo.board(key,'reader');post=repo.post(key,key)
            self.assertTrue(row['deleted']);self.assertEqual(row['anchor'],before['anchor']);self.assertEqual(post['created'],old['created']);self.assertEqual(post['text'],old['text'])
            repo.finish(key,'编辑过的讨论','complete');repo=Discussions(s)
            self.assertEqual(repo.post(key,key)['text'],'编辑过的讨论');self.assertEqual(s.comment(key,'reader'),before)
            self.assertEqual(len(repo.posts(key)),1);s.db.close()

    def test_single_post_deletion_preserves_board_replies_assets_and_restores_by_revision(self):
        image=self.client.post('/_assist/discussions/images',json={'images':[image_url()]},headers=self.headers).json()['images'][0]
        key,row=self.discussion(text='准备删除的纸条',images=[image])
        child=uuid.uuid4().hex;base='/_assist/discussions/'+key
        added=self.client.post(base+'/posts/'+child,json={'text':'保留这条引用','reply_to':key},headers=self.headers)
        self.assertEqual(added.status_code,200)
        url=base+'/posts/'+key+'/state'
        self.assertEqual(self.client.post(url,json={'revision':1,'deleted':True}).status_code,403)
        result=self.client.post(url,json={'revision':1,'deleted':True},headers=self.headers)
        self.assertEqual(result.status_code,200,result.text)
        board=result.json();self.assertFalse(board['deleted'])
        self.assertEqual([p['id'] for p in board['posts']],[child])
        deleted=board['deleted_posts'][0];self.assertTrue(deleted['deleted'])
        self.assertEqual(deleted['assets'][0]['id'],image)
        self.assertEqual(board['posts'][0]['reply_to'],key)
        self.assertIsNone(main.discussions.post(key,key))
        with self.assertRaises(ValueError):main.discussion_tools.post(key,'sample')
        edited=self.client.post(base+'/posts/'+child,json={'text':'引用保留，仍能编辑','reply_to':key,'revision':1},headers=self.headers)
        self.assertEqual(edited.status_code,200,edited.text)
        self.assertEqual(edited.json()['reply_to'],key)
        self.assertEqual(self.client.post(url,json={'revision':1,'deleted':False},headers=self.headers).status_code,409)
        listing=self.client.get('/_assist/discussions?book=sample&chapter=index.html').json()
        brief=next(r for r in listing if r['id']==key)
        self.assertEqual(brief['count'],1);self.assertEqual(brief['preview'],'引用保留，仍能编辑')
        restored=self.client.post(url,json={'revision':deleted['revision'],'deleted':False},headers=self.headers).json()
        self.assertEqual([p['id'] for p in restored['posts']],[key,child])
        self.assertEqual(restored['deleted_posts'],[])
        self.assertEqual(restored['posts'][0]['assets'],deleted['assets'])
        self.assertEqual(restored['posts'][0]['text'],'准备删除的纸条')
        self.assertEqual(restored['posts'][0]['version_count'],3)

    def test_delete_failed_ai_entry_but_reject_running_and_wrong_board(self):
        key,_=self.discussion(text='原问题');other,_=self.discussion(text='另一个讨论板')
        reply=uuid.uuid4().hex
        main.discussions.add_post(reply,key,'assistant','失败的回复',[],key,status='failed')
        path='/_assist/discussions/'+key+'/posts/'+reply+'/state'
        wrong='/_assist/discussions/'+other+'/posts/'+reply+'/state'
        self.assertEqual(self.client.post(wrong,json={'revision':1,'deleted':True},headers=self.headers).status_code,404)
        board=self.client.post(path,json={'revision':1,'deleted':True},headers=self.headers).json()
        self.assertEqual([p['id'] for p in board['posts']],[key])
        self.assertEqual(board['deleted_posts'][0]['status'],'failed')
        running=uuid.uuid4().hex
        main.discussions.add_post(running,key,'assistant','',[],key,status='running')
        response=self.client.post('/_assist/discussions/'+key+'/posts/'+running+'/state',json={'revision':1,'deleted':True},headers=self.headers)
        self.assertEqual(response.status_code,409);self.assertIn('停止',response.json()['detail'])
        main.discussions.finish(running,'已停止','interrupted')

    def test_wolfram_tool_is_available_in_normal_ai_and_discussion_replies(self):
        with patch.dict(os.environ,{'WOLFRAM_RUNNER_URL':'http://wolfram.test'}),patch.object(main.wolfram,'tool',new_callable=AsyncMock) as compute:
            compute.return_value={'success':True,'contentItems':[{'type':'inputText','text':'-Cos[x]'}]}
            task=self.client.post('/_assist/ask',json={'book':'sample','chapter':'index.html','question':'Wolfram联调'},headers=self.headers).json()
            self.assertIn('True',self.wait_done(task['job'])['text']);self.assertIsNone(compute.call_args.kwargs['board'])
            key,row=self.discussion(text='Wolfram联调')
            task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json()
            self.assertIn('True',self.wait_done(task['job'])['text']);self.assertEqual(compute.call_args.kwargs['board'],key)
            self.assertEqual(compute.await_count,2)

    def test_final_delivery_gate_rejects_visual_promises_without_verified_attachment(self):
        key,_=self.discussion(text='普通问题')
        task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key,'visual_expected':True},headers=self.headers).json()
        done=self.wait_done(task['job']);self.assertEqual(done['status'],'failed');self.assertIn('交付检查未通过',done['text'])
        self.assertEqual(self.client.get('/_assist/discussions/'+key).json()['posts'][-1]['status'],'failed')

    def test_tool_failure_is_reported_to_reader_and_preserves_source_even_if_model_finishes(self):
        key,_=self.discussion(text='工具联调：生成一个交互图')
        with patch.object(main.artifacts.renderer,'request',new_callable=AsyncMock,side_effect=ValueError('CSP blocked script')):
            task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json();done=self.wait_done(task['job'])
        self.assertEqual(done['status'],'failed');tool=next(d for e,d in main.jobs[task['job']].events if e=='tool')
        self.assertFalse(tool['success']);self.assertIn('CSP',tool['detail']);self.assertTrue(tool['attempt_id'])
        record=self.client.get('/_assist/discussions/'+key+'/visual-attempts/'+tool['attempt_id']).json()
        self.assertEqual(record['args']['source'],'<canvas></canvas>')

    def test_dynamic_tool_publishes_to_bound_reply_and_keeps_assets_when_editing(self):
        key,row=self.discussion(text='工具联调：生成一个交互图')
        with patch.object(main.artifacts.renderer,'request',new_callable=AsyncMock) as renderer:
            renderer.return_value=rendered_image()
            task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json()
            done=self.wait_done(task['job']);self.assertIn('True',done['text']);self.assertEqual(renderer.await_count,1)
        row=self.client.get('/_assist/discussions/'+key).json();post=row['posts'][-1]
        self.assertEqual(len(post['assets']),1);asset=post['assets'][0];self.assertEqual(asset['type'],'artifact')
        meta=self.client.get('/_assist/artifacts/'+asset['id']).json();self.assertEqual(meta['board'],key);self.assertEqual(meta['post'],post['id'])
        self.assertEqual(meta['source'],'<canvas></canvas>');self.assertNotIn('path',meta)
        file=self.client.get('/_assist/artifacts/'+asset['id']+'/file',headers={'Range':'bytes=0-7'});self.assertEqual(file.status_code,206);self.assertEqual(file.content,b'\x89PNG\r\n\x1a\n')
        edited=self.client.post('/_assist/discussions/'+key+'/posts/'+post['id'],json={'text':'修改说明','images':[],'reply_to':key,'revision':post['revision']},headers=self.headers)
        self.assertEqual(edited.status_code,200);self.assertEqual(edited.json()['assets'],post['assets'])

    def test_visual_revision_is_immutable_and_preview_is_sandboxed(self):
        key,row=self.discussion(text='图片附件')
        png=base64.b64decode(image_url().split(',')[1]);r=self.client.post('/_assist/discussions/'+key+'/posts/'+key+'/media?title=Test',content=png,headers={**self.headers,'Content-Type':'image/png'})
        self.assertEqual(r.status_code,200,r.text);old=r.json();post=self.client.get('/_assist/discussions/'+key).json()['posts'][0]
        body={'title':'新图','format':'interactive','source':'<h1>新图</h1><script>console.log(1)</script>','post_revision':post['revision']}
        with patch.object(main.artifacts.renderer,'request',new_callable=AsyncMock) as renderer:
            renderer.return_value=rendered_image()
            new=self.client.post('/_assist/artifacts/'+old['id']+'/revise',json=body,headers=self.headers)
            self.assertEqual(new.status_code,200,new.text);self.assertEqual(new.json()['previous'],old['id'])
            self.assertEqual(self.client.post('/_assist/artifacts/'+old['id']+'/revise',json=body,headers=self.headers).status_code,409)
        preview=self.client.get('/_assist/artifacts/'+new.json()['id']+'/preview')
        self.assertIn('sandbox allow-scripts',preview.headers['content-security-policy']);self.assertIn("connect-src 'none'",preview.headers['content-security-policy']);self.assertNotIn('allow-same-origin',preview.headers['content-security-policy'])
        self.assertEqual(self.client.get('/_assist/artifacts/'+old['id']+'/file').content,png)
        self.assertEqual(self.client.post('/_assist/artifact-preview',json={k:v for k,v in body.items() if k!='post_revision'}).status_code,403)
        self.assertEqual(self.client.get('/_assist/visual-libs/three.module.js').headers['access-control-allow-origin'],'*')
        self.assertEqual(self.client.get('/_assist/visual-libs/%2e%2e/%2e%2e/main.py').status_code,404)

    def test_context_tools_read_full_post_update_and_append_via_real_protocol(self):
        key,row=self.discussion(text='上下文接口联调：'+('长纸条资料。'*600)+'完整纸条末尾')
        task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json()
        done=self.wait_done(task['job']);self.assertIn('接口联调成功',done['text'])
        board=self.client.get('/_assist/discussions/'+key).json();target=board['posts'][0]
        self.assertTrue(target['text'].endswith('AI 修正已写回。'));self.assertEqual(target['role'],'user')
        self.assertEqual(target['last_edit']['actor'],'assistant');self.assertEqual(target['version_count'],2)
        self.assertTrue(any(p['text'].startswith('独立总结') for p in board['posts']))
        names=[d['name'] for e,d in main.jobs[task['job']].events if e=='tool' and d['success']]
        self.assertEqual(names,['read_section','read_post','update_post','append_post'])

    def test_post_versions_conflict_restore_and_attachment_integrity(self):
        key,row=self.discussion(text='原文 <script>不可执行</script>')
        png=base64.b64decode(image_url().split(',')[1])
        artifact=asyncio.run(main.artifacts.upload(key,key,'测试图片',png,'image/png'))
        p=main.discussions.post(key,key);old_revision=p['revision']
        updated=asyncio.run(main.discussion_tools.call(key,key,'update_post',{'post_id':key,'revision':old_revision,'text':'AI 修改后的纸条','reason':'修正理解'}))
        with self.assertRaises(ValueError):asyncio.run(main.discussion_tools.call(key,key,'update_post',{'post_id':key,'revision':old_revision,'text':'过期更新','reason':'冲突'}))
        base='/_assist/discussions/'+key+'/posts/'+key
        history=self.client.get(base+'/versions').json();self.assertEqual(len(history['versions']),3)
        detail=self.client.get(base+'/versions/'+str(old_revision)).json();self.assertIn('+AI 修改后的纸条',detail['diff']);self.assertIn('<script>',detail['snapshot']['text'])
        current=main.discussions.post(key,key)
        self.assertEqual(self.client.post(base+'/restore',json={'revision':current['revision'],'target_revision':old_revision}).status_code,403)
        restored=self.client.post(base+'/restore',headers=self.headers,json={'revision':current['revision'],'target_revision':old_revision}).json()
        self.assertEqual(restored['text'],row['posts'][0]['text']);self.assertEqual(restored['assets'][0]['id'],artifact['id']);self.assertEqual(restored['role'],'user')
        self.assertGreater(restored['revision'],current['revision']);self.assertEqual(restored['version_count'],4)
        self.assertEqual(self.client.get('/_assist/artifacts/'+artifact['id']+'/file').content,png)

    def test_context_tools_scope_pagination_and_thread_upgrade(self):
        key,row=self.discussion(text='当前板')
        other,second=self.discussion(text='其他板'+('更多资料'*1000))
        call=lambda name,args:asyncio.run(main.discussion_tools.call(key,key,name,args))
        result=call('read_post',{'post_id':other,'limit':15});page=json.loads(result['contentItems'][0]['text'])
        self.assertEqual(len(page['text']),15);self.assertEqual(page['next_offset'],15)
        with self.assertRaises(ValueError):call('update_post',{'post_id':other,'revision':1,'text':'不得修改另一块板','reason':'测试'})
        for name,args in [('read_discussion',{'board_id':'0'*32}),('read_post',{'post_id':'0'*32}),('read_attachment',{'attachment_id':'0'*32})]:
            with self.assertRaises(ValueError):call(name,args)
        task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json();self.wait_done(task['job'])
        conversation=task['conversation'];old_thread=main.store.conversation(conversation,'reader')['thread']
        main.store.db.execute("UPDATE discussion_tool_threads SET tools_version='media-v1' WHERE conversation=?",(conversation,));main.store.db.commit()
        task=self.client.post('/_assist/discussions/'+key+'/ask',json={'post':key},headers=self.headers).json();self.wait_done(task['job'])
        new_thread=main.store.conversation(conversation,'reader')['thread'];self.assertNotEqual(old_thread,new_thread)
        self.assertTrue(main.artifacts.tool_thread(conversation,new_thread))

    def test_update_visual_creates_version_and_restoring_restores_old_attachment(self):
        key,row=self.discussion(text='可视化修订')
        png=base64.b64decode(image_url().split(',')[1]);old=asyncio.run(main.artifacts.upload(key,key,'图',png,'image/png'))
        revision=main.discussions.post(key,key)['revision']
        with patch.object(main.artifacts.renderer,'request',new_callable=AsyncMock) as renderer:
            renderer.return_value=rendered_image()
            r=asyncio.run(main.discussion_tools.call(key,key,'update_visual',{'artifact_id':old['id'],'post_revision':revision,'title':'新图','format':'interactive','source':'<p>new</p>','reason':'补充图形说明'}))
        new=json.loads(r['contentItems'][0]['text'])['artifact'];self.assertEqual(new['previous'],old['id'])
        current=main.discussions.post(key,key)
        restored=self.client.post('/_assist/discussions/'+key+'/posts/'+key+'/restore',headers=self.headers,json={'revision':current['revision'],'target_revision':revision}).json()
        self.assertEqual(restored['assets'][0]['id'],old['id']);self.assertEqual(self.client.get('/_assist/artifacts/'+new['id']).json()['source'],'<p>new</p>')

    def test_external_gateway_search_root_mapping_and_resource_policy(self):
        from tests.test_external_books import BOOK,HTML as EXTERNAL_HTML
        seen=[]
        async def fetch(request):
            seen.append(request.url.path)
            return httpx.Response(200,text='body{}' if request.url.path.endswith('.css') else EXTERNAL_HTML,headers={'content-type':'text/css' if request.url.path.endswith('.css') else 'text/html'})
        with patch.dict(main.BOOKS,{'external':BOOK}),patch.object(main,'http',httpx.AsyncClient(transport=httpx.MockTransport(fetch))):
            page=self.client.get('/b/external/');self.assertEqual(page.status_code,200);self.assertEqual(seen[0],'/')
            self.assertIn('form-action',page.headers['content-security-policy']);self.assertNotIn('assets/bundle.js',page.text)
            self.assertIn('sandbox',self.client.get('/b/external/assets/main.css').headers['content-security-policy'])
            result=self.client.get('/_assist/book-search',params={'book':'external','q':'目标正文'});self.assertEqual(result.status_code,200,result.text);self.assertTrue(result.json()['matches'])
            self.assertEqual(self.client.get('/_assist/book-search',params={'book':'external','q':'x'*201}).status_code,422)
            self.assertEqual(self.client.get('/_assist/book-search',params={'book':'unknown','q':'x'}).status_code,404)

    def test_tool_media_import_rejects_private_networks_and_read_is_board_scoped(self):
        from app.artifacts import ImportMedia
        key,row=self.discussion(text='公开媒体')
        for url in ['http://127.0.0.1/secret','http://10.0.0.1:9540/','file:///etc/passwd','http://user:password@example.com/a.png']:
            with self.assertRaises(ValueError):asyncio.run(main.artifacts.import_url(key,key,ImportMedia(title='x',url=url)))
        png=base64.b64decode(image_url().split(',')[1]);asset=asyncio.run(main.artifacts.upload(key,key,'x',png,'image/png'))
        with self.assertRaises(ValueError):asyncio.run(main.artifacts.tool('wrong-board',key,'read_visual',{'artifact_id':asset['id']}))

if __name__=='__main__':unittest.main()
