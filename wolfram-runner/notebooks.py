"""Persistent native Wolfram exercise kernels on the Windows workstation."""
import base64
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import time
import uuid

from runtime import JobObject, ROOT
from symbols import SYMBOLS, analysis

KEY = re.compile(r'^[a-f0-9]{32}$')
NAME = re.compile(r'^[A-Za-z][A-Za-z0-9_-]{0,63}\.(json|csv|txt)$')


def driver():
    # Reuse the same held-expression validation as the existing math-only tool.
    source = (ROOT / 'evaluate.wls').read_text(encoding='utf-8')
    source = source[source.index('request ='):source.index('End[];')]
    source = source.replace('Exit[0]', 'Throw[Null, "ReaderResult"]')
    source = source.replace('768*1024*1024', '768*1024*1024')
    return '''Begin["ReadingAssistant`"];
exchangeNameQ[n_] := StringQ[n] && StringMatchQ[n, RegularExpression["[A-Za-z][A-Za-z0-9_-]{0,63}\\\\.(json|csv|txt)"]];
Global`ReaderPublish[n_String, data_] := If[exchangeNameQ[n], Export[FileNameJoin[{"exchange", n}], data, Switch[FileExtension[n], "json", "RawJSON", "csv", "CSV", _, "Text"]], $Failed];
Global`ReaderLoad[n_String] := If[exchangeNameQ[n], Import[FileNameJoin[{"exchange", n}], Switch[FileExtension[n], "json", "RawJSON", "csv", "CSV", _, "Text"]], $Failed];
Protect[Global`ReaderPublish, Global`ReaderLoad];
evaluate[] := Catch[
''' + source + '''
, "ReaderResult"];
Export["kernel.ready", "ready", "Text"];
While[True,
  If[FileExistsQ["request.ready"],
    DeleteFile["request.ready"];
    CheckAbort[evaluate[], Export["result.json", <|"ok" -> False, "detail" -> "Evaluation aborted"|>, "RawJSON"]];
    Export["result.ready", "ready", "Text"];
  ];
  Pause[0.05];
];
End[];
'''


class Notebooks:
    def __init__(self, runtime):
        self.runtime = runtime
        self.sessions = {}
        self.cancelled = {}
        self.lock = threading.RLock()
        self.closed = threading.Event()
        self.idle = max(60, int(os.getenv('NOTEBOOK_IDLE_SECONDS', '3600')))
        threading.Thread(target=self.sweep, daemon=True).start()

    def close(self):
        self.closed.set()
        with self.lock:
            for item in list(self.sessions.values()): self.dispose(item)
            self.sessions.clear()

    def dispose(self, item):
        item['stop'].set()
        if item.get('job'): item['job'].close()
        if item.get('process') and item['process'].poll() is None:
            item['process'].kill()
            try: item['process'].wait(timeout=4)
            except subprocess.TimeoutExpired: pass
        if item.get('folder'): shutil.rmtree(item['folder'], ignore_errors=True)

    def sweep(self):
        while not self.closed.wait(30):
            with self.lock:
                for key, item in list(self.sessions.items()):
                    if not item['busy'] and time.monotonic()-item['touched'] > self.idle:
                        self.dispose(item); self.sessions.pop(key, None)

    def state(self, item):
        if not item: return {'language': 'wolfram', 'state': 'absent', 'idle_seconds': self.idle}
        return {'language': 'wolfram', 'generation': item['generation'], 'count': item['count'],
                'state': 'busy' if item['busy'] else 'idle', 'current': item['current'], 'idle_seconds': self.idle,
                'expires_in': max(0, int(self.idle-(time.monotonic()-item['touched']))),
                'interrupt_resets_kernel': True}

    def obtain(self, key):
        item = self.sessions.get(key)
        if item and item.get('process') and item['process'].poll() is not None:
            self.dispose(item); self.sessions.pop(key, None); item = None
        if not item:
            if len(self.sessions) >= 3: raise BlockingIOError('Wolfram 已打开 3 个习题内核；请关闭不使用的内核。')
            generation = uuid.uuid4().hex
            folder = self.runtime.data / ('notebook-' + generation); folder.mkdir()
            (folder / 'exchange').mkdir()
            (folder / 'driver.wls').write_text(driver(), encoding='utf-8')
            (folder / 'allowed.json').write_text(json.dumps(sorted(SYMBOLS)), encoding='utf-8')
            item = {'generation': generation, 'count': 0, 'busy': False, 'current': None, 'results': {},
                    'folder': folder, 'stop': threading.Event(), 'touched': time.monotonic(), 'process': None, 'job': None}
            self.sessions[key] = item
        item['touched'] = time.monotonic()
        return item

    def request(self, path, body, mutation):
        parts = path.strip('/').split('/')
        if len(parts) < 2 or not KEY.fullmatch(parts[1]): raise KeyError()
        key = parts[1]; action = parts[2] if len(parts) > 2 else ''
        with self.lock:
            item = self.sessions.get(key)
            if not mutation and not action:
                if item and item.get('process') and item['process'].poll() is not None and not item['busy']:
                    self.dispose(item); self.sessions.pop(key, None); item = None
                return self.state(item)
            if not mutation and action == 'runs' and len(parts) == 4:
                return json.loads(json.dumps(item['results'][parts[3]]))
            if mutation and action in ('close', 'interrupt'):
                request_id=body.get('request_id')
                if action=='interrupt' and request_id:
                    if not isinstance(request_id,str) or not KEY.fullmatch(request_id):raise ValueError('请求 ID 无效。')
                    self.cancelled[key,request_id]=time.monotonic()
                    for token,when in list(self.cancelled.items()):
                        if time.monotonic()-when>600:self.cancelled.pop(token,None)
                    if item and item['current']!=request_id:return {'state':'cancelled'}
                if item:
                    if action == 'interrupt' and item['busy']:
                        item['stop'].set()
                        if item.get('job'): item['job'].close()
                        return {'state': 'interrupting', 'detail': '原生 Wolfram 中断会关闭内核；代码与输出保留，变量将清空。'}
                    if action == 'close':
                        self.sessions.pop(key, None); self.dispose(item)
                return {'state': 'absent' if action == 'close' else 'idle'}
            if mutation and action == 'complete':
                code, cursor = body.get('code', ''), body.get('cursor', 0)
                if not isinstance(code, str) or len(code) > 60000 or type(cursor) is not int or not 0 <= cursor <= len(code): raise ValueError('补全参数无效。')
                prefix = code[:cursor]; line = prefix.count('\n')+1; column = len(prefix.rsplit('\n', 1)[-1])
                data = analysis({'kind': 'complete', 'code': code, 'line': line, 'column': column})
                word = re.search(r'[A-Za-z0-9]*$', prefix).group()
                return {'matches': [i.get('insertText') or i['label'] for i in data.get('items', [])], 'cursor_start': cursor-len(word), 'cursor_end': cursor}
            if action == 'exchange':
                name = body.get('name', '') if mutation else parts[3] if len(parts) == 4 else ''
                if not NAME.fullmatch(name): raise ValueError('共享文件名无效。')
                item = self.obtain(key)
                if item['busy']: raise BlockingIOError('请在运行结束后交换数据。')
                target = item['folder'] / 'exchange' / name
                if mutation:
                    content = body.get('content')
                    if not isinstance(content, str) or len(content.encode()) > 1024**2: raise ValueError('共享数据请小于 1 MB。')
                    target.write_text(content, encoding='utf-8')
                    return {'name': name, 'path': 'exchange/' + name}
                if not target.is_file() or target.stat().st_size > 1024**2: raise ValueError('共享文件不存在或过大。')
                return {'name': name, 'content': target.read_text(encoding='utf-8-sig')}
            if mutation and action == 'execute':
                code, request_id, seconds = body.get('code'), body.get('request_id'), body.get('timeout', 90)
                if not isinstance(code, str) or not code.strip() or len(code) > 60000: raise ValueError('请输入 60000 字以内的代码。')
                if not isinstance(request_id, str) or not KEY.fullmatch(request_id): raise ValueError('请求 ID 无效。')
                if (key,request_id) in self.cancelled:raise ValueError('该单元格已取消，不会执行。')
                if type(seconds) is not int or not 1 <= seconds <= 300: raise ValueError('时限无效。')
                item = self.obtain(key)
                if request_id in item['results']: return item['results'][request_id]
                if item['busy']: raise BlockingIOError('Wolfram 习题内核正在运行。')
                while len(item['results']) >= 32: item['results'].pop(next(iter(item['results'])))
                item['busy'] = True; item['current'] = request_id; item['count'] += 1
                row = {'id': request_id, 'status': 'running', 'outputs': [], 'count': item['count'],
                       'generation': item['generation'], 'detail': '', 'revision': 1}
                item['results'][request_id] = row
                threading.Thread(target=self.run, args=(item, row, code, seconds), daemon=True).start()
                return dict(row)
        raise KeyError()

    def run(self, item, row, code, seconds):
        folder = item['folder']
        try:
            if not item['process']:
                env = dict(os.environ)
                for name in ('WOLFRAMINIT', 'MATHKERNELINIT'): env.pop(name, None)
                process = subprocess.Popen([str(self.runtime.kernel), '-noinit', '-noprompt', '-noicon', '-script', str(folder / 'driver.wls')],
                    cwd=folder, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
                item['process'] = process; item['job'] = JobObject(process)
                deadline = time.monotonic()+40
                while not (folder / 'kernel.ready').exists():
                    if process.poll() is not None or time.monotonic() > deadline: raise RuntimeError('Wolfram 内核启动失败。')
                    if item['stop'].wait(.08): raise InterruptedError()
            (folder / 'result.ready').unlink(missing_ok=True)
            (folder / 'result.json').unlink(missing_ok=True)
            (folder / 'request.json').write_text(json.dumps({'code': code, 'timeout_seconds': seconds}, ensure_ascii=False), encoding='utf-8')
            (folder / 'request.ready').write_text('ready')
            deadline = time.monotonic()+seconds+25
            while not (folder / 'result.ready').exists():
                if item['stop'].wait(.08): raise InterruptedError()
                if item['process'].poll() is not None: raise RuntimeError('Wolfram 内核意外退出；下次运行会建立新内核。')
                if time.monotonic() > deadline: raise TimeoutError('Wolfram 达到时限，内核已关闭。')
            result = json.loads((folder / 'result.json').read_text(encoding='utf-8-sig'))
            outputs = []
            if result.get('output'): outputs.append({'type': 'stream', 'name': 'stdout', 'text': result['output'][:96000]})
            for tex in result.get('latex', [])[:8]: outputs.append({'type': 'display', 'data': {'text/latex': '$$'+tex+'$$'}})
            for number in result.get('figures', [])[:4]:
                if type(number) is int and 1 <= number <= 4:
                    file = folder / f'figure-{number}.png'
                    if file.exists() and file.stat().st_size <= 8*1024**2:
                        data = file.read_bytes()
                        if data.startswith(b'\x89PNG\r\n\x1a\n'): outputs.append({'type': 'display', 'data': {'image/png': base64.b64encode(data).decode()}})
            with self.lock: row.update(status='finished' if result.get('ok') else 'error', detail=result.get('detail', ''), outputs=outputs, variables=result.get('variables', []), revision=2)
        except BaseException as error:
            detail = 'Wolfram 已中断并关闭内核；代码与历史输出保留，变量已清空。' if isinstance(error, InterruptedError) else str(error)[:600] or 'Wolfram 执行失败。'
            with self.lock:
                row.update(status='interrupted' if isinstance(error, InterruptedError) else 'error', detail=detail, revision=2)
                if item.get('job'): item['job'].close()
        finally:
            with self.lock: item['busy'] = False; item['current'] = None; item['touched'] = time.monotonic()
