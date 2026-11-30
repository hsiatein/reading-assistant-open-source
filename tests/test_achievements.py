import asyncio
import json
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from app.achievements import Achievements, FocusBody, EditorFocusBody, SectionBody, install_achievements
from app.reader_profile import Profile
from app.discussions import Discussions
from app.notebooks import Notebooks, Create, Document, Cell, Grade, GradeReply
from app.store import Store

ANCHOR=dict(version=1,block_id='p',index=0,quote='题目',edge='after',dy=0,ratio=1,x=.5,fallback_y=.2)


class AchievementsTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.store=Store(Path(self.tmp.name)/'reader.db')
        self.notes=Discussions(self.store)
        self.nb=Notebooks(self.store,'reader',AsyncMock())
        self.library=AsyncMock()
        self.library.page.return_value=dict(title='章',blocks=[
            dict(text='章',heading_level=1,fragment='chapter'),
            dict(text='第一节',heading_level=2,fragment='one'),
            dict(text='更细的节',heading_level=3,fragment='child'),
            dict(text='第二节',heading_level=2,fragment='two'),
            dict(text='无锚点',heading_level=2,fragment='')])
        self.ach=Achievements(self.store,'reader',{'sample':{}},self.library,zone='Asia/Shanghai')
        self.store.achievements=self.ach
        self.key='a'*32
        self.doc=Document(anchor=ANCHOR,prompt='求解',cells=[Cell(id='b'*32,kind='markdown',source='2 + 2 = 4')])
        self.nb.create(Create(id=self.key,book='sample',chapter='a.html',document=self.doc))
        now=time.time()
        self.store.db.execute('INSERT INTO discussions VALUES(?,?,?,?,?,?,?,?,?,?)',('board','reader','sample','a.html','{}',1,0,now,now,None))
        self.store.db.commit()

    async def asyncTearDown(self):
        await self.nb.close();self.store.db.close();self.tmp.cleanup()

    def values(self):
        return {s['id']:s['value'] for s in self.ach.summary()['series']}

    def focus(self,start,end,now=None):
        return self.ach.focus(FocusBody(book='sample',chapter='a.html',intervals=[dict(start=start,end=end)]),now=end if now is None else now)

    async def test_editor_focus_unions_browser_windows_and_activity_days(self):
        t = time.time() - 90
        self.focus(t, t + 20)
        body = EditorFocusBody(intervals=[dict(start=t + 10, end=t + 40), dict(start=t + 40, end=t + 70)])
        self.assertEqual(self.ach.focus_intervals(body.intervals, now=t + 70)['added_ms'], 50000)
        self.assertEqual(self.ach.focus_intervals(body.intervals, now=t + 70)['added_ms'], 0)
        self.assertEqual(self.values()['reading'], 70)
        self.assertEqual(self.values()['days'], 1)
        self.assertEqual(self.values()['sections'], 0)

    async def test_editor_focus_api_needs_no_book_and_keeps_mutation_guard(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1': raise HTTPException(403)
        def no_book_lookup(book):
            raise AssertionError('Editor focus is independent of book selection')
        install_achievements(app, self.ach, protect, no_book_lookup)
        client = TestClient(app)
        t = time.time() - 20
        body = {'intervals': [dict(start=t, end=t + 10)]}
        endpoint = '/_assist/achievements/vscode-focus'
        self.assertEqual(client.post(endpoint, json=body).status_code, 403)
        result = client.post(endpoint, json=body, headers={'X-Book-Assistant': '1'})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()['added_ms'], 10000)
        self.assertEqual(client.post(endpoint, json=body, headers={'X-Book-Assistant': '1'}).json()['added_ms'], 0)
        self.assertEqual(client.post(endpoint, json={'intervals': [dict(start=t, end=t + 31)]}, headers={'X-Book-Assistant': '1'}).status_code, 422)

    async def test_editor_focus_retains_stale_and_future_interval_validation(self):
        t = time.time()
        for start, end in [(t - 150, t - 140), (t + 7, t + 8)]:
            body = EditorFocusBody(intervals=[dict(start=start, end=end)])
            with self.assertRaises(ValueError): self.ach.focus_intervals(body.intervals, now=t)
        self.assertEqual(self.values()['reading'], 0)

    async def test_focus_union_overlap_retry_and_sleep_gap(self):
        t=time.time()-100
        self.assertEqual(self.focus(t,t+20)['added_ms'],20000)
        self.assertEqual(self.focus(t+10,t+30)['added_ms'],10000)
        self.assertEqual(self.focus(t,t+20,now=t+30)['added_ms'],0)
        self.assertEqual(self.focus(t+60,t+90)['added_ms'],30000)
        self.assertEqual(self.values()['reading'],60)
        self.assertEqual(self.values()['days'],1)

    async def test_midnight_out_of_order_and_day_threshold(self):
        t=datetime(2026,9,15,16,0,tzinfo=timezone.utc).timestamp()
        self.focus(t-10,t+10,now=t+60)
        self.focus(t-30,t-5,now=t+60)
        self.focus(t+5,t+30,now=t+60)
        self.focus(t-5,t+5,now=t+60)
        rows={r['day']:r['milliseconds'] for r in self.store.db.execute('SELECT * FROM achievement_daily')}
        self.assertEqual(rows,{'2026-09-15':30000,'2026-09-16':30000})
        self.assertEqual(self.values()['days'],0)
        self.focus(t-60,t-30,now=t+60);self.focus(t+30,t+60)
        self.assertEqual(self.values()['reading'],120)
        self.assertEqual(self.values()['days'],2)

    async def test_invalid_stale_future_and_unbounded_focus(self):
        t=time.time()
        for start,end in [(t-31,t),(float('nan'),t),(t,t),(t+1,t)]:
            with self.assertRaises(ValueError):self.focus(start,end)
        for start,end in [(t-150,t-140),(t+7,t+8)]:
            with self.assertRaises(ValueError):self.focus(start,end,now=t)
        self.assertEqual(self.values()['reading'],0)

    async def test_sections_are_leaf_unique_canonical_and_survive_restart(self):
        sections=await self.ach.sections('sample','chapter/')
        self.assertEqual([s['title'] for s in sections['sections']],['更细的节','第二节','无锚点'])
        body=SectionBody(book='sample',chapter='chapter/',section='child')
        self.assertTrue((await self.ach.complete_section(body))['new'])
        body.chapter='chapter/index.html'
        self.assertFalse((await self.ach.complete_section(body))['new'])
        newer=Achievements(self.store,'reader',{'sample':{}},self.library)
        self.assertTrue((await newer.sections('sample','chapter/'))['sections'][0]['completed'])
        with self.assertRaises(ValueError):await self.ach.complete_section(SectionBody(book='sample',chapter='a.html',section='bogus'))
        self.assertEqual(self.values()['sections'],0) # Legacy evidence is preserved, not guessed as length.

    async def test_personal_notes_hook_ignores_ai_and_edits_deduplicate(self):
        self.notes.add_post('one','board','user','笔记',[])
        self.notes.add_post('ai','board','assistant','AI 笔记',[])
        self.notes.add_post('blank','board','user','',[])
        self.notes.add_post('image','board','user','',['c'*32])
        self.notes.versions.change('one','board',1,text='修改笔记')
        self.assertEqual(self.values()['notes'],2)
        self.store.db.execute("UPDATE discussions SET deleted=1 WHERE id='board'")
        self.assertEqual(self.values()['notes'],2)

    async def submit(self,answer=None,status='completed'):
        result=self.nb.start_grading(self.key,Grade(revision=1,verify=False))
        await self.nb.grade_tasks[self.key]
        if answer is not None:self.nb.finish_grade(result['id'],answer,status)
        return result['id']

    async def test_actual_grading_hooks_accept_once_require_explicit_correct(self):
        await self.submit(json.dumps(dict(summary='部分正确',verdict='partial',cells=[])))
        self.assertEqual(self.values()['submitted'],1)
        self.assertEqual(self.values()['correct'],0)
        await self.submit(json.dumps(dict(summary='全部正确',verdict='correct',cells=[])))
        await self.submit(json.dumps(dict(summary='全部正确',verdict='correct',cells=[])))
        self.assertEqual(self.values()['submitted'],1)
        self.assertEqual(self.values()['correct'],1)
        await self.submit(json.dumps(dict(summary='错误',verdict='incorrect',cells=[])))
        self.assertEqual(self.values()['correct'],1)

    async def test_review_correction_awards_once_and_keeps_previous_verdict(self):
        parent = await self.submit(json.dumps(dict(summary='误判', verdict='incorrect', cells=[])))
        for kind in ('alternative', 'standard'):
            current = self.nb.start_review(self.key, parent, GradeReply(question='这里判断错了'))['id']
            await self.nb.grade_tasks[self.key]
            self.nb.finish_grade(current, json.dumps(dict(summary='修正评价', verdict='correct', solution_kind=kind, cells=[])), 'completed')
            self.assertEqual(self.values()['submitted'], 1)
            self.assertEqual(self.values()['correct'], 1)
            parent = current
        self.assertEqual(self.nb.get(self.key)['grades'][-1]['feedback']['verdict'], 'incorrect')

    async def test_failed_unknown_legacy_and_empty_never_correct(self):
        for answer,status in [('答案正确。','completed'),(json.dumps(dict(summary='正确',cells=[])),'completed'),
                              (json.dumps(dict(summary='正确',verdict='correct')),'failed'),
                              (json.dumps(dict(summary='正确',verdict='yes')),'completed')]:
            await self.submit(answer,status)
        self.assertEqual(self.values()['correct'],0)
        self.doc.cells[0].source=''
        self.nb.save(self.key,1,self.doc)
        result=self.nb.start_grading(self.key,Grade(revision=2,verify=False))
        await self.nb.grade_tasks[self.key]
        self.nb.finish_grade(result['id'],json.dumps(dict(summary='正确',verdict='correct')),'completed')
        self.assertEqual(self.values()['correct'],0)

    async def test_both_correct_kinds_award_once_per_notebook_and_legacy_stays_valid(self):
        for index, kind in enumerate(('standard','alternative'), start=1):
            if index == 2:
                self.key='c'*32
                self.nb.create(Create(id=self.key,book='sample',chapter='a.html',document=self.doc))
            await self.submit(json.dumps(dict(summary='成立',verdict='correct',solution_kind=kind,cells=[])))
            feedback=self.nb.get(self.key)['grades'][0]['feedback']
            self.assertEqual(feedback['solution_kind'],kind)
            self.assertEqual(self.values()['correct'],index)
            for repeat_kind in ('alternative','standard',None):
                await self.submit(json.dumps(dict(summary='仍然正确',verdict='correct',solution_kind=repeat_kind,cells=[])))
                self.assertEqual(self.values()['correct'],index)
        self.key='d'*32
        self.nb.create(Create(id=self.key,book='sample',chapter='a.html',document=self.doc))
        for verdict in ('partial','incorrect','ungraded'):
            await self.submit(json.dumps(dict(summary='尚未正确',verdict=verdict,solution_kind='alternative',cells=[])))
            self.assertNotIn('solution_kind',self.nb.get(self.key)['grades'][0]['feedback'])
            self.assertEqual(self.values()['correct'],2)
        await self.submit(json.dumps(dict(summary='历史格式正确',verdict='correct',cells=[])))
        self.assertEqual(self.values()['correct'],3)

    async def test_empty_initial_submission_does_not_count(self):
        self.doc.cells[0].source=''
        self.nb.save(self.key,1,self.doc)
        result=self.nb.start_grading(self.key,Grade(revision=2,verify=False))
        await self.nb.grade_tasks[self.key]
        self.assertEqual(self.values()['submitted'],0)
        self.assertEqual(self.values()['days'],0)

    async def test_backfill_is_idempotent_and_never_infers_prose(self):
        del self.store.achievements
        self.notes.add_post('one','board','user','已有笔记',[])
        await self.submit('回答正确！')
        self.ach.backfill();self.ach.backfill()
        self.assertEqual(self.values(),dict(reading=0,sections=0,days=1,notes=1,submitted=1,correct=0))

    async def test_levels_continue_beyond_all_visual_tiers(self):
        self.store.db.execute('INSERT INTO achievement_daily VALUES(?,?,?)',('reader','2026-09-01',7200*1000*1001+3600000))
        s=self.ach.summary()['series'][0]
        self.assertEqual(s['level'],1001);self.assertEqual(s['fraction'],.5);self.assertEqual(s['next_target'],7200*1002)

    async def test_api_origin_guard_assets_and_unknown_book(self):
        app=FastAPI()
        def protect(r):
            if r.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        def book(name):
            if name!='sample':raise HTTPException(404)
        install_achievements(app,self.ach,protect,book)
        with TestClient(app) as c:
            self.assertEqual(c.get('/achievements').status_code,200)
            for asset in ['gallery.js','gallery.css','medals.js','welcome.js','welcome.css']:
                self.assertEqual(c.get('/_assist/assets/achievements/'+asset).status_code,200)
            self.assertEqual(c.get('/_assist/assets/achievements/main.py').status_code,404)
            body=dict(book='sample',chapter='a.html',section='child')
            self.assertEqual(c.post('/_assist/achievements/sections',json=body).status_code,403)
            self.assertEqual(c.post('/_assist/achievements/sections',json=body,headers={'X-Book-Assistant':'1'}).status_code,410)
            body['book']='unknown'
            self.assertEqual(c.post('/_assist/achievements/sections',json=body,headers={'X-Book-Assistant':'1'}).status_code,404)
            self.assertEqual(len(c.get('/_assist/achievements').json()['series']),6)
            changes = self.store.db.total_changes
            progress = c.get('/_assist/achievements/progress').json()
            self.assertEqual(set(progress), {'series', 'user_level', 'username', 'server_time'})
            self.assertEqual(progress['series'], c.get('/_assist/achievements').json()['series'])
            self.assertEqual(self.store.db.total_changes, changes)

    async def test_user_level_is_exact_sum_without_cap_or_welcome_activity(self):
        self.assertEqual(self.ach.progress()['user_level'],0)
        self.store.db.execute('INSERT INTO achievement_daily VALUES(?,?,?)',('reader','2026-09-01',7200*1000*1001+3600000))
        for i in range(25):self.ach.event('notes',str(i),'sample','a.html','note',activity=False)
        for i in range(5):self.ach.activity(time.time()-i*86400)
        progress=self.ach.progress()
        self.assertEqual(progress['user_level'],1004)
        self.assertEqual(progress['user_level'],sum(s['level'] for s in progress['series']))
        speech=AsyncMock()
        speech.prepare.return_value={'items':[{'key':'a'*64,'state':'ready','cache_hit':True}]}
        app=FastAPI()
        def protect(r):
            if r.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_achievements(app,self.ach,protect,lambda _:None,speech)
        changes=self.store.db.total_changes
        with TestClient(app) as c:
            route='/_assist/achievements/welcome/audio'
            body={'session':'welcome-test-123'}
            self.assertEqual(c.post(route,json=body).status_code,403)
            headers={'X-Book-Assistant':'1'}
            self.assertEqual(c.post(route,json={**body,'user_level':9999},headers=headers).status_code,422)
            for session in ['welcome-first-123','welcome-refresh-456']:
                result=c.post(route,json={'session':session},headers=headers)
                self.assertEqual(result.status_code,200)
                self.assertEqual(result.json()['user_level'],1004)
                self.assertEqual(result.json()['text'],'欢迎回来，尊贵的1004级用户大人。')
                call=speech.prepare.call_args
                self.assertEqual(call.args[0].session,session)
                self.assertEqual(call.args[0].texts,['欢迎回来，尊贵的1004级用户大人。'])
                self.assertEqual(call.kwargs,{'background':True})
            self.assertEqual(speech.prepare.await_count,2)
            self.assertEqual(self.store.db.total_changes,changes)
            for name in ['小羽', '阿青', '']:
                self.ach.profile.save(Profile(username=name, revision=self.ach.profile.read()['revision']))
                result=c.post(route,json={'session':'welcome-named-123'},headers=headers)
                expected=f'欢迎回来，尊贵的1004级用户{name}大人。'
                self.assertEqual(result.json()['username'],name)
                self.assertEqual(result.json()['text'],expected)
                self.assertEqual(speech.prepare.call_args.args[0].texts,[expected])
