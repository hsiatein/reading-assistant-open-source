"""Julia execution and DAP controller. User code runs as a disposable UID without network."""
import asyncio
import codecs
import io
import json
import os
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
SOCKET = '/control/julia.sock'
JULIA = '/usr/local/julia/bin/julia'
MAX_AGE = 600
sessions = {}
lock = asyncio.Lock()
next_uid = 20000
environment = json.loads(Path('/runner/environment.json').read_text())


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
    # Julia reserves virtual address space for the GC/JIT. Physical memory is bounded by Docker.
    resource.setrlimit(resource.RLIMIT_AS, (8 * 1024**3, 8 * 1024**3))
    resource.setrlimit(resource.RLIMIT_CPU, (120, 120))
    resource.setrlimit(resource.RLIMIT_NPROC, (64, 64))
    resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024**2, 16 * 1024**2))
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
                env={'PATH': '/usr/local/julia/bin:/usr/local/bin:/usr/bin:/bin', 'HOME': str(folder),
                     'TMPDIR': str(folder), 'LANG': 'C.UTF-8', 'JULIA_PROJECT': '/opt/julia-env',
                     'JULIA_DEPOT_PATH': str(folder / 'depot') + ':/opt/julia-depot',
                     'JULIA_LOAD_PATH': '@:@stdlib', 'JULIA_PKG_OFFLINE': 'true', 'JULIA_NUM_THREADS': '1',
                     'JULIA_NUM_PRECOMPILE_TASKS': '1', 'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1',
                     'GKSwstype': '100'})


class Session:
    def __init__(self, body):
        self.id, self.uid = uuid.uuid4().hex, allocate()
        self.folder = folder_for(self.id, self.uid)
        self.source = self.folder / 'main.jl'
        self.source.write_text(body.code, encoding='utf-8')
        self.source.chmod(0o644)
        self.lines = len(body.code.split('\n'))
        self.created = time.monotonic()
        self.state = dict(id=self.id, state='running', line=None, stack=[], locals=[], globals=[], output='',
                          revision=0, detail='Julia 正在准备执行…', figures=[], selected_frame=0)
        self.process = self.rpc = self.server = None
        self.frames = []
        self.figures = {}
        self.pending = False
        self.exception = False
        self.debug = body.mode == 'debug' or bool(body.breakpoints)
        self.tasks = []

    def update(self, **values):
        if self.state['state'] in ('stopped', 'expired') and values.get('state') not in (None, 'stopped', 'expired'):
            return
        self.state.update(values)
        self.state['revision'] += 1

    async def start(self, body):
        args = [JULIA, '--startup-file=no', '--history-file=no', '--threads=1']
        connection = asyncio.get_running_loop().create_future()
        if self.debug:
            async def connected(reader, writer):
                if connection.done():
                    writer.close()
                else:
                    connection.set_result(Protocol(reader, writer, dap=True))
            path = self.folder / 'debug.sock'
            self.server = await asyncio.start_unix_server(connected, path=str(path), limit=3 * 1024**2)
            path.chmod(0o600)
            os.chown(path, self.uid, self.uid)
            args += ['/runner/debug.jl', str(path)]
        else:
            args += ['/runner/run.jl', str(self.source)]
        self.process = await asyncio.create_subprocess_exec(*args, stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, **process_options(self.folder, self.uid))
        self.process.stdin.write(body.stdin.encode())
        await self.process.stdin.drain()
        self.process.stdin.close()
        self.tasks = [asyncio.create_task(self.output()), asyncio.create_task(self.watch()), asyncio.create_task(self.expire())]
        if self.debug:
            self.tasks.append(asyncio.create_task(self.configure(connection, body)))

    async def configure(self, connection, body):
        try:
            self.rpc = await asyncio.wait_for(connection, 75)
            await self.rpc.call('initialize', {'adapterID': 'julia', 'linesStartAt1': True, 'columnsStartAt1': True,
                                               'pathFormat': 'path', 'supportsVariableType': True})
            self.tasks.append(asyncio.create_task(self.events()))
            launch = asyncio.create_task(self.rpc.call('launch', {'program': str(self.source), 'cwd': str(self.folder),
                'stopOnEntry': body.mode == 'debug', 'noDebug': False, 'compiledModulesOrFunctions': ['ALL_MODULES_EXCEPT_MAIN']}, timeout=75))
            self.tasks.append(launch)
            # The launch handler emits initialized then waits for configurationDone.
            await self.breakpoints(body.breakpoints)
            await self.rpc.call('setExceptionBreakpoints', {'filters': ['error']})
            await self.rpc.call('configurationDone', {})
            await launch
        except Exception as error:
            if self.state['state'] in ('running', 'paused'):
                self.update(state='error', detail='Julia 调试器启动失败：' + str(error)[:300])
            kill_uid(self.uid)

    async def output(self):
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        while chunk := await self.process.stdout.read(4096):
            text = decoder.decode(chunk)
            room = 64000 - len(self.state['output'])
            self.update(output=self.state['output'] + text[:room])
            if len(text) > room:
                self.update(state='error', detail='输出已达到 64 KB 上限。')
                kill_uid(self.uid)
                return
        tail = decoder.decode(b'', final=True)
        if tail:
            self.update(output=(self.state['output'] + tail)[:64000])

    def collect_figures(self):
        # Traverse through a no-follow directory descriptor, including when code replaced figures with a symlink.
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

    async def breakpoints(self, lines):
        if any(n < 1 or n > self.lines for n in lines):
            raise HTTPException(400, '断点行号超出代码范围。')
        await self.rpc.call('setBreakpoints', {'source': {'path': str(self.source)}, 'breakpoints': [{'line': n} for n in lines]})

    async def inspect(self, selected=0):
        trace = await self.rpc.call('stackTrace', {'threadId': 1, 'startFrame': 0, 'levels': 40})
        self.frames = trace.get('stackFrames', [])[:40]
        if not self.frames:
            return
        selected = min(selected, len(self.frames)-1)
        scope_data = await self.rpc.call('scopes', {'frameId': self.frames[selected]['id']})
        locals_, globals_ = [], []
        for scope in scope_data.get('scopes', [])[:4]:
            values = await self.rpc.call('variables', {'variablesReference': scope['variablesReference'], 'start': 0, 'count': 80})
            rows = [{'name': str(v.get('name', ''))[:150], 'type': str(v.get('type', ''))[:150],
                     'value': str(v.get('value', ''))[:1600]} for v in values.get('variables', [])[:80]
                    if v.get('name') not in ('ReaderDisplay', 'DebugAdapter', 'Sockets', 'Base', 'Core', 'connection')]
            if scope['name'].lower().startswith('local'):
                locals_ += rows
            else:
                globals_ += rows
        # Top-level statements are globals in Julia. Show them in the default variable view too.
        globals_ = list({v['name']: v for v in globals_}.values())[:80]
        self.update(state='paused', line=self.frames[0]['line'], selected_frame=selected,
                    stack=[{'name': f['name'], 'line': f['line']} for f in self.frames],
                    locals=locals_ or globals_, globals=globals_)
        self.collect_figures()

    async def events(self):
        try:
            while True:
                message = await self.rpc.events.get()
                if message.get('closed'):
                    return
                kind, body = message.get('event'), message.get('body', {})
                if kind == 'stopped':
                    self.pending = True
                    self.exception = body.get('reason') == 'exception'
                    self.update(detail=str(body.get('text', ''))[:500] if self.exception else '', reason=body.get('reason'))
                    await self.inspect()
                    self.pending = False
                elif kind == 'terminated':
                    self.collect_figures()
                    if self.exception:
                        self.update(state='error', detail=self.state.get('detail') or 'Julia 程序发生异常。')
                    # Some adapters close their transport before the disconnect reply is flushed.
                    try:
                        await self.rpc.call('disconnect', {'restart': False, 'terminateDebuggee': True}, timeout=5)
                    except (ConnectionError, TimeoutError):
                        pass
                    return
        except Exception as error:
            if self.state['state'] in ('running', 'paused'):
                self.update(state='error', detail='调试连接中断：' + str(error)[:300])
            kill_uid(self.uid)
        finally:
            self.pending = False

    async def watch(self):
        code = await self.process.wait()
        kill_uid(self.uid)
        await self.tasks[0]
        self.collect_figures()
        if self.state['state'] in ('running', 'paused'):
            self.update(state='finished' if code == 0 else 'error', line=None,
                        detail='' if code == 0 else '进程退出；请查看输出中的错误，或检查 CPU／内存限制。')
        if self.rpc:
            await self.rpc.close()
        if self.server:
            self.server.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    async def expire(self):
        await asyncio.sleep(MAX_AGE)
        if self.process.returncode is None:
            self.update(state='expired', detail='会话已到 10 分钟上限，草稿保留。')
            kill_uid(self.uid)
        sessions.pop(self.id, None)


@app.get('/healthz')
async def health():
    return {'ready': True, **environment, 'network': False, 'cpu_seconds': 120, 'session_seconds': MAX_AGE,
            'intellisense': 'LanguageServer.jl', 'debugger': 'DebugAdapter.jl', 'figures': True}


def get_session(key):
    if key not in sessions:
        raise HTTPException(404, '会话已结束或服务已重启，请重新运行。')
    return sessions[key]


@app.post('/sessions')
async def start(body: Start):
    lines = body.code.split('\n')
    if len(lines) > 2000 or not body.code.strip():
        raise HTTPException(400, '请输入 Julia 代码，最多 2000 行。')
    if any(n < 1 or n > len(lines) for n in body.breakpoints):
        raise HTTPException(400, '断点行号超出代码范围。')
    async with lock:
        if any(s.process and s.process.returncode is None for s in sessions.values()):
            raise HTTPException(409, '已有 Julia 会话正在运行或暂停，请先停止。')
        while len(sessions) >= 12:
            oldest = min(sessions.values(), key=lambda s: s.created)
            sessions.pop(oldest.id)
        session = Session(body)
        try:
            await session.start(body)
        except BaseException:
            kill_uid(session.uid)
            if session.server:
                session.server.close()
            shutil.rmtree(session.folder, ignore_errors=True)
            raise
        sessions[session.id] = session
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
        if session.process.returncode is None:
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
            await session.rpc.call({'continue': 'continue', 'next': 'next', 'step': 'stepIn', 'out': 'stepOut'}[body.action], {'threadId': 1})
    except (ValueError, ConnectionError, TimeoutError) as error:
        session.update(state='error', detail='调试命令失败：' + str(error)[:200])
        kill_uid(session.uid)
    finally:
        session.pending = False
    return session.state


from intelligence import LanguageService
language = LanguageService(ROOT, allocate, folder_for, process_options, kill_uid, JULIA)


@app.post('/analysis')
async def analysis(body: Analysis):
    lines = body.code.split('\n')
    if len(lines) > 2000 or body.line > len(lines) or body.column > len(lines[body.line-1]):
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
