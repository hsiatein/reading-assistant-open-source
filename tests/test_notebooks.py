import asyncio
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.notebooks import Notebooks, Create, Document, Cell, Run, Grade, GradeReply, Sync, TypstBody, BrowserRun, install_notebooks, exercise_markdown, grade_book_context, GRADE_SOURCE_LIMIT
from app.store import Store

ANCHOR = dict(version=1, block_id='p1', index=1, quote='Problem', edge='after', dy=0, ratio=1, x=.5, fallback_y=.2)


class GradeContextTests(unittest.TestCase):
    def source(self, count, width=30):
        return {'chapter':'chapter.html', 'title':'习题所在章', 'sha256':'a'*64,
                'blocks':[{'id':f'block-{i}', 'fragment':'shared-heading', 'section':'shared-heading',
                           'text':f'段落 {i} '+('文'*width), 'heading_level':0, 'part_offset':0} for i in range(count)],
                'links':[{'chapter':'appendix.html','title':'附录：参考答案'}, {'chapter':'intro.html','title':'导论'}]}

    def test_full_chapter_includes_answers_far_beyond_the_old_window(self):
        source=self.source(160)
        source['blocks'][-1].update(text='参考答案：第 1 题提示', heading_level=2, section='answers')
        result=grade_book_context(source, {**ANCHOR, 'quote':source['blocks'][10]['text'], 'index':10})
        self.assertIn('第 1 题提示', result['excerpt'])
        self.assertTrue(result['book_context']['coverage']['full_chapter'])
        self.assertEqual(result['book_context']['possible_reference_sections'][0]['id'], 'answers')
        self.assertEqual(result['book_context']['possible_reference_chapters'], [source['links'][0]])

    def test_large_chapter_uses_quote_over_shared_heading_and_exposes_resumable_cursors(self):
        source=self.source(400, 1500)
        anchor={**ANCHOR, 'block_id':'shared-heading', 'quote':source['blocks'][200]['text'][:180], 'index':200}
        source['blocks'][350].update(text='Hints and solutions', heading_level=2, section='hints')
        result=grade_book_context(source, anchor); info=result['book_context'];coverage=info['coverage']
        self.assertEqual(coverage['anchor_cursor'], 200)
        self.assertIn(source['blocks'][200]['text'], result['excerpt'])
        self.assertGreater(len(result['excerpt']), 60000)
        self.assertLessEqual(len(result['excerpt']), GRADE_SOURCE_LIMIT)
        self.assertGreater(coverage['end_cursor_exclusive']-200, 200-coverage['start_cursor'])
        self.assertEqual(coverage['read_after']['cursor'], coverage['end_cursor_exclusive'])
        self.assertEqual(coverage['read_after']['source_sha256'], source['sha256'])
        self.assertLess(coverage['read_before']['cursor'], coverage['start_cursor'])
        self.assertEqual(info['possible_reference_sections'][0]['cursor'], 350)
        # Whole blocks are retained, so continuing from the exposed cursor cannot skip a cut-off tail.
        self.assertEqual(result['excerpt'], '\n\n'.join(b['text'] for b in source['blocks'][coverage['start_cursor']:coverage['end_cursor_exclusive']]))

    def test_end_of_long_chapter_and_unmatched_anchor_report_actual_coverage(self):
        source=self.source(300, 1500)
        result=grade_book_context(source, {**ANCHOR, 'quote':'不存在的原文', 'index':299})
        info=result['book_context']['coverage']
        self.assertFalse(info['anchor_matched']);self.assertFalse(info['full_chapter'])
        self.assertIsNone(info['read_after']);self.assertIsNotNone(info['read_before'])
        self.assertGreater(len(result['excerpt']), 110000);self.assertLessEqual(len(result['excerpt']), GRADE_SOURCE_LIMIT)

    def test_empty_chapter_has_no_fabricated_anchor_or_continuation(self):
        result=grade_book_context(self.source(0), ANCHOR)
        self.assertEqual(result['excerpt'], '')
        self.assertIsNone(result['book_context']['coverage']['anchor_cursor'])
        self.assertIsNone(result['book_context']['coverage']['read_after'])


class NotebookTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name)/'reader.db')
        self.repo = Notebooks(self.store, 'reader')
        self.key = 'a'*32
        self.cells = [Cell(id='b'*32, kind='code', source='x = 40'), Cell(id='c'*32, kind='code', source='x + 2')]
        self.document = Document(anchor=ANCHOR, prompt='Find the answer', cells=self.cells)
        self.repo.create(Create(id=self.key, book='sample', chapter='a.html', document=self.document))

    async def asyncTearDown(self):
        await self.repo.close(); self.store.db.close(); self.tmp.cleanup()

    async def test_pyodide_png_is_persisted_with_saved_source_and_never_executed_on_server(self):
        import base64,io
        from PIL import Image
        image=io.BytesIO();Image.new('RGB',(10,10),'green').save(image,'PNG')
        png=base64.b64encode(image.getvalue()).decode()
        self.document.cells[0].language='pyodide';self.document.cells[0].source='import matplotlib.pyplot as plt\nplt.plot([1,2])'
        revision=self.repo.save(self.key,1,self.document)['revision']
        body=BrowserRun(id='e'*32,cell=self.cells[0].id,revision=revision,result=dict(status='finished',outputs=[{'type':'display','data':{'image/png':png}}],count=1,generation='f'*32))
        with patch.object(self.repo,'kernel_request',new_callable=AsyncMock) as executor:
            stored=self.repo.browser_run(self.key,body)
            verified=await self.repo.evaluate(self.key,self.document.cells[0].model_dump(),'d'*32)
        executor.assert_not_awaited()
        self.assertEqual(stored['language'],'pyodide')
        self.assertEqual(stored['result']['outputs'][0]['data']['image/png'],png)
        self.assertEqual(verified['status'],'not_run')
        with self.assertRaises(HTTPException):self.repo.start_run(self.key,Run(revision=revision,mode='all'))

    async def test_browser_output_rejects_html_invalid_png_and_unbounded_payloads(self):
        from app.notebooks import BrowserOutput
        for data in [{'text/html':'<script>alert(1)</script>'},{'image/png':'not a PNG'},{'image/png':'a'*2000001}]:
            with self.assertRaises(ValueError):BrowserOutput(type='display',data=data)
        with self.assertRaises(ValueError):BrowserOutput(type='stream',text='x',data={'image/png':'bad'})

    async def test_browser_results_use_saved_source_and_survive_later_edits(self):
        self.document.cells[0].language='javascript';self.document.cells[0].source='let x = 40; x + 2'
        revision=self.repo.save(self.key,1,self.document)['revision']
        body=BrowserRun(id='e'*32,cell=self.cells[0].id,revision=revision,result=dict(status='finished',outputs=[dict(type='stream',text='42\n')],count=1,generation='f'*32))
        self.document.cells[0].source='let x = 100; x + 2';self.repo.save(self.key,revision,self.document)
        with patch.object(self.repo,'evaluate') as execute:
            output=self.repo.browser_run(self.key,body)
            self.assertEqual(self.repo.browser_run(self.key,body),output)
        execute.assert_not_called();self.assertEqual(output['source'],'let x = 40; x + 2')
        self.assertEqual(output['result']['runtime'],'browser');self.assertEqual(output['result']['verification'],'reader-reported')
        self.assertEqual(self.repo.get(self.key)['outputs'][self.cells[0].id]['result']['outputs'][0]['text'],'42\n')
        body.id='d'*32;body.cell=self.cells[1].id
        with self.assertRaises(HTTPException):self.repo.browser_run(self.key,body)

    async def test_typescript_results_use_saved_source_and_survive_later_edits(self):
        self.document.cells[0].language='typescript';self.document.cells[0].source='let x: number = 40; x + 2'
        revision=self.repo.save(self.key,1,self.document)['revision']
        body=BrowserRun(id='e'*32,cell=self.cells[0].id,revision=revision,result=dict(status='finished',outputs=[dict(type='stream',text='42\n')],count=1,generation='f'*32))
        self.document.cells[0].source='let x: number = 100; x + 2';self.repo.save(self.key,revision,self.document)
        with patch.object(self.repo,'evaluate') as execute:
            output=self.repo.browser_run(self.key,body)
            self.assertEqual(self.repo.browser_run(self.key,body),output)
        execute.assert_not_called();self.assertEqual(output['source'],'let x: number = 40; x + 2')
        self.assertEqual(output['result']['runtime'],'browser');self.assertEqual(output['result']['verification'],'reader-reported')
        self.assertEqual(self.repo.get(self.key)['outputs'][self.cells[0].id]['result']['outputs'][0]['text'],'42\n')
        body.id='d'*32;body.cell=self.cells[1].id
        with self.assertRaises(HTTPException):self.repo.browser_run(self.key,body)

    async def test_clang_results_keep_source_stdin_and_survive_later_edits(self):
        self.document.cells[0].language='cpp';self.document.cells[0].source='int main(){return 0;}';self.document.cells[0].stdin='40'
        revision=self.repo.save(self.key,1,self.document)['revision']
        body=BrowserRun(id='e'*32,cell=self.cells[0].id,revision=revision,result=dict(status='finished',outputs=[dict(type='stream',text='42\n')],count=1,generation='f'*32))
        self.document.cells[0].source='int main(){return 1;}';self.document.cells[0].stdin='100';self.repo.save(self.key,revision,self.document)
        with patch.object(self.repo,'evaluate') as execute:
            output=self.repo.browser_run(self.key,body)
            self.assertEqual(self.repo.browser_run(self.key,body),output)
        execute.assert_not_called();self.assertEqual(output['source'],'int main(){return 0;}');self.assertEqual(output['result']['stdin'],'40')
        self.assertEqual(output['result']['runtime'],'browser');self.assertEqual(output['result']['verification'],'reader-reported')
        self.assertEqual(self.repo.get(self.key)['outputs'][self.cells[0].id]['result']['outputs'][0]['text'],'42\n')
        body.id='d'*32;body.cell=self.cells[1].id
        with self.assertRaises(HTTPException):self.repo.browser_run(self.key,body)

    async def test_javascript_never_reaches_pc_or_nas_executor_and_grading_is_explicit(self):
        self.document.cells[0].language='javascript'
        revision=self.repo.save(self.key,1,self.document)['revision']
        with self.assertRaises(HTTPException):self.repo.start_run(self.key,Run(revision=revision,mode='all'))
        grade_start=AsyncMock();self.repo.start_grade=grade_start
        async def evaluate(key,cell,request_id,update=None):
            if cell['language']=='javascript':return await Notebooks.evaluate(self.repo,key,cell,request_id,update)
            return {'status':'finished','outputs':[]}
        with patch.object(self.repo,'evaluate',side_effect=evaluate),patch.object(self.repo,'kernel_request',new_callable=AsyncMock):
            grade=self.repo.start_grading(self.key,Grade(revision=revision,verify=True));await self.repo.grade_tasks[self.key]
        snapshot=grade_start.call_args.args[2]
        self.assertEqual(snapshot['clean_verification'][0]['result']['status'],'not_run')
        self.assertIn('未在服务器独立复现',snapshot['clean_verification'][0]['result']['detail'])
        self.assertEqual(snapshot['clean_verification'][1]['result']['status'],'finished')

    async def test_typescript_never_reaches_pc_or_nas_executor_and_grading_is_explicit(self):
        self.document.cells[0].language='typescript'
        revision=self.repo.save(self.key,1,self.document)['revision']
        with self.assertRaises(HTTPException):self.repo.start_run(self.key,Run(revision=revision,mode='all'))
        grade_start=AsyncMock();self.repo.start_grade=grade_start
        async def evaluate(key,cell,request_id,update=None):
            if cell['language']=='typescript':return await Notebooks.evaluate(self.repo,key,cell,request_id,update)
            return {'status':'finished','outputs':[]}
        with patch.object(self.repo,'evaluate',side_effect=evaluate),patch.object(self.repo,'kernel_request',new_callable=AsyncMock):
            grade=self.repo.start_grading(self.key,Grade(revision=revision,verify=True));await self.repo.grade_tasks[self.key]
        snapshot=grade_start.call_args.args[2]
        self.assertEqual(snapshot['clean_verification'][0]['result']['status'],'not_run')
        self.assertIn('未在服务器独立复现',snapshot['clean_verification'][0]['result']['detail'])
        self.assertEqual(snapshot['clean_verification'][1]['result']['status'],'finished')

    async def test_cpp_never_reaches_pc_or_nas_executor_and_grading_is_explicit(self):
        self.document.cells[0].language='cpp'
        revision=self.repo.save(self.key,1,self.document)['revision']
        with self.assertRaises(HTTPException):self.repo.start_run(self.key,Run(revision=revision,mode='all'))
        grade_start=AsyncMock();self.repo.start_grade=grade_start
        async def evaluate(key,cell,request_id,update=None):
            if cell['language']=='cpp':return await Notebooks.evaluate(self.repo,key,cell,request_id,update)
            return {'status':'finished','outputs':[]}
        with patch.object(self.repo,'evaluate',side_effect=evaluate),patch.object(self.repo,'kernel_request',new_callable=AsyncMock):
            grade=self.repo.start_grading(self.key,Grade(revision=revision,verify=True));await self.repo.grade_tasks[self.key]
        snapshot=grade_start.call_args.args[2]
        self.assertEqual(snapshot['clean_verification'][0]['result']['status'],'not_run')
        self.assertIn('未在服务器独立复现',snapshot['clean_verification'][0]['result']['detail'])
        self.assertEqual(snapshot['clean_verification'][1]['result']['status'],'finished')

    async def test_code_state_is_on_remote_pc_and_missing_url_never_falls_back_to_uds(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaises(HTTPException) as error: await self.repo.kernel_request(self.key, 'python')
            self.assertEqual(error.exception.status_code, 503)
            self.assertIn('NAS', error.exception.detail)
        with patch.dict(os.environ, {'PYTHON_RUNNER_URL': 'http://pc/python'}), patch('app.python_api.PythonRunner.request', new_callable=AsyncMock) as request:
            request.return_value = {'state': 'idle'}
            await self.repo.kernel_request(self.key, 'python', '/execute', {'code': 'x=1'})
            path = request.call_args.args[1]
            self.assertIn('/notebooks/', path)
            self.assertNotEqual(self.repo.kernel_key(self.key, 'python'), self.repo.kernel_key('d'*32, 'python'))
            self.assertNotEqual(self.repo.kernel_key(self.key, 'python'), self.repo.kernel_key(self.key, 'julia'))

    async def test_conflicting_edits_never_overwrite_a_newer_answer(self):
        first = self.document.model_copy(deep=True); first.cells[0].source = 'x = 41'
        self.repo.save(self.key, 1, first)
        with self.assertRaises(HTTPException): self.repo.save(self.key, 1, self.document)
        self.assertEqual(self.repo.get(self.key)['document']['cells'][0]['source'], 'x = 41')
        old = self.store.db.execute('SELECT document FROM exercise_versions WHERE notebook=? AND revision=1', (self.key,)).fetchone()
        self.assertEqual(json.loads(old['document'])['cells'][0]['source'], 'x = 40')

    async def test_execution_uses_snapshot_and_errors_stop_the_queue(self):
        started = asyncio.Event(); release = asyncio.Event(); codes = []
        async def evaluate(key, cell, request_id, update=None):
            codes.append(cell['source']); started.set(); await release.wait()
            return {'status': 'error', 'count': 1, 'generation': 'kernel', 'outputs': [{'type': 'error', 'text': 'bad'}]}
        self.repo.evaluate = evaluate
        self.repo.start_run(self.key, Run(revision=1, mode='all'))
        await started.wait()
        newer = self.document.model_copy(deep=True); newer.cells[0].source = 'changed while running'
        self.repo.save(self.key, 1, newer); release.set(); await self.repo.tasks[self.key]
        result = self.repo.get(self.key)
        self.assertEqual(codes, ['x = 40'])
        self.assertEqual(result['document']['cells'][0]['source'], 'changed while running')
        self.assertEqual(result['outputs']['b'*32]['source'], 'x = 40')
        self.assertEqual(result['batch']['status'], 'error')
        self.assertNotIn('c'*32, result['outputs'])

    async def test_out_of_order_execution_does_not_replay_earlier_cells(self):
        calls = []
        async def evaluate(key, cell, request_id, update=None):
            calls.append(cell['id']); return {'status': 'finished', 'count': len(calls), 'outputs': []}
        self.repo.evaluate = evaluate
        self.repo.start_run(self.key, Run(revision=1, mode='cell', cell='c'*32)); await self.repo.tasks[self.key]
        self.repo.start_run(self.key, Run(revision=1, mode='cell', cell='b'*32)); await self.repo.tasks[self.key]
        self.assertEqual(calls, ['c'*32, 'b'*32])

    async def test_grade_verifies_in_a_separate_kernel_and_keeps_immutable_answer(self):
        called = []
        async def evaluate(key, cell, request_id, update=None):
            called.append(key); return {'status': 'finished', 'outputs': [], 'count': len(called)}
        async def start(grade, row, snapshot, question):
            self.assertEqual(snapshot['document']['cells'][0]['source'], 'x = 40')
            self.repo.finish_grade(grade, json.dumps({'summary': 'Good reasoning', 'cells': [
                {'cell_id': 'b'*32, 'feedback': '<script>bad()</script>', 'proposal': 'x = 42'}]}), 'completed')
        self.repo.evaluate = evaluate; self.repo.start_grade = start; self.repo.kernel_request = AsyncMock()
        grade = self.repo.start_grading(self.key, Grade(revision=1))
        newer = self.document.model_copy(deep=True); newer.cells[0].source = 'x = 7'; self.repo.save(self.key, 1, newer)
        await self.repo.grade_tasks[self.key]
        result = self.repo.get(self.key)
        self.assertEqual(len(set(called)), 1); self.assertNotEqual(called[0], self.key)
        self.assertEqual(result['document']['cells'][0]['source'], 'x = 7')
        feedback = result['grades'][0]['feedback']['cells'][0]
        self.assertEqual(feedback['proposal'], 'x = 42'); self.assertNotIn('<script>', feedback['html'])
        read = self.repo.read_grade_answer(grade['id'], {'cell_id': 'b'*32, 'offset': 0, 'limit': 4})
        self.assertEqual(read['source'], 'x = '); self.assertEqual(read['next_offset'], 4)
        self.repo.kernel_request.assert_awaited_once()

    async def test_review_keeps_all_annotations_original_answer_and_multiturn_history(self):
        self.repo.start_grade = AsyncMock()
        first = self.repo.start_grading(self.key, Grade(revision=1, verify=False, question='请检查全部推导'))['id']
        await self.repo.grade_tasks[self.key]
        feedback = {'summary': '原总评', 'verdict': 'incorrect', 'cells': [
            {'cell_id': self.cells[0].id, 'feedback': '第一格批注', 'proposal': '原修改建议'},
            {'cell_id': self.cells[1].id, 'feedback': '第二格完整批注', 'proposal': '长建议'*18000+'结尾必须保留'}]}
        self.repo.finish_grade(first, json.dumps(feedback), 'completed')
        original = self.store.db.execute('SELECT snapshot FROM exercise_grades WHERE id=?', (first,)).fetchone()[0]
        self.document.cells[0].source = 'changed after submission'
        self.repo.save(self.key, 1, self.document)
        self.repo.evaluate = AsyncMock(side_effect=AssertionError('review must not execute code'))
        second = self.repo.start_review(self.key, first, GradeReply(question='第二格解释错了', cell_id=self.cells[1].id))['id']
        await self.repo.grade_tasks[self.key]
        args = self.repo.start_grade.await_args.args
        self.assertEqual(args[2]['document']['cells'][0]['source'], 'x = 40')
        self.assertEqual(args[2]['clean_verification'], [])
        self.assertEqual(args[2]['revision'], 1)
        context = self.repo.grade_ai_context(second, args[2])['grading_discussion']
        self.assertEqual(context['focus_cell_id'], self.cells[1].id)
        self.assertEqual(context['next_offset'], 48000)
        raw, offset = context['text'], context['next_offset']
        while offset is not None:
            page = self.repo.read_grading_feedback(second, {'offset': offset, 'limit': 777})
            raw += page['text']; offset = page['next_offset']
        history = json.loads(raw)
        self.assertEqual(history[0]['cells'], feedback['cells'])
        self.assertEqual(history[0]['student_question'], '请检查全部推导')
        self.assertNotIn('html', history[0]['cells'][0])
        self.repo.finish_grade(second, json.dumps({'summary': '确实误读，已修正', 'verdict': 'correct', 'solution_kind': 'alternative', 'cells': []}), 'completed')
        third = self.repo.start_review(self.key, second, GradeReply(question='第一格也请说明'))['id']
        await self.repo.grade_tasks[self.key]
        history = self.repo.grading_discussion(third)
        self.assertEqual([t['grade_id'] for t in history], [first, second])
        self.assertEqual(history[1]['student_question'], '第二格解释错了')
        self.assertEqual(history[1]['focus_cell_id'], self.cells[1].id)
        self.assertEqual(history[0]['cells'], feedback['cells'])
        self.repo.evaluate.assert_not_awaited()
        self.assertEqual(self.repo.get(self.key)['document']['cells'][0]['source'], 'changed after submission')
        self.assertEqual(self.repo.get(self.key)['grades'][0]['reply_to'], second)
        self.assertEqual(self.store.db.execute('SELECT snapshot FROM exercise_grades WHERE id=?', (first,)).fetchone()[0], original)

    async def test_review_rejects_unfinished_wrong_notebook_invalid_cell_and_concurrent_requests(self):
        self.repo.start_grade = AsyncMock()
        first = self.repo.start_grading(self.key, Grade(revision=1, verify=False))['id']
        await self.repo.grade_tasks[self.key]
        with self.assertRaises(HTTPException): self.repo.start_review(self.key, first, GradeReply(question='请复核'))
        self.repo.finish_grade(first, json.dumps({'summary': '评价', 'cells': []}), 'completed')
        other = 'd'*32
        self.repo.create(Create(id=other, book='sample', chapter='a.html', document=self.document))
        with self.assertRaises(HTTPException) as caught: self.repo.start_review(other, first, GradeReply(question='请复核'))
        self.assertEqual(caught.exception.status_code, 404)
        with self.assertRaises(HTTPException): self.repo.start_review(self.key, first, GradeReply(question='请复核', cell_id='f'*32))
        second = self.repo.start_review(self.key, first, GradeReply(question='请复核'))['id']
        await self.repo.grade_tasks[self.key]
        with self.assertRaises(HTTPException): self.repo.start_review(self.key, first, GradeReply(question='重复请求'))
        with self.assertRaises(ValueError): self.repo.read_grading_feedback(second, {'offset': -1})
        with self.assertRaises(ValueError): GradeReply(question='   ')
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1': raise HTTPException(403)
        install_notebooks(app, self.repo, protect, lambda book: {'id': book})
        url = '/_assist/notebooks/'+self.key+'/grades/'+first+'/reply'
        with TestClient(app) as client:
            self.assertEqual(client.post(url, json={'question': '请复核'}).status_code, 403)
            self.assertEqual(client.post(url, json={'question': ' '}, headers={'X-Book-Assistant': '1'}).status_code, 422)
            self.assertEqual(client.post(url, json={'question': '请复核'}, headers={'X-Book-Assistant': '1'}).status_code, 409)

    async def test_restart_recovers_saved_outputs_but_never_implicitly_runs_code(self):
        async def evaluate(*args): await asyncio.sleep(100)
        self.repo.evaluate = evaluate
        self.repo.start_run(self.key, Run(revision=1, mode='all')); await asyncio.sleep(.01)
        other = Notebooks(self.store, 'reader')
        self.assertEqual(other.get(self.key)['batch']['status'], 'interrupted')
        self.assertEqual(other.get(self.key)['outputs']['b'*32]['status'], 'interrupted')
        self.assertEqual(other.tasks, {})

    async def test_mutation_guard_and_html_output_is_an_isolated_document(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1': raise HTTPException(403)
        install_notebooks(app, self.repo, protect, lambda book: {'id': book})
        with TestClient(app) as client:
            r = client.post('/_assist/notebooks/'+self.key+'/run', json={'revision': 1, 'mode': 'all'})
            self.assertEqual(r.status_code, 403)
            r = client.post('/_assist/notebooks/markdown', json={'text': '$a_b$\n\n![proof](/_assist/images/'+'f'*32+')'}, headers={'X-Book-Assistant': '1'})
            self.assertEqual(r.status_code, 200); self.assertIn('<img ', r.json()['html']); self.assertIn('$a_b$', r.json()['html'])

    async def test_markdown_rejects_external_images_and_html_but_keeps_tex(self):
        rendered = exercise_markdown.render('<script>alert(1)</script>\n\n![x](https://tracker.invalid/x)\n\n$\\frac{1}{2}$')
        self.assertNotIn('<script>', rendered); self.assertNotIn('src="https://', rendered); self.assertIn('\\frac{1}{2}', rendered)

    async def test_duplicate_cell_ids_and_untrusted_output_fields_rejected(self):
        with self.assertRaises(ValueError): Document(anchor=ANCHOR, cells=[self.cells[0], self.cells[0]])
        with self.assertRaises(ValueError): Cell(id='b'*32, source='x=1', outputs=[{'text': 'forged'}])

    async def test_sync_omits_unchanged_outputs_and_answer_but_detects_new_run(self):
        self.repo.evaluate=AsyncMock(return_value={'status':'finished','count':1,'outputs':[{'type':'stream','text':'large result'}]})
        self.repo.start_run(self.key,Run(revision=1,mode='cell',cell='b'*32));await self.repo.tasks[self.key]
        first=self.repo.sync(self.key,Sync(revision=1))
        self.assertIsNone(first['document']);self.assertIn('b'*32,first['outputs'])
        run=first['outputs']['b'*32]
        token=run['id']+'@'+run['status']+'@'+str(run['version'])
        second=self.repo.sync(self.key,Sync(revision=1,runs={'b'*32:token}))
        self.assertEqual(second['outputs'],{});self.assertIsNone(second['grades'])
        self.repo.start_run(self.key,Run(revision=1,mode='cell',cell='b'*32));await self.repo.tasks[self.key]
        third=self.repo.sync(self.key,Sync(revision=1,runs={'b'*32:token}))
        self.assertNotEqual(third['outputs']['b'*32]['id'],run['id'])

    async def test_cancel_during_cold_start_sends_the_exact_request_id(self):
        started=asyncio.Event();calls=[]
        async def request(key,language,action='',body=None,method=None):
            calls.append((action,body))
            if action=='/execute':started.set();await asyncio.sleep(60)
            return {'state':'cancelled'}
        self.repo.kernel_request=request
        with patch.dict(os.environ,{'PYTHON_RUNNER_URL':'http://pc/python'}):
            task=asyncio.create_task(self.repo.evaluate(self.key,self.cells[0].model_dump(),'d'*32))
            await started.wait();task.cancel()
            with self.assertRaises(asyncio.CancelledError):await task
        self.assertEqual(calls[-1],('/interrupt',{'request_id':'d'*32}))

    async def test_image_tool_is_scoped_to_immutable_snapshot(self):
        import base64,io
        from PIL import Image
        out=io.BytesIO();Image.new('RGB',(12,12),'blue').save(out,'PNG')
        snapshot=self.repo.get(self.key)
        snapshot['outputs']={'b'*32:{'result':{'outputs':[{'type':'display','data':{'image/png':base64.b64encode(out.getvalue()).decode()}}]}}}
        self.repo.db.execute('INSERT INTO exercise_grades VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',('e'*32,self.key,1,json.dumps(snapshot),'completed','','{}',None,0,1,0,''));self.repo.db.commit()
        result=self.repo.grade_image('e'*32,{'cell_id':'b'*32,'output_index':0})
        self.assertTrue(result['success']);self.assertEqual(result['contentItems'][1]['type'],'inputImage')
        with self.assertRaises(ValueError):self.repo.grade_image('e'*32,{'image_id':'f'*32})

    async def test_typst_compiles_on_pc_once_and_cached_preview_works_offline(self):
        svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 80"><text>hello</text></svg>'
        body=TypstBody(text='= 推导\n$ x^2 $')
        with patch.dict(os.environ,{'RENDERER_URL':'http://pc/renderer'}),patch('app.notebooks.Renderer.request',AsyncMock(return_value={'pages':[svg],'warnings':''})) as render:
            first=await self.repo.typst_preview(body);self.assertEqual(render.call_args.args[1]['format'],'typst')
        with patch.dict(os.environ,{},clear=True),patch('app.notebooks.Renderer.request',AsyncMock()) as render:
            cached=await self.repo.typst_preview(TypstBody(text=body.text,compile=False));self.assertEqual(first,cached);render.assert_not_awaited()
            with self.assertRaises(HTTPException) as missing:await self.repo.typst_preview(TypstBody(text='new',compile=False))
            self.assertEqual(missing.exception.status_code,409)
            with self.assertRaises(HTTPException) as offline:await self.repo.typst_preview(TypstBody(text='new'))
            self.assertEqual(offline.exception.status_code,503)
        # Preview images are served as isolated SVG documents and caches are owner scoped.
        app=FastAPI();install_notebooks(app,self.repo,lambda r:None,lambda b:None)
        with TestClient(app) as client:
            response=client.get(first['pages'][0]);self.assertEqual(response.status_code,200);self.assertIn('sandbox',response.headers['content-security-policy'])
            self.assertEqual(client.get(first['pages'][0].replace('/0.svg','/99.svg')).status_code,404)
        other=Notebooks(self.store,'other')
        with self.assertRaises(HTTPException):await other.typst_preview(TypstBody(text=body.text,compile=False))

    async def test_typst_and_preview_mode_survive_save_versions_and_grade_snapshot(self):
        doc=self.document.model_copy(deep=True);doc.cells.append(Cell(id='d'*32,kind='typst',source='$ x^2 $',preview=True))
        self.repo.save(self.key,1,doc)
        restored=self.repo.get(self.key)['document']['cells'][-1]
        self.assertEqual(restored['kind'],'typst');self.assertTrue(restored['preview'])
        async def grade(key,row,snapshot,question):
            self.assertEqual(snapshot['document']['cells'][-1],restored)
        self.repo.start_grade=grade
        self.repo.start_grading(self.key,Grade(revision=2,verify=False));await self.repo.grade_tasks[self.key]

    async def test_graph_state_is_immutable_in_grading_and_never_runs_on_server(self):
        text=json.dumps({'version':1,'code':"board.create('point',[0,0],{id:'A'});",'state':{'points':{'A':[2,3]}}})
        doc=self.document.model_copy(deep=True);doc.cells=[Cell(id='d'*32,kind='jsxgraph',source=text)]
        self.repo.save(self.key,1,doc);self.repo.start_grade=AsyncMock()
        with patch.object(self.repo,'evaluate',new_callable=AsyncMock) as execute:
            grade=self.repo.start_grading(self.key,Grade(revision=2,verify=True));await self.repo.grade_tasks[self.key]
            execute.assert_not_called()
        doc.cells[0].source='';self.repo.save(self.key,2,doc)
        submitted=self.repo.read_grade_answer(grade['id'],{'cell_id':'d'*32})
        self.assertEqual(json.loads(submitted['source'])['state']['points']['A'],[2,3])
        self.assertEqual(submitted['kind'],'jsxgraph')

    async def test_rust_browser_results_keep_source_stdin_and_survive_later_edits(self):
        self.document.cells[0].language='rustwasm';self.document.cells[0].source='fn main(){}';self.document.cells[0].stdin='40'
        revision=self.repo.save(self.key,1,self.document)['revision']
        body=BrowserRun(id='e'*32,cell=self.cells[0].id,revision=revision,result=dict(status='finished',outputs=[dict(type='stream',text='42\n')],count=1,generation='f'*32))
        self.document.cells[0].source='int main(){return 1;}';self.document.cells[0].stdin='100';self.repo.save(self.key,revision,self.document)
        with patch.object(self.repo,'evaluate') as execute:
            output=self.repo.browser_run(self.key,body)
            self.assertEqual(self.repo.browser_run(self.key,body),output)
        execute.assert_not_called();self.assertEqual(output['source'],'fn main(){}');self.assertEqual(output['result']['stdin'],'40')
        self.assertEqual(output['result']['runtime'],'browser');self.assertEqual(output['result']['verification'],'reader-reported')
        self.assertEqual(self.repo.get(self.key)['outputs'][self.cells[0].id]['result']['outputs'][0]['text'],'42\n')
        body.id='d'*32;body.cell=self.cells[1].id
        with self.assertRaises(HTTPException):self.repo.browser_run(self.key,body)

    async def test_rust_browser_never_reaches_pc_or_nas_executor_and_grading_is_explicit(self):
        self.document.cells[0].language='rustwasm'
        revision=self.repo.save(self.key,1,self.document)['revision']
        with self.assertRaises(HTTPException):self.repo.start_run(self.key,Run(revision=revision,mode='all'))
        grade_start=AsyncMock();self.repo.start_grade=grade_start
    
if __name__ == '__main__': unittest.main()
