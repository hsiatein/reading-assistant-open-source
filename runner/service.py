"""Private Unix-socket controller for a networkless, credential-free container."""
import asyncio
import codecs
import json
import os
from pathlib import Path
import resource
import shutil
import signal
import socket
import time
import uuid
from importlib.metadata import version

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
ROOT = Path('/runs')
SOCKET = '/control/python.sock'
sessions = {}
next_uid = 20000
lock = asyncio.Lock()
analysis_lock = asyncio.Lock()
MAX_AGE = int(os.getenv('PYTHON_SESSION_SECONDS', '600'))
LIBRARIES = [f'{name} {version(package)}' for name,package in [
    ('NumPy','numpy'),('pandas','pandas'),('SciPy','scipy'),('SymPy','sympy'),
    ('scikit-learn','scikit-learn'),('NetworkX','networkx')]]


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
    code:str=Field(max_length=60000)
    kind:Literal['complete','signature','hover','definition','diagnostics']
    line:int=Field(default=1,ge=1,le=2000)
    column:int=Field(default=0,ge=0,le=60000)

def analysis_limits():
    limits()
    resource.setrlimit(resource.RLIMIT_AS,(384*1024*1024,384*1024*1024))
    resource.setrlimit(resource.RLIMIT_CPU,(10,10))

@app.post('/analysis')
async def analysis(body:Analysis):
    global next_uid
    if len(body.code.split('\n'))>2000:raise HTTPException(400,'代码最多 2000 行。')
    if analysis_lock.locked():raise HTTPException(429,'智能提示正在分析，请稍后重试。')
    async with analysis_lock:
        uid=next_uid;next_uid+=1
        folder=ROOT/('analysis-'+uuid.uuid4().hex)
        folder.mkdir(mode=0o700);os.chown(folder,uid,uid)
        process=None
        try:
            process=await asyncio.create_subprocess_exec('/usr/local/bin/python','-I','-B','/runner/intelligence.py',
                stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL,
                cwd=folder,user=uid,group=uid,extra_groups=[],preexec_fn=analysis_limits,start_new_session=True,
                env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(folder),'TMPDIR':str(folder),'LANG':'C.UTF-8',
                     'OPENBLAS_NUM_THREADS':'1','OMP_NUM_THREADS':'1','MKL_NUM_THREADS':'1'})
            output,_=await asyncio.wait_for(process.communicate(body.model_dump_json().encode()),12)
            if process.returncode or len(output)>512*1024:raise ValueError('analysis unavailable')
            return json.loads(output)
        except (TimeoutError,ValueError,OSError):
            return {'unavailable':True}
        finally:
            kill_uid(uid)
            if process:await process.wait()
            shutil.rmtree(folder,ignore_errors=True)


def limits():
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_AS, (512*1024*1024, 512*1024*1024))
    resource.setrlimit(resource.RLIMIT_CPU, (60, 60))
    resource.setrlimit(resource.RLIMIT_NPROC, (16, 16))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_FSIZE, (8*1024*1024, 8*1024*1024))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def kill_uid(uid):
    # Also reap descendants that started a new process group.
    for entry in Path('/proc').iterdir():
        if entry.name.isdigit():
            try:
                if entry.stat().st_uid == uid: os.kill(int(entry.name), signal.SIGKILL)
            except (ProcessLookupError, FileNotFoundError, PermissionError): pass


class Session:
    def __init__(self, uid):
        self.id, self.uid = uuid.uuid4().hex, uid
        self.folder = ROOT/self.id
        self.created = time.monotonic()
        self.process = None
        self.writer = None
        self.state = {'id':self.id, 'state':'running', 'line':None, 'stack':[], 'locals':[], 'globals':[], 'output':'', 'revision':0, 'detail':''}
        self.pending = False
        self.result = None
        self.tasks = []

    def update(self, **values):
        self.state.update(values)
        self.state['revision'] += 1

    async def start(self, body):
        self.folder.mkdir(mode=0o700)
        source = self.folder/'main.py'
        source.write_text(body.code, encoding='utf-8')
        source.chmod(0o644)
        os.chown(self.folder, self.uid, self.uid)
        command_read, command_write = os.pipe()
        event_read, event_write = os.pipe()
        try:
            self.process = await asyncio.create_subprocess_exec(
                '/usr/local/bin/python', '-I', '-u', '/runner/debugger.py', str(source), str(command_read), str(event_write),
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
                cwd=self.folder, user=self.uid, group=self.uid, extra_groups=[],
                pass_fds=(command_read,event_write), preexec_fn=limits, start_new_session=True,
                env={'PATH':'/usr/local/bin:/usr/bin:/bin', 'HOME':str(self.folder), 'TMPDIR':str(self.folder),
                     'LANG':'C.UTF-8', 'OPENBLAS_NUM_THREADS':'1', 'OMP_NUM_THREADS':'1', 'MKL_NUM_THREADS':'1',
                     'PYTHONIOENCODING':'utf-8', 'PYTHONDONTWRITEBYTECODE':'1'})
        except BaseException:
            os.close(command_write);os.close(event_read)
            shutil.rmtree(self.folder, ignore_errors=True)
            raise
        finally:
            os.close(command_read);os.close(event_write)
        self.writer = os.fdopen(command_write, 'w', encoding='utf-8', buffering=1)
        self.writer.write(body.model_dump_json()+'\n')
        reader = asyncio.StreamReader(limit=1024*1024)
        protocol = asyncio.StreamReaderProtocol(reader)
        transport, _ = await asyncio.get_running_loop().connect_read_pipe(lambda:protocol, os.fdopen(event_read,'rb'))
        output = asyncio.create_task(self.read_output())
        events = asyncio.create_task(self.read_events(reader, transport))
        self.tasks = [output, events, asyncio.create_task(self.watch(output,events)), asyncio.create_task(self.expire())]

    async def read_output(self):
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        while data := await self.process.stdout.read(4096):
            text = decoder.decode(data)
            if len(self.state['output'])+len(text) > 64000:
                self.update(output=self.state['output']+text[:max(0,64000-len(self.state['output']))], detail='输出已达到 64 KB 上限，运行已停止。', state='error')
                kill_uid(self.uid)
                return
            self.update(output=self.state['output']+text)
        tail = decoder.decode(b'', final=True)
        if tail:self.update(output=self.state['output']+tail)

    async def read_events(self, reader, transport):
        try:
            while raw := await reader.readline():
                data = json.loads(raw)
                event = data.pop('event', '')
                if event not in ['running','paused','finished','error']: continue
                if self.state['state'] in ['stopped','error','expired']: continue
                self.pending = False
                values = {k:v for k,v in data.items() if k in ['line','stack','locals','globals','detail','reason','returned','selected_frame']}
                if event in ['finished','error']:
                    self.result = (event, values)
                else:
                    self.update(state=event, **values)
        except (ValueError, OSError, asyncio.LimitOverrunError):
            self.update(state='error', detail='调试连接异常，运行已停止。')
            kill_uid(self.uid)
        finally: transport.close()

    async def watch(self, output, events):
        code = await self.process.wait()
        kill_uid(self.uid)
        await asyncio.gather(output, events, return_exceptions=True)
        if self.result and self.state['state'] in ['running','paused']:
            event, values = self.result
            self.update(state=event, **values)
        elif self.state['state'] in ['running','paused']:
            self.update(state='error' if code else 'finished', detail='进程已退出，可能达到 CPU、内存或进程数限制。' if code else '')
        self.writer.close()
        shutil.rmtree(self.folder, ignore_errors=True)

    async def expire(self):
        await asyncio.sleep(MAX_AGE)
        if self.process.returncode is None:
            self.update(state='expired', detail='本次会话已到 10 分钟上限；代码草稿已保留，可以重新运行。')
            kill_uid(self.uid)
        sessions.pop(self.id, None)


@app.get('/healthz')
async def health():
    return {'ready':True, 'python':'3.12', 'libraries':LIBRARIES, 'network':False,
            'max_sessions':1, 'session_seconds':MAX_AGE, 'cpu_seconds':60, 'memory_mb':512,'intellisense':'Jedi 0.19.2'}


def get_session(key):
    session = sessions.get(key)
    if not session: raise HTTPException(404, '调试会话已结束或服务已重启，请重新运行。')
    return session


@app.post('/sessions')
async def start(body:Start):
    global next_uid
    if len(body.code.splitlines()) > 2000:raise HTTPException(400,'代码最多 2000 行。')
    if any(n<1 or n>len(body.code.splitlines()) for n in body.breakpoints):raise HTTPException(400,'断点行号超出代码范围。')
    async with lock:
        if any(s.process and s.process.returncode is None for s in sessions.values()):
            raise HTTPException(409,'已有 Python 会话正在运行或暂停，请先停止原会话。')
        if len(sessions)>=20:
            oldest = min(sessions.values(), key=lambda s:s.created)
            sessions.pop(oldest.id, None)
            if oldest.tasks:oldest.tasks[-1].cancel()
        session = Session(next_uid);next_uid += 1
        await session.start(body)
        sessions[session.id] = session
    return session.state


@app.get('/sessions/{key}')
async def state(key:str):return get_session(key).state


@app.post('/sessions/{key}/command')
async def command(key:str, body:Command):
    session = get_session(key)
    if body.action == 'stop':
        if session.process.returncode is None:
            session.update(state='stopped', detail='已停止。')
            kill_uid(session.uid)
        return session.state
    if session.state['state'] != 'paused' or session.pending:
        raise HTTPException(409,'请等待程序在断点或单步位置暂停。')
    session.pending = True
    payload = body.model_dump(exclude_none=True)
    if body.action not in ['frame','breakpoints']:session.update(state='running', detail='')
    try:
        session.writer.write(json.dumps(payload)+'\n')
        session.writer.flush()
    except (BrokenPipeError,OSError):
        session.pending = False
        raise HTTPException(409,'调试进程已退出，请重新运行。')
    return session.state


if __name__ == '__main__':
    ROOT.mkdir(exist_ok=True, mode=0o711)
    ROOT.chmod(0o711)
    control = Path('/control');control.mkdir(exist_ok=True)
    os.chown(control, 0, 1000);control.chmod(0o710)
    Path(SOCKET).unlink(missing_ok=True)
    sock = socket.socket(socket.AF_UNIX)
    sock.bind(SOCKET);os.chown(SOCKET,0,1000);os.chmod(SOCKET,0o660)
    import uvicorn
    uvicorn.run(app, host=None, port=None, log_level='warning', access_log=False, fd=sock.fileno())
