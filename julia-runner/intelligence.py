"""Translate editor requests to Julia's static language server, in a separate unprivileged process."""
import asyncio
import shutil
import logging
import re
import time
from protocol import Protocol


def content(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return '\n'.join(content(v) for v in value)
    if isinstance(value, dict):
        return str(value.get('value', ''))
    return ''


def utf16_to_column(text, units):
    return len(text.encode('utf-16-le')[:units * 2].decode('utf-16-le', errors='ignore'))


class LanguageService:
    def __init__(self, root, allocate, folder_for, options, kill, julia):
        self.root, self.allocate, self.folder_for, self.options, self.kill, self.julia = root, allocate, folder_for, options, kill, julia
        self.lock = asyncio.Lock()
        self.process = self.rpc = self.folder = self.uid = None
        self.version = 0
        self.code = None
        self.diagnostics = []
        self.diagnostic_version = -1
        self.last_used = 0
        self.tasks = []
        self.errors = ''
        self.index_ready = asyncio.Event()

    async def start(self):
        if self.process and self.process.returncode is None:
            return
        await self.close()
        self.uid = self.allocate()
        self.folder = self.folder_for('language-' + str(self.uid), self.uid)
        self.uri = (self.folder / 'main.jl').as_uri()
        self.index_ready.clear()
        self.process = await asyncio.create_subprocess_exec(self.julia, '--startup-file=no', '--history-file=no',
            '--threads=1', '/runner/language.jl', stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE, **self.options(self.folder, self.uid))
        self.rpc = Protocol(self.process.stdout, self.process.stdin)
        self.tasks = [asyncio.create_task(self.events()), asyncio.create_task(self.stderr())]
        await self.rpc.call('initialize', {'processId': None, 'rootUri': self.folder.as_uri(),
            'capabilities': {'window': {'workDoneProgress': True}, 'workspace': {'configuration': False}, 'textDocument': {
                'completion': {'completionItem': {'snippetSupport': False}},
                'hover': {'contentFormat': ['plaintext']}, 'signatureHelp': {'signatureInformation': {'documentationFormat': ['plaintext']}},
                'publishDiagnostics': {'versionSupport': True}}},
            'workspaceFolders': [{'uri': self.folder.as_uri(), 'name': 'Reader'}]}, timeout=90)
        await self.rpc.notify('initialized', {})
        # Initialization responds before the asynchronous package index is available.
        # Wait for its standard LSP progress end, rather than returning incomplete library suggestions.
        await asyncio.wait_for(self.index_ready.wait(), 40)
        self.code, self.version = None, 0
        self.tasks.append(asyncio.create_task(self.expire()))

    async def stderr(self):
        while raw := await self.process.stderr.read(2048):
            self.errors = (self.errors + raw.decode(errors='replace'))[-4000:]

    async def events(self):
        while True:
            message = await self.rpc.events.get()
            if message.get('closed'):
                return
            if message.get('method') == '$/progress':
                value = message.get('params', {}).get('value', {})
                if value.get('kind') == 'begin':
                    self.index_ready.clear()
                elif value.get('kind') == 'end':
                    self.index_ready.set()
            if message.get('method') == 'textDocument/publishDiagnostics':
                params = message.get('params', {})
                if params.get('uri') == self.uri:
                    self.diagnostics = params.get('diagnostics', [])[:80]
                    self.diagnostic_version = params.get('version', self.version)

    async def close(self):
        current = asyncio.current_task()
        for task in self.tasks:
            if task is not current:
                task.cancel()
        if self.uid:
            self.kill(self.uid)
        if self.process:
            await self.process.wait()
        if self.rpc:
            await self.rpc.close()
        if self.folder:
            shutil.rmtree(self.folder, ignore_errors=True)
        self.tasks = []
        self.process = self.rpc = self.uid = self.folder = None

    async def expire(self):
        while True:
            await asyncio.sleep(30)
            if not self.lock.locked() and time.monotonic() - self.last_used > 180:
                await self.close()
                return

    async def analyze(self, body):
        # One shared language server is enough for this single-user application; document changes are serialized.
        if self.lock.locked():
            return {'unavailable': True, 'detail': 'Julia 智能提示正在准备，请稍后重试。'}
        async with self.lock:
            self.last_used = time.monotonic()
            try:
                await self.start()
                if body.code != self.code:
                    self.version += 1
                    self.diagnostics = []
                    self.diagnostic_version = -1
                    if self.code is None:
                        await self.rpc.notify('textDocument/didOpen', {'textDocument': {
                            'uri': self.uri, 'languageId': 'julia', 'version': self.version, 'text': body.code}})
                    else:
                        await self.rpc.notify('textDocument/didChange', {'textDocument': {'uri': self.uri, 'version': self.version},
                                                                    'contentChanges': [{'text': body.code}]})
                    self.code = body.code
                lines = body.code.split('\n')
                params = {'textDocument': {'uri': self.uri}, 'position': {
                    'line': body.line-1, 'character': len(lines[body.line-1][:body.column].encode('utf-16-le')) // 2}}
                if body.kind == 'complete':
                    result = await self.rpc.call('textDocument/completion', {**params, 'context': {'triggerKind': 1}})
                    items = result.get('items', []) if isinstance(result, dict) else result or []
                    word = re.search(r'[\w!]+$', lines[body.line-1][:body.column])
                    prefix_text = word.group().casefold() if word else ''
                    items.sort(key=lambda item: (not item.get('label', '').casefold().startswith(prefix_text),
                                                  '.' in item.get('label', ''), item.get('label', '').casefold()))
                    rows = []
                    for item in items[:150]:
                        edit = item.get('textEdit', {})
                        start = edit.get('range', {}).get('start')
                        prefix = body.column - utf16_to_column(lines[body.line-1], start['character']) if start and start['line'] == body.line-1 else None
                        rows.append({'label': item.get('label', '')[:200], 'detail': item.get('detail', '')[:300],
                                     'type': {3: 'function', 9: 'module', 14: 'keyword'}.get(item.get('kind'), 'instance'),
                                     'insertText': edit.get('newText', item.get('insertText', item.get('label', '')))[:1000],
                                     'prefix': prefix})
                    return {'items': rows}
                if body.kind == 'hover':
                    result = await self.rpc.call('textDocument/hover', params)
                    return {'info': [{'label': 'Julia', 'doc': content(result.get('contents'))[:3500]}] if result else []}
                if body.kind == 'signature':
                    result = await self.rpc.call('textDocument/signatureHelp', params) or {}
                    signatures = []
                    for sig in result.get('signatures', [])[:3]:
                        label = sig.get('label', '')
                        parameters = [p.get('label', '') for p in sig.get('parameters', [])]
                        parameters = [label[p[0]:p[1]] if isinstance(p, list) else p for p in parameters]
                        signatures.append({'label': label[:1200], 'parameters': parameters, 'active': sig.get('activeParameter', result.get('activeParameter', 0)),
                                           'doc': content(sig.get('documentation'))[:1600]})
                    return {'signatures': signatures}
                if body.kind == 'definition':
                    result = await self.rpc.call('textDocument/definition', params) or []
                    if isinstance(result, dict):
                        result = [result]
                    targets = []
                    for item in result[:10]:
                        if item.get('uri') != self.uri:
                            continue
                        pos = item['range']['start']
                        targets.append({'line': pos['line']+1, 'column': utf16_to_column(lines[pos['line']], pos['character']), 'name': '本页定义'})
                    return {'targets': targets}
                # A round trip orders diagnostics after document synchronization; give the server's debounce time to publish.
                await self.rpc.call('textDocument/documentSymbol', {'textDocument': {'uri': self.uri}})
                for _ in range(20):
                    if self.diagnostic_version == self.version:
                        break
                    await asyncio.sleep(.1)
                diagnostics = []
                for item in self.diagnostics:
                    a, b = item['range']['start'], item['range']['end']
                    if a['line'] >= len(lines) or b['line'] >= len(lines):
                        continue
                    diagnostics.append({'line': a['line']+1, 'column': utf16_to_column(lines[a['line']], a['character']),
                        'end_line': b['line']+1, 'end_column': utf16_to_column(lines[b['line']], b['character']),
                        'message': item['message'][:500], 'severity': 'error' if item.get('severity') == 1 else 'warning'})
                return {'diagnostics': diagnostics}
            except Exception as error:
                logging.warning('Julia language service failed (%s): %s', type(error).__name__, self.errors[-1500:])
                await self.close()
                return {'unavailable': True, 'detail': 'Julia 智能提示暂时不可用，可稍后重试；运行不受影响。'}
            finally:
                self.last_used = time.monotonic()
