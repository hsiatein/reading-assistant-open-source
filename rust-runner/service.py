"""Compile Rust offline and debug disposable processes through LLDB's DAP adapter."""
import asyncio
import codecs
import io
import json
import logging
import os
import re
from pathlib import Path
import resource
import shutil
import signal
import socket
import stat
import time
import uuid
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from PIL import Image
from protocol import Protocol

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
ROOT = Path('/runs')
SOCKET = '/control/rust.sock'
MAX_AGE = 600
environment = json.loads(Path('/runner/environment.json').read_text())
sessions = {}
lock = asyncio.Lock()
next_uid = 20000


class Start(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str = Field(min_length=1, max_length=60000)
    stdin: str = Field(default='', max_length=16000)
    breakpoints: list[int] = Field(default_factory=list, max_length=200)
    mode: Literal['run', 'debug'] = 'run'


class Command(BaseModel):
    model_config = ConfigDict(extra='forbid')
    action: Literal['continue', 'next', 'step', 'out', 'stop', 'frame', 'breakpoints']
    breakpoints: list[int] | None = Field(default=None, max_length=200)
    frame: int = Field(default=0, ge=0, le=39)


class Analysis(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str = Field(max_length=60000)
    kind: Literal['complete', 'signature', 'hover', 'definition', 'diagnostics']
    line: int = Field(default=1, ge=1, le=2000)
    column: int = Field(default=0, ge=0, le=60000)


def allocate():
    global next_uid
    next_uid += 1
    return next_uid


def limits():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_AS, (4 * 1024**3, 4 * 1024**3))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))
    resource.setrlimit(resource.RLIMIT_NPROC, (96, 96))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024**2, 64 * 1024**2))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def kill_uid(uid):
    for entry in Path('/proc').iterdir():
        if entry.name.isdigit():
            try:
                if entry.stat().st_uid == uid:
                    os.kill(int(entry.name), signal.SIGKILL)
            except (ProcessLookupError, FileNotFoundError, PermissionError):
                pass


def folder_for(name, uid):
    folder = ROOT / name
    folder.mkdir(mode=0o700)
    os.chown(folder, uid, uid)
    return folder


def process_options(folder, uid):
    return dict(cwd=folder, user=uid, group=uid, extra_groups=[], preexec_fn=limits, start_new_session=True,
        env={'PATH': environment['sysroot'] + '/bin:/usr/local/cargo/bin:/usr/bin:/bin',
             'HOME': str(folder), 'TMPDIR': str(folder), 'LANG': 'C.UTF-8', 'RUST_BACKTRACE': '0',
             'RUSTUP_HOME': '/usr/local/rustup', 'CARGO_HOME': '/usr/local/cargo',
             'CARGO_NET_OFFLINE': 'true', 'CARGO_BUILD_JOBS': '2',
             'CARGO_TARGET_DIR': str(folder / 'target')})


def compiler_args(source, folder, metadata=False):
    args = [environment['rustc'], '--edition=2024', '--crate-name', 'reader', str(source),
            '-C', 'opt-level=0', '-C', 'debuginfo=2', '-C', 'dwarf-version=4', '--color=never',
            '-L', 'dependency=/opt/rust-libs/target/debug/deps', '-o', str(folder / ('check.rmeta' if metadata else 'reader'))]
    for name, path in environment['externs'].items():
        args += ['--extern', name + '=' + path]
    if metadata:
        args += ['--emit=metadata', '--error-format=json']
    return args


class Session:
    def __init__(self, body):
        self.id, self.uid = uuid.uuid4().hex, allocate()
        self.folder = folder_for(self.id, self.uid)
        self.source = self.folder / 'main.rs'
        self.source.write_text(body.code, encoding='utf-8')
        self.source.chmod(0o644)
        (self.folder / 'stdin').write_text(body.stdin, encoding='utf-8')
        (self.folder / 'stdin').chmod(0o644)
        figures = self.folder / 'figures'
        figures.mkdir(mode=0o700)
        os.chown(figures, self.uid, self.uid)
        self.lines, self.created = len(body.code.split('\n')), time.monotonic()
        self.state = dict(id=self.id, state='running', line=None, stack=[], locals=[], globals=[], output='',
                          revision=0, detail='Rust 正在编译…', figures=[], selected_frame=0)
        self.process = self.rpc = None
        self.frames, self.figures, self.tasks = [], {}, []
        self.pending, self.thread = False, 0
        self.exit_code = None
        self.debug = body.mode == 'debug' or bool(body.breakpoints)
        self.entry_break = body.mode == 'debug'

    def update(self, **values):
        if self.state['state'] in ('stopped', 'expired') and values.get('state') not in (None, 'stopped', 'expired'):
            return
        self.state.update(values)
        self.state['revision'] += 1

    def append_output(self, text):
        room = 64000 - len(self.state['output'])
        self.update(output=self.state['output'] + text[:room])
        if len(text) > room:
            self.update(state='error', detail='输出已达到 64 KB 上限。')
            kill_uid(self.uid)

    async def pump(self, reader):
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        while chunk := await reader.read(4096):
            self.append_output(decoder.decode(chunk))
        self.append_output(decoder.decode(b'', final=True))

    async def start(self, body):
        self.tasks = [asyncio.create_task(self.run(body)), asyncio.create_task(self.expire())]

    async def run(self, body):
        try:
            if self.state['state'] != 'running':
                return
            self.process = await asyncio.create_subprocess_exec(*compiler_args(self.source, self.folder),
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                **process_options(self.folder, self.uid))
            await self.pump(self.process.stdout)
            code = await self.process.wait()
            if self.state['state'] != 'running':
                return
            if code:
                self.update(state='error', detail='Rust 编译失败，请根据上面的行号和错误说明修改。')
                return
            self.update(detail='')
            if self.debug:
                options = process_options(self.folder, self.uid)
                # Debian's embedded LLDB Python needs both its bindings and distro dependencies.
                options['env']['PYTHONPATH'] = '/usr/lib/llvm-14/lib/python3.11/dist-packages:/usr/lib/python3/dist-packages'
                self.process = await asyncio.create_subprocess_exec('/usr/bin/lldb-vscode-14',
                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                    **options)
                self.rpc = Protocol(self.process.stdout, self.process.stdin, dap=True)
                events = asyncio.create_task(self.events())
                errors = asyncio.create_task(self.pump(self.process.stderr))
                self.tasks += [events, errors]
                await self.configure(body)
                code = await self.process.wait()
                await errors
                if code and self.state['state'] not in ('stopped', 'expired'):
                    logging.warning('Rust LLDB exited with code %s', code)
                if self.state['state'] in ('running', 'paused'):
                    self.update(state='error', detail='Rust 调试器连接结束，程序尚未正常退出。')
            else:
                with (self.folder / 'stdin').open('rb') as stdin:
                    self.process = await asyncio.create_subprocess_exec(str(self.folder / 'reader'), stdin=stdin,
                        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, **process_options(self.folder, self.uid))
                await self.pump(self.process.stdout)
                code = await self.process.wait()
                if self.state['state'] == 'running':
                    self.update(state='finished' if code == 0 else 'error', line=None,
                                detail='' if code == 0 else '程序退出异常；请查看输出或检查资源限制。')
        except Exception as error:
            self.update(state='error', detail='Rust 执行服务：' + str(error)[:400])
        finally:
            kill_uid(self.uid)
            if self.process:
                await self.process.wait()
            self.collect_figures()
            if self.rpc:
                await self.rpc.close()
            for task in self.tasks[2:]:
                task.cancel()
            await asyncio.gather(*self.tasks[2:], return_exceptions=True)
            shutil.rmtree(self.folder, ignore_errors=True)

    async def configure(self, body):
        await self.rpc.call('initialize', {'adapterID': 'rust', 'linesStartAt1': True, 'columnsStartAt1': True,
            'pathFormat': 'path', 'supportsVariableType': True, 'supportsRunInTerminalRequest': False})
        await self.rpc.call('launch', {'program': str(self.folder / 'reader'), 'cwd': str(self.folder),
            'stopOnEntry': False, 'disableASLR': False,
            'initCommands': ['settings set target.disable-aslr false',
                'settings set target.input-path ' + str(self.folder / 'stdin'),
                'command script import /runner/reader_lldb.py']}, timeout=30)
        await self.breakpoints(body.breakpoints)
        if self.entry_break:
            await self.rpc.call('setFunctionBreakpoints', {'breakpoints': [{'name': 'reader::main'}]})
        await self.rpc.call('configurationDone', {})

    async def breakpoints(self, lines):
        if any(n < 1 or n > self.lines for n in lines):
            raise HTTPException(400, '断点行号超出代码范围。')
        result = await self.rpc.call('setBreakpoints', {'source': {'path': str(self.source)},
            'breakpoints': [{'line': n} for n in lines]})
        ids = [int(p['id']) for p in result.get('breakpoints', []) if p.get('id') is not None]
        if ids:
            await self.rpc.call('evaluate', {'context': 'repl', 'expression': '`script reader_lldb.single_locations(' + json.dumps(ids) + ')'})
        self.update(breakpoints=[{'line': p.get('line'), 'verified': bool(p.get('verified'))} for p in result.get('breakpoints', [])])

    async def inspect(self, selected=0):
        trace = await self.rpc.call('stackTrace', {'threadId': self.thread, 'startFrame': 0, 'levels': 40})
        frames = trace.get('stackFrames', [])[:40]
        self.frames = [f for f in frames if f.get('source', {}).get('path') == str(self.source)] or frames[:1]
        if not self.frames:
            return
        selected = min(selected, len(self.frames) - 1)
        scope_data = await self.rpc.call('scopes', {'frameId': self.frames[selected]['id']})
        locals_, globals_ = [], []
        for scope in scope_data.get('scopes', [])[:3]:
            if 'register' in scope['name'].lower():
                continue
            values = await self.rpc.call('variables', {'variablesReference': scope['variablesReference'], 'start': 0, 'count': 80})
            rows = []
            for v in values.get('variables', [])[:80]:
                value = str(v.get('value', ''))
                # Expand one bounded level so vectors and structs show useful values.
                if 'local' in scope['name'].lower() and v.get('variablesReference') and not value.lstrip().startswith('"') and ('size=' in value or ' @ ' in value or value == ''):
                    count = 12
                    size = re.search(r'(?:^|\s)size=(\d+)', value)
                    if size:
                        count = min(count, int(size.group(1)))
                    for field in ('indexedVariables', 'namedVariables'):
                        if v.get(field) is not None:
                            count = min(count, int(v[field]))
                    children = await self.rpc.call('variables', {'variablesReference': v['variablesReference'], 'start': 0, 'count': count}) if count else {}
                    parts = [str(c.get('name', ''))[:80] + '=' + str(c.get('value', ''))[:120]
                             for c in children.get('variables', [])[:12]]
                    if parts:
                        value += ' {' + ', '.join(parts) + '}'
                rows.append({'name': str(v.get('name', ''))[:150], 'type': str(v.get('type', ''))[:150], 'value': value[:1600]})
            (locals_ if 'local' in scope['name'].lower() else globals_).extend(rows)
        self.update(state='paused', line=self.frames[selected].get('line'), selected_frame=selected,
            stack=[{'name': f['name'], 'line': f.get('line', 0)} for f in self.frames], locals=locals_, globals=globals_)
        self.collect_figures()

    async def events(self):
        try:
            while True:
                message = await self.rpc.events.get()
                if message.get('closed'):
                    return
                kind, body = message.get('event'), message.get('body', {})
                if kind == 'output' and body.get('category') in ('stdout', 'stderr'):
                    self.append_output(body.get('output', ''))
                elif kind == 'stopped':
                    self.pending = True
                    self.thread = body.get('threadId', self.thread)
                    if self.entry_break:
                        await self.rpc.call('setFunctionBreakpoints', {'breakpoints': []})
                        self.entry_break = False
                    self.update(reason=body.get('reason'), detail=str(body.get('description', ''))[:500] if body.get('reason') == 'exception' else '')
                    await self.inspect()
                    self.pending = False
                elif kind == 'exited':
                    self.exit_code = body.get('exitCode', 1)
                elif kind == 'terminated':
                    self.collect_figures()
                    self.update(state='finished' if self.exit_code == 0 else 'error', line=None,
                        detail='' if self.exit_code == 0 else 'Rust 程序异常退出，请查看输出。')
                    try:
                        await self.rpc.call('disconnect', {'terminateDebuggee': True}, timeout=5)
                    except (ConnectionError, TimeoutError):
                        pass
                    return
        except Exception as error:
            self.update(state='error', detail='Rust 调试连接：' + str(error)[:300])
            kill_uid(self.uid)
        finally:
            self.pending = False

    def collect_figures(self):
        try:
            directory = os.open(self.folder / 'figures', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        except OSError:
            return
        try:
            for number in range(1, 5):
                try:
                    fd = os.open(f'{number}.png', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                    with os.fdopen(fd, 'rb') as source:
                        info = os.fstat(source.fileno())
                        if not stat.S_ISREG(info.st_mode) or info.st_size > 4 * 1024**2:
                            continue
                        raw = source.read(4 * 1024**2 + 1)
                    if not raw.startswith(b'\x89PNG\r\n\x1a\n'):
                        continue
                    with Image.open(io.BytesIO(raw)) as picture:
                        if picture.width * picture.height > 4_000_000:
                            continue
                        out = io.BytesIO()
                        picture.convert('RGB').save(out, 'PNG')
                        self.figures[str(number)] = out.getvalue()
                except (OSError, ValueError, Image.DecompressionBombError):
                    pass
        finally:
            os.close(directory)
        self.update(figures=list(self.figures))

    async def expire(self):
        await asyncio.sleep(MAX_AGE)
        if self.state['state'] in ('running', 'paused'):
            self.update(state='expired', detail='会话已到 10 分钟上限，草稿保留。')
            kill_uid(self.uid)
        sessions.pop(self.id, None)


@app.get('/healthz')
async def health():
    return {'ready': True, 'rust': environment['rust'], 'libraries': environment['libraries'], 'network': False,
            'cpu_seconds': 120, 'session_seconds': MAX_AGE, 'edition': '2024',
            'intellisense': 'rust-analyzer', 'debugger': 'LLDB 14', 'figures': True}


def get_session(key):
    if key not in sessions:
        raise HTTPException(404, '会话已结束或服务已重启，请重新运行。')
    return sessions[key]


@app.post('/sessions')
async def start(body: Start):
    lines = body.code.split('\n')
    if len(lines) > 2000 or not body.code.strip():
        raise HTTPException(400, '请输入 Rust 代码，最多 2000 行。')
    if any(n < 1 or n > len(lines) for n in body.breakpoints):
        raise HTTPException(400, '断点行号超出代码范围。')
    async with lock:
        if any(s.state['state'] in ('running', 'paused') for s in sessions.values()):
            raise HTTPException(409, '已有 Rust 会话正在运行或暂停，请先停止。')
        while len(sessions) >= 12:
            oldest = min(sessions.values(), key=lambda s: s.created)
            sessions.pop(oldest.id)
        session = Session(body)
        sessions[session.id] = session
        await session.start(body)
    return session.state


@app.get('/sessions/{key}')
async def state(key: str):
    return get_session(key).state


@app.get('/sessions/{key}/figures/{number}')
async def figure(key: str, number: str):
    raw = get_session(key).figures.get(number)
    if not raw:
        raise HTTPException(404, '图像已过期，请重新运行。')
    return Response(raw, media_type='image/png')


@app.post('/sessions/{key}/command')
async def command(key: str, body: Command):
    session = get_session(key)
    if body.action == 'stop':
        if session.state['state'] in ('running', 'paused'):
            session.update(state='stopped', detail='已停止。')
            kill_uid(session.uid)
        return session.state
    if session.state['state'] != 'paused' or session.pending or not session.rpc:
        raise HTTPException(409, '请等待程序在断点或单步位置暂停。')
    session.pending = True
    try:
        if body.breakpoints is not None:
            await session.breakpoints(body.breakpoints)
        if body.action in ('frame', 'breakpoints'):
            await session.inspect(body.frame if body.action == 'frame' else session.state['selected_frame'])
        else:
            session.update(state='running', detail='')
            await session.rpc.call({'continue': 'continue', 'next': 'next', 'step': 'stepIn', 'out': 'stepOut'}[body.action],
                                   {'threadId': session.thread})
    except (ValueError, ConnectionError, TimeoutError) as error:
        session.update(state='error', detail='调试命令失败：' + str(error)[:200])
        kill_uid(session.uid)
    finally:
        session.pending = False
    return session.state


from intelligence import LanguageService
language = LanguageService(ROOT, allocate, folder_for, process_options, kill_uid, environment, compiler_args)


@app.post('/analysis')
async def analysis(body: Analysis):
    lines = body.code.split('\n')
    if len(lines) > 2000 or body.line > len(lines) or body.column > len(lines[body.line - 1]):
        raise HTTPException(400, '光标位置超出代码范围。')
    return await language.analyze(body)


if __name__ == '__main__':
    ROOT.mkdir(exist_ok=True, mode=0o711)
    ROOT.chmod(0o711)
    control = Path('/control')
    control.mkdir(exist_ok=True)
    os.chown(control, 0, 1000)
    control.chmod(0o710)
    Path(SOCKET).unlink(missing_ok=True)
    sock = socket.socket(socket.AF_UNIX)
    sock.bind(SOCKET)
    os.chown(SOCKET, 0, 1000)
    os.chmod(SOCKET, 0o660)
    import uvicorn
    uvicorn.run(app, host=None, port=None, log_level='warning', access_log=False, fd=sock.fileno())
