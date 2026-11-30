import json, tempfile, unittest
from pathlib import Path
from bs4 import BeautifulSoup
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.math_board import parse_graph, graph_html, install_math_board
from app.discussion_formats import validate_format
from app.notebooks import Cell, Document, GRADE_INSTRUCTIONS
from app.discussion_tools import TOOLS
from app.artifacts import compile_html

class MathBoardTests(unittest.TestCase):
    def test_state_and_source_round_trip_in_both_formats(self):
        text=json.dumps({'version':1,'code':"board.create('point',[0,1],{id:'A'});",'state':{'bbox':[-5,5,5,-5],'points':{'A':[2,3]},'sliders':{'a':1.5}}})
        self.assertEqual(validate_format(text,'jsxgraph'),'jsxgraph')
        cell=Cell(id='a'*32,kind='jsxgraph',source=text)
        self.assertEqual(parse_graph(cell.model_dump()['source'])['state']['points']['A'],[2,3])
        self.assertIn('state',GRADE_INSTRUCTIONS)
        for name in ('append_post','update_post'):
            tool=next(t for t in TOOLS if t['name']==name)
            self.assertIn('jsxgraph',tool['description'])
            self.assertIn('jsxgraph',json.dumps(tool['inputSchema']))

    def test_state_rejects_invalid_bounds_infinities_and_prototype_keys(self):
        for state in ({'points':{'A':[float('inf'),0]}},{'bbox':[0,0,0,0]},{'points':{'__proto__':[0,0]}},{'url':'http://evil.test'},{'sliders':{'a':True}}):
            with self.assertRaises(ValueError):parse_graph(json.dumps({'version':1,'code':'','state':state}))

    def test_preview_is_compilation_only_and_uses_local_library_and_restrictive_csp(self):
        app=FastAPI();seen=[];install_math_board(app,lambda r:seen.append(r.headers.get('X-Book-Assistant')))
        response=TestClient(app).post('/_assist/math-board/preview',json={'text':'while(false){}','token':'f'*32},headers={'X-Book-Assistant':'1'})
        self.assertEqual(response.status_code,200);self.assertEqual(seen,['1'])
        soup=BeautifulSoup(response.json()['html'],'html.parser')
        scripts=soup.select('script[src]');self.assertEqual(len(scripts),1)
        self.assertEqual(scripts[0]['src'],'http://testserver/_assist/visual-libs/jsxgraph-1.13.3.js')
        csp=soup.select_one('meta[http-equiv]')['content'];self.assertIn("connect-src 'none'",csp);self.assertNotIn('unsafe-eval',csp)
        self.assertIn('while(false){}',str(soup));self.assertIn('book-math-board',str(soup))

    def test_script_closing_tags_cannot_inject_frame_markup(self):
        source=graph_html('const text="</script><img src=x>";','http://reader.test','a'*32)
        soup=BeautifulSoup(source,'html.parser');self.assertIsNone(soup.find('img'))
        self.assertIn('<\\/script>',source)

    def test_existing_visuals_only_load_jsxgraph_when_used(self):
        self.assertNotIn('jsxgraph-1.13.3',compile_html('<p>plain</p>'))
        self.assertIn('jsxgraph-1.13.3',compile_html('<script>JXG.JSXGraph.initBoard("b",{});</script>'))

    def test_discussion_graph_versions_preserve_state_and_reject_stale_edits(self):
        from app.store import Store
        from app.discussions import Discussions
        with tempfile.TemporaryDirectory() as folder:
            store=Store(Path(folder)/'test.db');repo=Discussions(store)
            first=repo.add_post('a'*32,'b'*32,'user',json.dumps({'version':1,'code':'','state':{}}),[],kind='jsxgraph')
            changed=json.dumps({'version':1,'code':'','state':{'sliders':{'a':2}}})
            second=repo.versions.change(first['id'],'b'*32,1,text=changed,kind='jsxgraph')
            self.assertEqual(second['revision'],2)
            with self.assertRaises(ValueError):repo.versions.change(first['id'],'b'*32,1,text='new')
            old=repo.db.execute('SELECT snapshot FROM discussion_post_versions WHERE post=? AND revision=1',(first['id'],)).fetchone()[0]
            self.assertEqual(json.loads(json.loads(old)['text'])['state'],{})
            store.db.close()

if __name__=='__main__':unittest.main()
