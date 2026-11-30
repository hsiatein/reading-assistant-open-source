"""rust-analyzer for editor intelligence; rustc metadata checks never execute main()."""
import asyncio
import json
import logging
import os
import re
import shutil
import time
from pathlib import Path
from protocol import Protocol


def content(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return '\n'.join(content(v) for v in value)
    return str(value.get('value', '')) if isinstance(value, dict) else ''


def column(text, units):
    return len(text.encode('utf-16-le')[:units * 2].decode('utf-16-le', errors='ignore'))


class LanguageService:
    def __init__(self, root, allocate, folder_for, options, kill, environment, compiler_args):
        self.allocate, self.folder_for, self.options, self.kill = allocate, folder_for, options, kill
        self.environment, self.compiler_args = environment, compiler_args
        self.lock = asyncio.Lock()
        self.process = self.rpc = self.folder = self.uid = None
        self.version, self.code, self.last_used = 0, None, 0
        self.tasks, self.errors = [], ''
        self.index_ready = asyncio.Event()

    async def start(self):
        if self.process and self.process.returncode is None:
            return
        await self.close()
        self.uid = self.allocate()
        self.folder = self.folder_for('language-' + str(self.uid), self.uid)
        for name in ('Cargo.toml', 'Cargo.lock'):
            shutil.copyfile('/opt/rust-libs/' + name, self.folder / name)
            (self.folder / name).chmod(0o644)
        (self.folder / 'main.rs').write_text('fn main() {}\n')
        (self.folder / 'main.rs').chmod(0o644)
        self.uri = (self.folder / 'main.rs').as_uri()
        cargo_home = self.folder / 'cargo-home'
        cargo_home.mkdir(mode=0o700)
        os.chown(cargo_home, self.uid, self.uid)
        (cargo_home / 'registry').symlink_to('/usr/local/cargo/registry')
        options = self.options(self.folder, self.uid)
        options['env']['CARGO_HOME'] = str(cargo_home)
        self.index_ready.clear()
        self.process = await asyncio.create_subprocess_exec(self.environment['analyzer'],
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, **options)
        self.rpc = Protocol(self.process.stdout, self.process.stdin)
        self.tasks = [asyncio.create_task(self.events()), asyncio.create_task(self.stderr())]
        await self.rpc.call('initialize', {'processId': None, 'rootUri': self.folder.as_uri(),
            'capabilities': {'window': {'workDoneProgress': True}, 'workspace': {'configuration': False},
                'experimental': {'serverStatusNotification': True}, 'textDocument': {
                    'completion': {'completionItem': {'snippetSupport': False}},
                    'hover': {'contentFormat': ['plaintext']},
                    'signatureHelp': {'signatureInformation': {'documentationFormat': ['plaintext']}}}},
            'initializationOptions': {'numThreads': 2, 'cachePriming': {'numThreads': 2},
                'cargo': {'buildScripts': {'enable': False}, 'allTargets': False, 'extraArgs': ['--offline', '--locked']},
                'procMacro': {'enable': False}, 'checkOnSave': False,
                'completion': {'autoimport': {'enable': False}}},
            'workspaceFolders': [{'uri': self.folder.as_uri(), 'name': 'Reader'}]}, timeout=60)
        await self.rpc.notify('initialized', {})
        await asyncio.wait_for(self.index_ready.wait(), 60)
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
            if message.get('method') == 'experimental/serverStatus':
                if message.get('params', {}).get('quiescent'):
                    self.index_ready.set()
                else:
                    self.index_ready.clear()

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

    async def diagnostics(self, code):
        uid = self.allocate()
        folder = self.folder_for('check-' + str(uid), uid)
        source = folder / 'main.rs'
        source.write_text(code)
        source.chmod(0o644)
        process = None
        try:
            process = await asyncio.create_subprocess_exec(*self.compiler_args(source, folder, metadata=True),
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
                **self.options(folder, uid))
            async def read():
                output = bytearray()
                while chunk := await process.stderr.read(4096):
                    output.extend(chunk)
                    if len(output) > 512 * 1024:
                        raise ValueError('compiler diagnostics too large')
                await process.wait()
                return output
            raw = await asyncio.wait_for(read(), 45)
            diagnostics = []
            for line in raw.splitlines():
                item = json.loads(line)
                if item.get('level') not in ('error', 'warning'):
                    continue
                spans = [s for s in item.get('spans', []) if s.get('is_primary') and s.get('file_name') == str(source)]
                if not spans:
                    continue
                span = spans[0]
                def position(offset):
                    prefix = code.encode()[:offset].decode(errors='ignore')
                    return prefix.count('\n') + 1, len(prefix.rsplit('\n', 1)[-1])
                a, b = position(span['byte_start']), position(span['byte_end'])
                diagnostics.append({'line': a[0], 'column': a[1], 'end_line': b[0], 'end_column': b[1],
                    'message': item['message'][:500], 'severity': item['level']})
            return {'diagnostics': diagnostics[:80]}
        finally:
            self.kill(uid)
            if process:
                await process.wait()
            shutil.rmtree(folder, ignore_errors=True)

    async def analyze(self, body):
        if self.lock.locked():
            return {'unavailable': True, 'detail': 'Rust 智能提示正在准备，请稍后重试。'}
        async with self.lock:
            self.last_used = time.monotonic()
            try:
                if body.kind == 'diagnostics':
                    return await self.diagnostics(body.code)
                await self.start()
                if body.code != self.code:
                    self.version += 1
                    if self.code is None:
                        await self.rpc.notify('textDocument/didOpen', {'textDocument': {
                            'uri': self.uri, 'languageId': 'rust', 'version': self.version, 'text': body.code}})
                    else:
                        await self.rpc.notify('textDocument/didChange', {'textDocument': {'uri': self.uri, 'version': self.version},
                            'contentChanges': [{'text': body.code}]})
                    self.code = body.code
                lines = body.code.split('\n')
                params = {'textDocument': {'uri': self.uri}, 'position': {
                    'line': body.line - 1, 'character': len(lines[body.line - 1][:body.column].encode('utf-16-le')) // 2}}
                if body.kind == 'complete':
                    result = await self.rpc.call('textDocument/completion', {**params, 'context': {'triggerKind': 1}})
                    items = result.get('items', []) if isinstance(result, dict) else result or []
                    word = re.search(r'\w+$', lines[body.line - 1][:body.column])
                    prefix = word.group().casefold() if word else ''
                    items.sort(key=lambda item: (not item.get('label', '').casefold().startswith(prefix), item.get('sortText', item.get('label', ''))))
                    rows = []
                    for item in items[:150]:
                        # Autoimports and snippets require edits the plain completion UI cannot apply.
                        if item.get('additionalTextEdits') or item.get('insertTextFormat') == 2:
                            continue
                        edit = item.get('textEdit', {})
                        rows.append({'label': item.get('label', '')[:200], 'detail': item.get('detail', '')[:300],
                            'type': {2: 'function', 3: 'function', 7: 'class', 9: 'module', 14: 'keyword'}.get(item.get('kind'), 'instance'),
                            'insertText': edit.get('newText', item.get('insertText', item.get('label', '')))[:1000]})
                    return {'items': rows}
                if body.kind == 'hover':
                    result = await self.rpc.call('textDocument/hover', params)
                    return {'info': [{'label': 'Rust', 'doc': content(result.get('contents'))[:3500]}] if result else []}
                if body.kind == 'signature':
                    result = await self.rpc.call('textDocument/signatureHelp', params) or {}
                    signatures = []
                    for sig in result.get('signatures', [])[:3]:
                        label = sig.get('label', '')
                        parameters = [p.get('label', '') for p in sig.get('parameters', [])]
                        parameters = [label[p[0]:p[1]] if isinstance(p, list) else p for p in parameters]
                        signatures.append({'label': label[:1200], 'parameters': parameters,
                            'active': sig.get('activeParameter', result.get('activeParameter', 0)), 'doc': content(sig.get('documentation'))[:1600]})
                    return {'signatures': signatures}
                result = await self.rpc.call('textDocument/definition', params) or []
                if isinstance(result, dict):
                    result = [result]
                targets = []
                for item in result[:10]:
                    if item.get('uri', item.get('targetUri')) != self.uri:
                        continue
                    pos = item.get('range', item.get('targetSelectionRange'))['start']
                    if pos['line'] < len(lines):
                        targets.append({'line': pos['line'] + 1, 'column': column(lines[pos['line']], pos['character']), 'name': '本页定义'})
                return {'targets': targets}
            except Exception as error:
                logging.warning('Rust language service failed (%s): %s', type(error).__name__, self.errors[-1500:])
                await self.close()
                return {'unavailable': True, 'detail': 'Rust 智能提示暂时不可用，可稍后重试；运行不受影响。'}
            finally:
                self.last_used = time.monotonic()
