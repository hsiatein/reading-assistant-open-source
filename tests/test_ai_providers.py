import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException

from app.ai_providers import AIProviders, Provider, Settings, DraftSettings, FEATURES, install_ai_providers
from app.codex import CodexError
from app.store import Store


def stream(*deltas, finish='stop'):
    events = [{'choices': [{'delta': d, 'finish_reason': None}]} for d in deltas]
    events += [{'choices': [{'delta': {}, 'finish_reason': finish}]}]
    return ''.join('data: ' + json.dumps(e) + '\n\n' for e in events) + 'data: [DONE]\n\n'


def response(text='answer'):
    return httpx.Response(200, headers={'Content-Type': 'text/event-stream'}, text=stream({'content': text}))


class Codex:
    def __init__(self):
        self.subscribers, self.calls, self.messages = {}, [], []
        self.process = None
        self.fail = False
        self.tool = False
        self.sequence = 0
        self.last_thread = None

    async def start(self):
        pass

    async def close(self):
        pass

    def finish(self, thread):
        queue = self.subscribers[thread]
        queue.put_nowait({'method': 'item/completed', 'params': {'item': {'type': 'agentMessage', 'id': 'native-answer', 'text': 'Codex answer', 'phase': 'final_answer'}}})
        queue.put_nowait({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})

    async def call(self, method, params, **kwargs):
        self.calls.append((method, params))
        if self.fail:
            raise CodexError('private upstream diagnostics')
        if method == 'account/read':
            return {'account': {'type': 'test'}}
        if method in ('thread/start', 'thread/resume'):
            self.sequence += 1
            return {'thread': {'id': params.get('threadId', 'native-' + str(self.sequence))}}
        if method == 'turn/start':
            self.last_thread = params['threadId']
            if self.tool:
                self.subscribers[self.last_thread].put_nowait({'method': 'item/tool/call', 'rpcId': 7, 'params': {'tool': 'read_section', 'arguments': {'section': 'one'}}})
            else:
                self.finish(self.last_thread)
            return {'turn': {'id': 'native-turn'}}
        return {}

    async def send(self, message):
        self.messages.append(message)
        self.finish(self.last_thread)


class ProvidersTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / 'db.sqlite3')
        self.codex = Codex()
        self.requests = []
        self.handler = lambda request: response()
        async def handle(request):
            self.requests.append(request)
            result = self.handler(request)
            return await result if asyncio.iscoroutine(result) else result
        self.service = AIProviders(self.temp.name, self.store.db, self.codex, httpx.MockTransport(handle))
        self.api = Provider(id='local', kind='openai', name='Test API', base_url='http://api.test/v1', model='test-model', api_key='test-secret')

    async def asyncTearDown(self):
        await self.service.close()
        self.store.db.close()
        self.temp.cleanup()

    def configure(self, *providers, **kwargs):
        self.service.save(Settings(revision=self.service.settings.revision, providers=list(providers), **kwargs))

    def native(self):
        return Provider(id='codex', kind='codex', name='Codex', companion_model='gpt-5.6-luna')

    async def begin(self, options=None, ident=None, inputs=None):
        params = {'developerInstructions': 'Rules', 'assistantFeature': 'ai', **(options or {})}
        if ident:
            params['threadId'] = ident
        result = await self.service.call('thread/resume' if ident else 'thread/start', params)
        ident = result['thread']['id']
        queue = asyncio.Queue()
        self.service.subscribers[ident] = queue
        turn = await self.service.call('turn/start', {'threadId': ident, 'input': inputs or [{'type': 'text', 'text': 'Question'}]})
        return ident, turn['turn']['id'], queue

    async def collect(self, queue, tool=None):
        events = []
        while True:
            event = await asyncio.wait_for(queue.get(), 3)
            events.append(event)
            if event['method'] == 'item/tool/call':
                await self.service.send({'id': event['rpcId'], 'result': tool or {'success': True, 'contentItems': [{'type': 'inputText', 'text': 'section content'}]}})
            if event['method'] == 'turn/completed':
                await asyncio.sleep(0)
                return events

    async def test_default_codex_and_independent_feature_preferences(self):
        self.assertEqual(self.service.candidates('ai')[0].id, 'codex')
        self.configure(self.native(), self.api, preferred={'grade': 'local'})
        self.assertEqual(self.service.candidates('grade')[0].id, 'local')
        self.assertEqual(self.service.candidates('companion')[0].id, 'codex')
        _, _, q = await self.begin({'assistantFeature': 'companion', 'model': 'gpt-5.6-luna', 'ephemeral': True})
        await self.collect(q)
        args = next(params for method, params in self.codex.calls if method == 'turn/start')
        self.assertEqual(args['model'], 'gpt-5.6-luna')
        self.assertEqual(self.store.db.execute('SELECT COUNT(*) FROM ai_threads').fetchone()[0], 0)

    async def test_same_supplier_uses_independent_feature_models_and_timeouts(self):
        configs = {feature: {'local': {'model': feature + '-model', 'timeout': 20 + i}}
                   for i, feature in enumerate(FEATURES)}
        self.configure(self.api, self.native(), feature_settings=configs)
        for i, feature in enumerate(FEATURES):
            _, _, queue = await self.begin({'assistantFeature': feature})
            events = await self.collect(queue)
            self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
            request = self.requests[-1]
            self.assertEqual(json.loads(request.content)['model'], feature + '-model')
            self.assertEqual(request.extensions['timeout']['read'], 20 + i)
        self.assertEqual(self.service.settings.providers[0].model, 'test-model')

    async def test_capabilities_and_fallback_use_only_the_current_features_settings(self):
        self.configure(self.api, self.native(), feature_settings={
            'grade': {'local': {'model': 'grade-model', 'images': False, 'tools': False}},
            'ai': {'local': {'model': 'vision-model'}}})
        self.assertEqual(self.service.candidates('grade', tools=True)[0].id, 'codex')
        self.assertEqual(self.service.candidates('grade', images=True)[0].id, 'codex')
        self.assertEqual(self.service.candidates('ai', images=True, tools=True)[0].model, 'vision-model')
        self.assertEqual(self.service.candidates('discussion')[0].model, 'test-model')
        self.assertTrue(self.service.settings.providers[0].images)

    async def test_voice_inherits_models_until_overridden_and_codex_blank_uses_server_default(self):
        self.configure(self.api, self.native(), feature_settings={'ai': {'local': {'model': 'shared-model', 'timeout': 31}}})
        self.assertEqual(self.service.candidates('voice')[0].model, 'shared-model')
        self.assertEqual(self.service.candidates('voice')[0].timeout, 31)
        self.configure(self.api, self.native(), feature_settings={
            'ai': {'local': {'model': 'shared-model'}}, 'voice': {'local': {'model': 'voice-model'}},
            'companion': {'codex': {'model': ''}}}, preferred={'companion': 'codex'})
        self.assertEqual(self.service.candidates('voice')[0].model, 'voice-model')
        _, _, queue = await self.begin({'assistantFeature': 'companion', 'model': 'old-hardcoded-model'})
        await self.collect(queue)
        for method, params in self.codex.calls:
            if method in ('thread/start', 'turn/start'):
                self.assertNotIn('model', params)

    async def test_legacy_values_migrate_without_changing_files_or_keys_and_persist_on_apply(self):
        self.api.companion_model = 'legacy-small'
        self.api.timeout = 44
        self.configure(self.native(), self.api)
        before = self.service.path.read_bytes()
        public = self.service.public()
        self.assertEqual(public['feature_settings']['grade']['local']['model'], 'test-model')
        self.assertEqual(public['feature_settings']['companion']['local']['model'], 'legacy-small')
        self.assertEqual(public['feature_settings']['grade']['local']['timeout'], 44)
        self.assertEqual(before, self.service.path.read_bytes())
        public['feature_settings']['grade']['local']['model'] = 'new-grader'
        for p in public['providers']:
            p.pop('has_key')
        self.service.save_draft(DraftSettings.model_validate(public))
        restored = self.service.public_draft()['settings']
        for p in restored['providers']:
            p.pop('has_key')
        self.service.save(Settings.model_validate(restored))
        reopened = AIProviders(self.temp.name, self.store.db, Codex())
        try:
            self.assertEqual(reopened.settings.providers[1].api_key, 'test-secret')
            self.assertEqual(reopened.settings.feature_settings['grade']['local'].model, 'new-grader')
            self.assertEqual(reopened.settings.feature_settings['companion']['local'].model, 'legacy-small')
        finally:
            await reopened.close()

    async def test_pending_turn_keeps_its_feature_model_when_settings_change(self):
        self.configure(self.api, self.native(), feature_settings={'grade': {'local': {'model': 'submitted-model', 'timeout': 25}}})
        _, _, queue = await self.begin({'assistantFeature': 'grade'})
        self.configure(self.api, self.native(), feature_settings={'grade': {'local': {'model': 'next-model', 'timeout': 90}}})
        await self.collect(queue)
        self.assertEqual(json.loads(self.requests[-1].content)['model'], 'submitted-model')
        self.assertEqual(self.requests[-1].extensions['timeout']['read'], 25)
        _, _, queue = await self.begin({'assistantFeature': 'grade'})
        await self.collect(queue)
        self.assertEqual(json.loads(self.requests[-1].content)['model'], 'next-model')

    async def test_api_connection_test_reads_models_without_generating_text(self):
        self.configure(self.api, self.native())
        self.handler = lambda r: httpx.Response(200, json={'data': [{'id': 'one'}]})
        result = await self.service.test_provider('local')
        self.assertTrue(result['ok'])
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(self.requests[0].method, 'GET')
        self.assertEqual(str(self.requests[0].url), 'http://api.test/v1/models')

    async def test_keys_are_write_only_preserved_and_host_change_requires_explicit_key(self):
        self.configure(self.api, self.native())
        self.assertNotIn('test-secret', json.dumps(self.service.public()))
        self.assertTrue(self.service.public()['providers'][0]['has_key'])
        data = self.service.public()
        for p in data['providers']:
            p.pop('has_key')
        self.service.save(Settings.model_validate(data))
        self.assertEqual(self.service.settings.providers[0].api_key, 'test-secret')
        data['revision'] += 1
        data['providers'][0]['base_url'] = 'http://changed.test/v1'
        with self.assertRaises(HTTPException) as error:
            self.service.save(Settings.model_validate(data))
        self.assertEqual(error.exception.status_code, 400)
        data['providers'][0]['clear_key'] = True
        self.service.save(Settings.model_validate(data))
        reopened = AIProviders(self.temp.name, self.store.db, Codex())
        self.assertIsNone(reopened.settings.providers[0].api_key)
        await reopened.close()

    async def test_every_feature_routes_real_requests_to_its_selected_supplier(self):
        for feature in FEATURES:
            with self.subTest(feature=feature):
                self.configure(self.native(), self.api, preferred={feature: 'local'})
                self.requests.clear()
                self.codex.calls.clear()
                _, _, queue = await self.begin({'assistantFeature': feature})
                events = await self.collect(queue)
                self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
                self.assertEqual(len(self.requests), 1)
                self.assertEqual(str(self.requests[0].url), 'http://api.test/v1/chat/completions')
                self.assertEqual(self.codex.calls, [])

    async def test_voice_preserves_old_explanation_route_until_explicitly_changed(self):
        self.configure(self.native(), self.api, preferred={'ai': 'local'})
        self.assertEqual(self.service.candidates('voice')[0].id, 'local')
        self.configure(self.native(), self.api, preferred={'ai': 'local', 'voice': 'codex'})
        self.assertEqual(self.service.candidates('ai')[0].id, 'local')
        _, _, queue = await self.begin({'assistantFeature': 'voice'})
        events = await self.collect(queue)
        self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
        self.assertTrue(any(method == 'turn/start' for method, _ in self.codex.calls))
        self.assertEqual(self.requests, [])
        reopened = AIProviders(self.temp.name, self.store.db, Codex())
        try:
            self.assertEqual(reopened.candidates('voice')[0].id, 'codex')
            self.assertEqual(reopened.settings.providers[1].api_key, 'test-secret')
        finally:
            await reopened.close()

    async def test_capabilities_and_disabling_fallback(self):
        self.api.images = False
        self.api.tools = False
        self.configure(self.api, self.native(), fallback=False)
        self.assertEqual([p.id for p in self.service.candidates('ai')], ['local'])
        self.assertEqual([p.id for p in self.service.candidates('grade', tools=True)], ['codex'])
        self.assertEqual([p.id for p in self.service.candidates('ai', images=True)], ['codex'])

    async def test_text_and_prior_context_are_forwarded_only_to_configured_endpoint(self):
        self.configure(self.api, self.native())
        history = [{'role': 'user', 'content': [{'type': 'text', 'text': 'Earlier question'}]}, {'role': 'assistant', 'content': [{'type': 'text', 'text': 'Earlier answer'}]}]
        _, _, q = await self.begin({'assistantHistory': history})
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
        request = self.requests[0]
        self.assertEqual(str(request.url), 'http://api.test/v1/chat/completions')
        self.assertEqual(request.headers['authorization'], 'Bearer test-secret')
        payload = json.loads(request.content)
        self.assertEqual(payload['model'], 'test-model')
        self.assertEqual(payload['messages'][1:3], history)
        self.assertEqual(self.codex.calls, [])

    async def test_streamed_tool_arguments_and_image_results_make_a_second_model_call(self):
        self.configure(self.api, self.native())
        count = 0
        def handler(request):
            nonlocal count
            count += 1
            if count == 1:
                return httpx.Response(200, headers={'Content-Type': 'text/event-stream'}, text=stream(
                    {'tool_calls': [{'index': 0, 'id': 'call-1', 'function': {'name': 'read_section', 'arguments': '{"section":'}}]},
                    {'tool_calls': [{'index': 0, 'function': {'arguments': '"one"}'}}]}, finish='tool_calls'))
            payload = json.loads(request.content)
            self.assertEqual(payload['messages'][-2]['role'], 'tool')
            self.assertEqual(payload['messages'][-1]['content'][1]['type'], 'image_url')
            return response('Explained')
        self.handler = handler
        img = Path(self.temp.name)/'input.png'
        img.write_bytes(b'\x89PNG-test')
        _, _, q = await self.begin({'dynamicTools': [{'name': 'read_section', 'inputSchema': {'type': 'object'}}]},
            inputs=[{'type': 'text', 'text': 'What is this?'}, {'type': 'localImage', 'path': str(img)}])
        events = await self.collect(q, {'success': True, 'contentItems': [{'type': 'inputText', 'text': 'source'}, {'type': 'inputImage', 'imageUrl': 'data:image/png;base64,aGVsbG8='}]})
        self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
        self.assertEqual(count, 2)
        self.assertTrue(json.loads(self.requests[0].content)['messages'][-1]['content'][1]['image_url']['url'].startswith('data:image/png;'))

    async def test_transient_failure_falls_back_before_output_but_auth_error_does_not(self):
        self.configure(self.api, self.native())
        self.handler = lambda r: httpx.Response(503, text='private details test-secret')
        _, _, q = await self.begin()
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
        self.assertTrue(any(e['method'] == 'bridge/provider' and e['params']['fallback'] for e in events))
        self.codex.calls.clear()
        self.handler = lambda r: httpx.Response(401, text='private details test-secret')
        _, _, q = await self.begin()
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
        self.assertEqual(self.codex.calls, [])
        self.assertNotIn('test-secret', json.dumps(events))

    async def test_partial_answer_and_tool_side_effects_never_trigger_fallback(self):
        self.configure(self.api, self.native())
        self.handler = lambda r: httpx.Response(200, headers={'Content-Type': 'text/event-stream'}, text=stream({'content': 'partial'}, finish='length'))
        _, _, q = await self.begin()
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
        self.assertEqual(self.codex.calls, [])
        count = 0
        def handler(r):
            nonlocal count
            count += 1
            if count == 1:
                return httpx.Response(200, headers={'Content-Type': 'text/event-stream'}, text=stream({'tool_calls': [{'index': 0, 'id': 'write', 'function': {'name': 'append_post', 'arguments': '{}'}}]}, finish='tool_calls'))
            return httpx.Response(503)
        self.handler = handler
        _, _, q = await self.begin({'dynamicTools': [{'name': 'append_post', 'inputSchema': {'type': 'object'}}]})
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
        self.assertEqual(self.codex.calls, [])

    async def test_codex_tool_calls_keep_existing_rpc_and_job_boundaries(self):
        self.codex.tool = True
        ident, turn, q = await self.begin({'dynamicTools': [{'name': 'read_section', 'inputSchema': {'type': 'object'}}]})
        events = await self.collect(q)
        call = next(e for e in events if e['method'] == 'item/tool/call')
        self.assertEqual(call['params']['threadId'], ident)
        self.assertEqual(call['params']['turnId'], turn)
        self.assertEqual(self.codex.messages[0]['id'], 7)
        self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
        self.assertEqual(self.codex.subscribers, {})

    async def quiet_codex(self, event_later=None):
        original = self.codex.call
        async def call(method, params, **kwargs):
            if method == 'turn/start':
                self.codex.calls.append((method, params))
                self.codex.last_thread = params['threadId']
                queue = self.codex.subscribers[params['threadId']]
                queue.put_nowait({'method': 'item/agentMessage/delta', 'params': {'itemId': 'plan', 'delta': '正在生成作品'}})
                if event_later:
                    self.delayed = asyncio.get_running_loop().call_later(.08, event_later, queue)
                return {'turn': {'id': 'native-turn'}}
            return await original(method, params, **kwargs)
        self.codex.call = call
        # Compress seconds only in this test, without changing production validation.
        self.service.settings.providers[0].timeout = .01

    async def test_quiet_codex_generating_long_tool_arguments_survives_multiple_rpc_timeouts(self):
        def publish(queue):
            queue.put_nowait({'method': 'item/tool/call', 'rpcId': 8, 'params': {
                'tool': 'publish_visual', 'arguments': {'source': 'long code' * 1000}}})
        await self.quiet_codex(publish)
        try:
            _, _, queue = await self.begin({'assistantFeature': 'discussion', 'dynamicTools': [{'name': 'publish_visual', 'inputSchema': {'type': 'object'}}]})
            events = await self.collect(queue)
            self.assertEqual(events[-1]['params']['turn']['status'], 'completed')
            self.assertTrue(any(e['method']=='bridge/status' for e in events))
            self.assertEqual(sum(e['method']=='item/tool/call' for e in events), 1)
            self.assertEqual(self.codex.messages[0]['id'], 8)
            self.assertFalse(any(method=='turn/interrupt' for method, _ in self.codex.calls))
        finally:self.delayed.cancel()

    async def test_quiet_codex_still_stops_at_overall_deadline_without_replaying(self):
        self.configure(self.native(), self.api)
        await self.quiet_codex()
        with patch('app.ai_providers.generation_timeout', return_value=.05):
            ident, _, queue = await self.begin({'assistantFeature': 'discussion'})
            events = await self.collect(queue)
        self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
        self.assertIn('总时限', events[-1]['params']['turn']['error']['message'])
        self.assertTrue(any(method=='turn/interrupt' for method, _ in self.codex.calls))
        self.assertFalse(self.requests)
        self.assertNotIn(ident, self.service.turns)
        self.assertEqual(self.codex.subscribers, {})

    async def test_manual_cancel_and_real_disconnect_still_end_quiet_codex(self):
        await self.quiet_codex()
        ident, turn, queue = await self.begin({'assistantFeature': 'discussion'})
        await asyncio.sleep(.025)
        await self.service.call('turn/interrupt', {'threadId': ident, 'turnId': turn})
        events = await self.collect(queue)
        self.assertEqual(events[-1]['params']['turn']['status'], 'interrupted')
        self.configure(self.native())
        await self.quiet_codex(lambda q:q.put_nowait({'method':'bridge/disconnected','params':{}}))
        try:
            _, _, queue = await self.begin()
            events = await self.collect(queue)
            self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
            self.assertIn('连接中断', events[-1]['params']['turn']['error']['message'])
        finally:self.delayed.cancel()

    async def test_provider_switch_rebuilds_codex_with_intervening_history(self):
        ident, _, q = await self.begin(ident='legacy-native')
        await self.collect(q)
        self.assertEqual(self.codex.calls[0][0], 'thread/resume')
        self.configure(self.api, self.native())
        _, _, q = await self.begin(ident=ident)
        await self.collect(q)
        self.configure(self.native(), self.api)
        history = [{'role': 'assistant', 'content': [{'type': 'text', 'text': 'API answer'}]}]
        self.codex.calls.clear()
        _, _, q = await self.begin({'assistantHistory': history}, ident=ident)
        await self.collect(q)
        self.assertEqual(self.codex.calls[0][0], 'thread/start')
        self.assertIn('API answer', json.dumps(self.codex.calls))

    async def test_malformed_or_truncated_tool_source_is_reported_without_execution(self):
        self.configure(self.api, self.native())
        for finish in ('tool_calls','length'):
            source='{"source":"<canvas>unfinished'
            self.handler=lambda r:httpx.Response(200,headers={'Content-Type':'text/event-stream'},text=stream({'tool_calls':[{'index':0,'id':'call-bad','function':{'name':'publish_visual','arguments':source}}]},finish=finish))
            _,_,q=await self.begin({'dynamicTools':[{'name':'publish_visual','inputSchema':{'type':'object'}}]})
            events=await self.collect(q)
            self.assertFalse(any(e['method']=='item/tool/call' for e in events))
            saved=next(e for e in events if e['method']=='bridge/tool-rejected')
            self.assertEqual(saved['params']['arguments'],source)
            self.assertEqual(events[-1]['params']['turn']['status'],'failed')

    async def test_unknown_tool_is_rejected_without_running_or_retrying(self):
        self.configure(self.api, self.native())
        self.handler = lambda r: httpx.Response(200, headers={'Content-Type': 'text/event-stream'}, text=stream({'tool_calls': [{'index': 0, 'id': 'x', 'function': {'name': 'shell', 'arguments': '{}'}}]}, finish='tool_calls'))
        _, _, q = await self.begin()
        events = await self.collect(q)
        self.assertFalse(any(e['method'] == 'item/tool/call' for e in events))
        self.assertEqual(events[-1]['params']['turn']['status'], 'failed')
        self.assertFalse(self.codex.calls)

    async def test_cancel_pending_http_and_immediate_cancel_clear_sessions(self):
        self.configure(self.api, self.native())
        entered = asyncio.Event()
        async def handler(r):
            entered.set()
            await asyncio.Event().wait()
        self.handler = handler
        ident, turn, q = await self.begin()
        await entered.wait()
        await self.service.call('turn/interrupt', {'threadId': ident, 'turnId': turn})
        events = await self.collect(q)
        self.assertEqual(events[-1]['params']['turn']['status'], 'interrupted')
        ident, turn, q = await self.begin()
        await self.service.call('turn/interrupt', {'threadId': ident, 'turnId': turn})
        await self.collect(q)
        self.assertFalse(self.service.turns)
        self.assertFalse(self.service.threads)
        self.assertFalse(self.codex.calls)

    async def test_configuration_routes_protect_keys_validation_and_revision(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1':
                raise HTTPException(403)
        install_ai_providers(app, self.service, protect)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            payload = Settings(providers=[self.api, self.native()]).model_dump()
            self.assertEqual((await client.post('/_assist/ai/settings', json=payload)).status_code, 403)
            r = await client.post('/_assist/ai/settings', json=payload, headers={'X-Book-Assistant': '1'})
            self.assertEqual(r.status_code, 200)
            self.assertNotIn('test-secret', r.text)
            self.assertEqual((await client.get('/_assist/ai/settings')).headers['cache-control'], 'no-store')
            self.assertEqual((await client.post('/_assist/ai/settings', json=payload, headers={'X-Book-Assistant': '1'})).status_code, 409)
            payload['providers'][0]['timeout'] = 'test-secret'
            r = await client.post('/_assist/ai/settings', json=payload, headers={'X-Book-Assistant': '1'})
            self.assertEqual(r.status_code, 400)
            self.assertNotIn('test-secret', r.text)

    async def test_discover_codex_pages_uses_model_slug_and_never_generates(self):
        async def listing(method, params, **kwargs):
            self.assertEqual(method, 'model/list')
            self.assertFalse(params['includeHidden'])
            if params.get('cursor'):
                return {'data': [{'id': 'ui-two', 'model': 'small'}, {'model': 'hidden', 'hidden': True}], 'nextCursor': None}
            return {'data': [{'id': 'ui-one', 'model': 'large', 'displayName': 'Large', 'isDefault': True}], 'nextCursor': 'page-two'}
        self.codex.call = listing
        result = await self.service.list_models(self.native())
        self.assertEqual([m['id'] for m in result['models']], ['large', 'small'])
        self.assertTrue(result['models'][0]['is_default'])
        self.assertEqual(self.service.settings.revision, 0)

    async def test_discover_saved_and_draft_credentials_are_not_persisted_or_forwarded_to_new_hosts(self):
        self.configure(self.api, self.native())
        before = self.service.path.read_bytes()
        self.handler = lambda r: httpx.Response(200, json={'data': [{'id': 'one'}, {'id': 'one'}, {'id': None}, {'id': 'two'}]})
        draft = self.api.model_copy(update={'api_key': None, 'model': ''})
        result = await self.service.list_models(draft)
        self.assertEqual([m['id'] for m in result['models']], ['one', 'two'])
        self.assertEqual(str(self.requests[-1].url), 'http://api.test/v1/models')
        self.assertEqual(self.requests[-1].method, 'GET')
        self.assertEqual(self.requests[-1].headers['Authorization'], 'Bearer test-secret')
        draft.base_url = 'http://new.test/v1'
        with self.assertRaises(HTTPException) as error:
            await self.service.list_models(draft)
        self.assertEqual(error.exception.status_code, 400)
        self.assertEqual(len(self.requests), 1)
        draft.api_key = 'new-secret'
        await self.service.list_models(draft)
        self.assertEqual(self.requests[-1].headers['Authorization'], 'Bearer new-secret')
        draft.clear_key = True
        await self.service.list_models(draft)
        self.assertNotIn('Authorization', self.requests[-1].headers)
        self.assertEqual(self.service.path.read_bytes(), before)

    async def test_discover_failures_are_bounded_and_never_echo_upstream_secrets(self):
        for response in [httpx.Response(401, text='test-secret'), httpx.Response(404, text='test-secret'),
                         httpx.Response(302, headers={'Location': 'http://new.test'}),
                         httpx.Response(200, text='test-secret'), httpx.Response(200, json={'error': 'test-secret'}),
                         httpx.Response(200, content=b' ' * 2_000_001)]:
            with self.subTest(code=response.status_code, size=len(response.content)):
                self.handler = lambda r: response
                with self.assertRaises(HTTPException) as error:
                    await self.service.list_models(self.api)
                self.assertEqual(error.exception.status_code, 502)
                self.assertNotIn('test-secret', error.exception.detail)
        self.assertEqual(len(self.requests), 6)
        self.codex.fail = True
        with self.assertRaises(HTTPException) as error:
            await self.service.list_models(self.native())
        self.assertNotIn('private upstream', error.exception.detail)

    async def test_connection_can_save_without_a_model_but_selected_feature_requires_one(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1':
                raise HTTPException(403)
        install_ai_providers(app, self.service, protect)
        self.handler = lambda r: httpx.Response(200, json={'data': []})
        payload = self.api.model_dump(); payload['model'] = ''
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            self.assertEqual((await client.post('/_assist/ai/models', json=payload)).status_code, 403)
            headers = {'X-Book-Assistant': '1'}
            result = await client.post('/_assist/ai/models', json=payload, headers=headers)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.headers['cache-control'], 'no-store')
            self.assertEqual(result.json()['models'], [])
            self.assertFalse(self.service.path.exists())
            saved = await client.post('/_assist/ai/settings', json={'providers': [payload, self.native().model_dump()]}, headers=headers)
            self.assertEqual(saved.status_code, 200)
            selected = await client.post('/_assist/ai/settings', json={'revision': 1, 'providers': [payload, self.native().model_dump()], 'preferred': {'grade': 'local'}}, headers=headers)
            self.assertEqual(selected.status_code, 400)
            selected = await client.post('/_assist/ai/settings', json={'revision': 1, 'providers': [payload, self.native().model_dump()], 'preferred': {'grade': 'local'}, 'feature_settings': {'grade': {'local': {'model': 'grade-model'}}}}, headers=headers)
            self.assertEqual(selected.status_code, 200)
            payload['base_url'] = 'https://api.test/v1?key=test-secret'
            bad = await client.post('/_assist/ai/models', json=payload, headers=headers)
            self.assertEqual(bad.status_code, 400)
            self.assertNotIn('test-secret', bad.text)

    async def test_partial_draft_survives_restart_without_changing_active_routing(self):
        partial=self.api.model_dump();partial.update(name='',model='',base_url='http://api.test/v1')
        value=DraftSettings(providers=[self.native().model_dump(),partial])
        self.service.save_draft(value)
        self.assertEqual(len(self.service.settings.providers),1)
        self.assertFalse(self.service.path.exists())
        reopened=AIProviders(self.temp.name,self.store.db,Codex())
        try:
            public=reopened.public_draft()
            self.assertEqual(public['settings']['providers'][1]['model'],'')
            self.assertTrue(public['settings']['providers'][1]['has_key'])
            self.assertNotIn('test-secret',json.dumps(public))
            self.assertNotIn('key_base_url',json.dumps(public))
            self.assertEqual(reopened.resolve_key(self.api.model_copy(update={'api_key':None})),'test-secret')
        finally:await reopened.close()

    async def test_apply_restored_draft_retains_secret_and_stale_tabs_cannot_replace_it(self):
        value=DraftSettings(providers=[self.native().model_dump(),self.api.model_dump()])
        self.service.save_draft(value)
        with self.assertRaises(HTTPException) as error:self.service.save_draft(value)
        self.assertEqual(error.exception.status_code,409)
        public=self.service.public_draft()['settings']
        for p in public['providers']:p.pop('has_key')
        self.service.save(Settings.model_validate(public))
        self.assertEqual(self.service.settings.providers[1].api_key,'test-secret')
        self.assertIsNone(self.service.public_draft())
        self.assertFalse(self.service.draft_path.exists())
        with self.assertRaises(HTTPException):self.service.save_draft(value)

    async def test_draft_keeps_key_bound_to_original_address_until_explicit_replacement(self):
        value=DraftSettings(providers=[self.native().model_dump(),self.api.model_dump()])
        self.service.save_draft(value)
        value.draft_revision=1;value.providers[1].api_key=None;value.providers[1].base_url='http://new.test/v1'
        self.service.save_draft(value)
        changed=self.api.model_copy(update={'api_key':None,'base_url':'http://new.test/v1'})
        with self.assertRaises(HTTPException):await self.service.list_models(changed)
        self.assertFalse(self.requests)
        self.assertEqual(self.service.resolve_key(self.api.model_copy(update={'api_key':None})),'test-secret')
        value.draft_revision=2;value.providers[1].clear_key=True
        self.service.save_draft(value)
        self.assertIsNone(self.service.resolve_key(changed))

    async def test_draft_api_is_protected_write_only_and_invalid_input_never_echoes_key(self):
        app=FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_ai_providers(app,self.service,protect)
        payload=DraftSettings(providers=[self.native().model_dump(),self.api.model_dump()]).model_dump()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
            self.assertEqual((await client.post('/_assist/ai/draft',json=payload)).status_code,403)
            result=await client.post('/_assist/ai/draft',json=payload,headers={'X-Book-Assistant':'1'})
            self.assertEqual(result.status_code,200)
            self.assertNotIn('test-secret',result.text)
            self.assertEqual(result.headers['cache-control'],'no-store')
            self.assertNotIn('test-secret',(await client.get('/_assist/ai/settings')).text)
            payload['providers'][1]['timeout']='test-secret'
            result=await client.post('/_assist/ai/draft',json=payload,headers={'X-Book-Assistant':'1'})
            self.assertEqual(result.status_code,400)
            self.assertNotIn('test-secret',result.text)


if __name__ == '__main__':
    unittest.main()
