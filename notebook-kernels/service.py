"""Persistent, isolated Jupyter kernels on the reader's workstation only.

The HTTP controller never evaluates cells. Each notebook owns a Unix uid and a
kernel process; network access is disabled by the containing Docker service.
"""
import asyncio
import base64
import contextlib
import json
import os
from pathlib import Path
import re
import resource
import shutil
import signal
import time
import uuid

from fastapi import HTTPException
from jupyter_client import AsyncKernelManager
from pydantic import BaseModel, ConfigDict, Field

KEY = r'^[a-f0-9]{32}$'
MAX_BYTES = 8 * 1024**2
MIMES = {'text/plain', 'text/html', 'text/latex', 'image/png', 'image/jpeg', 'image/svg+xml', 'application/json'}


class Execute(BaseModel):
    model_config = ConfigDict(extra='forbid')
    request_id: str = Field(pattern=KEY)
    code: str = Field(min_length=1, max_length=60000)
    timeout: int = Field(default=90, ge=1, le=300)


class Complete(BaseModel):
    model_config = ConfigDict(extra='forbid')
    code: str = Field(max_length=60000)
    cursor: int = Field(ge=0, le=60000)


class Exchange(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(pattern=r'^[A-Za-z][A-Za-z0-9_-]{0,63}\.(json|csv|txt)$')
    content: str = Field(max_length=1024*1024)


class OwnedKernel(AsyncKernelManager):
    def write_connection_file(self, **kwargs):
        super().write_connection_file(**kwargs)
        os.chown(self.connection_file, self.reader_uid, self.reader_uid)


def kill_uid(uid):
    for item in Path('/proc').iterdir():
        if item.name.isdigit():
            try:
                if item.stat().st_uid == uid:
                    os.kill(int(item.name), signal.SIGKILL)
            except OSError:
                pass


def limits():
    os.umask(0o077)
    for kind, value in [(resource.RLIMIT_NOFILE, 512), (resource.RLIMIT_NPROC, 128),
                        (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 128*1024**2)]:
        resource.setrlimit(kind, (value, value))


def install_notebooks(app, language):
    kernels = {}
    cancelled = {}
    creating = asyncio.Lock()
    sequence = 80000
    idle = max(60, int(os.getenv('NOTEBOOK_IDLE_SECONDS', '3600')))
    maximum = max(1, int(os.getenv('NOTEBOOK_MAX_KERNELS', '4')))
    sweeper = None

    class Kernel:
        def __init__(self, key, uid):
            self.key, self.uid = key, uid
            self.generation = uuid.uuid4().hex
            self.directory = Path('/runs') / ('notebook-' + self.generation)
            self.directory.mkdir(mode=0o700)
            os.chown(self.directory, uid, uid)
            self.exchange = self.directory / 'exchange'
            self.exchange.mkdir(mode=0o700)
            os.chown(self.exchange, uid, uid)
            self.manager = OwnedKernel(kernel_name={'python': 'python3', 'julia': 'reader-julia', 'rust': 'rust'}[language],
                                       connection_file=str(self.directory / 'kernel.json'), autorestart=False)
            self.manager.reader_uid = uid
            self.client = None
            self.task = None
            self.current = None
            self.results = {}
            self.touched = time.monotonic()
            self.count = 0
            self.lock = asyncio.Lock()
            self.stopping = False
            self.restart_required = False

        async def start(self):
            env = {k: v for k, v in os.environ.items() if k in {
                'PATH', 'LANG', 'JULIA_PROJECT', 'JULIA_DEPOT_PATH', 'JULIA_NUM_THREADS',
                'JULIA_PKG_OFFLINE', 'RUSTUP_HOME', 'CARGO_HOME', 'CARGO_NET_OFFLINE',
                'CARGO_BUILD_JOBS', 'OPENBLAS_NUM_THREADS', 'GKSwstype'}}
            env.update(HOME=str(self.directory), TMPDIR=str(self.directory),
                       IPYTHONDIR=str(self.directory / '.ipython'), MPLCONFIGDIR=str(self.directory / '.mpl'),
                       JUPYTER_RUNTIME_DIR=str(self.directory), EVCXR_TMPDIR=str(self.directory),
                       CARGO_TARGET_DIR=str(self.directory / 'target'), READER_EXCHANGE=str(self.exchange))
            if language == 'julia':
                env['JULIA_DEPOT_PATH'] = str(self.directory / 'julia-depot') + ':/opt/julia-depot'
            self.logs = open(self.directory / 'kernel.log', 'wb')
            try:
                await self.manager.start_kernel(cwd=str(self.directory), env=env, user=self.uid,
                    group=self.uid, extra_groups=[], preexec_fn=limits, stdout=self.logs, stderr=self.logs)
                self.client = self.manager.client()
                self.client.start_channels()
                await self.client.wait_for_ready(timeout=150)
            except BaseException:
                await self.close()
                raise

        def state(self):
            busy = self.task is not None and not self.task.done()
            return {'language': language, 'generation': self.generation, 'count': self.count,
                    'state': 'busy' if busy else 'idle', 'current': self.current,
                    'interrupt_resets_kernel': language == 'rust',
                    'idle_seconds': idle, 'expires_in': max(0, int(idle - (time.monotonic()-self.touched)))}

        async def close(self):
            self.stopping = True
            if self.task and not self.task.done():
                self.task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await self.task
            if self.client:
                self.client.stop_channels()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.manager.shutdown_kernel(now=True), 8)
            kill_uid(self.uid)
            if getattr(self, 'logs', None):
                self.logs.close()
            shutil.rmtree(self.directory, ignore_errors=True)

        async def execute(self, body):
            row = self.results[body.request_id]
            size = 0
            clear_next = False
            display_ids = {}
            def append(item):
                nonlocal size, clear_next
                if clear_next:
                    row['outputs'].clear(); size = 0; display_ids.clear(); clear_next = False
                encoded = json.dumps(item, ensure_ascii=False)
                size += len(encoded.encode())
                if size > MAX_BYTES or len(row['outputs']) >= 200:
                    raise ValueError('输出超过 8 MB 或 200 项上限；请缩小输出后重试。')
                if item['type'] == 'stream' and row['outputs'] and row['outputs'][-1]['type'] == 'stream' and row['outputs'][-1]['name'] == item['name']:
                    row['outputs'][-1]['text'] += item['text']
                else:
                    row['outputs'].append(item)
                row['revision'] += 1

            try:
                async with self.lock:
                    self.count += 1
                    row['count'] = self.count
                    message_id = self.client.execute(body.code, store_history=True, allow_stdin=False, stop_on_error=True)
                    async with asyncio.timeout(body.timeout):
                        while True:
                            message = await self.client.get_iopub_msg(timeout=body.timeout)
                            if message.get('parent_header', {}).get('msg_id') != message_id:
                                continue
                            kind, content = message['header']['msg_type'], message['content']
                            if kind in ('execute_input', 'execute_result'):
                                row['kernel_count'] = content.get('execution_count')
                            if kind == 'stream':
                                append({'type': 'stream', 'name': content.get('name', 'stdout'), 'text': str(content.get('text', ''))})
                            elif kind in ('display_data', 'execute_result', 'update_display_data'):
                                data = {k: v for k, v in content.get('data', {}).items() if k in MIMES}
                                item = {'type': 'display', 'data': data}
                                display_id = content.get('transient', {}).get('display_id')
                                if kind == 'update_display_data' and display_id in display_ids:
                                    # Keep one final value for progress widgets and display handles.
                                    size += len(json.dumps(item).encode())-len(json.dumps(row['outputs'][display_ids[display_id]]).encode())
                                    if size > MAX_BYTES: raise ValueError('显示结果过大。')
                                    row['outputs'][display_ids[display_id]] = item
                                    row['revision'] += 1
                                else:
                                    append(item)
                                    if display_id: display_ids[display_id] = len(row['outputs'])-1
                            elif kind == 'clear_output':
                                if content.get('wait'): clear_next = True
                                else: row['outputs'].clear(); display_ids.clear(); size = 0
                            elif kind == 'error':
                                append({'type': 'error', 'name': str(content.get('ename', 'Error')),
                                        'text': '\n'.join(content.get('traceback', [])) or str(content.get('evalue', ''))})
                                row['status'] = 'error'
                            elif kind == 'status' and content.get('execution_state') == 'idle':
                                break
                        # Shell errors can occur without an IOPub error (e.g. kernel-level rejection).
                        while True:
                            reply = await self.client.get_shell_msg(timeout=10)
                            if reply.get('parent_header', {}).get('msg_id') == message_id:
                                if reply['content'].get('status') in ('error', 'abort', 'aborted'):
                                    row['status'] = 'error'
                                row['kernel_count'] = reply['content'].get('execution_count')
                                break
                    if row['status'] == 'running': row['status'] = 'finished'
            except asyncio.CancelledError:
                row.update(status='interrupted', detail='内核已关闭；本次运行停止。')
                raise
            except Exception as error:
                row.update(status='error', detail='单元格超时，已中断。' if isinstance(error, TimeoutError) else str(error)[:1000])
                if language == 'rust': self.restart_required = True
                with contextlib.suppress(Exception): await self.manager.interrupt_kernel()
                # Do not reuse a kernel whose interrupted request has not reached idle.
                try:
                    async with asyncio.timeout(5):
                        while True:
                            message = await self.client.get_iopub_msg(timeout=5)
                            if message['header']['msg_type'] == 'status' and message['content'].get('execution_state') == 'idle': break
                except Exception:
                    kill_uid(self.uid)
                    row['detail'] += ' 内核未响应中断，已终止；下次运行将建立新内核。'
            finally:
                if self.restart_required:
                    row['status'] = 'interrupted' if not row.get('detail') else row['status']
                    row['detail'] = (row.get('detail','')+' Rust 中断会结束执行内核，变量已清空；代码与历史输出保留。').strip()
                    kill_uid(self.uid)
                row['revision'] += 1
                row['finished'] = time.time()
                self.current = None
                self.touched = time.monotonic()

    def check(key):
        if not re.fullmatch(KEY, key): raise HTTPException(404, '习题内核不存在。')

    async def obtain(key):
        nonlocal sequence
        check(key)
        async with creating:
            kernel = kernels.get(key)
            if kernel and not await kernel.manager.is_alive():
                await kernel.close(); kernels.pop(key, None); kernel = None
            if not kernel:
                if len(kernels) >= maximum:
                    expired = [k for k in kernels.values() if k.state()['state'] == 'idle']
                    if not expired: raise HTTPException(429, '所有内核均在运行，请稍后重试。')
                    oldest = min(expired, key=lambda k: k.touched)
                    if time.monotonic()-oldest.touched < idle:
                        raise HTTPException(429, f'已打开 {maximum} 个习题内核；请先关闭不使用的内核。')
                    await oldest.close(); kernels.pop(oldest.key, None)
                sequence += 1
                kernel = Kernel(key, sequence)
                try: await kernel.start()
                except Exception: raise HTTPException(503, '习题内核启动失败，请检查本机代码服务。')
                kernels[key] = kernel
            kernel.touched = time.monotonic()
            return kernel

    @app.get('/notebooks/{key}')
    async def status(key: str):
        check(key)
        k = kernels.get(key)
        return k.state() if k and await k.manager.is_alive() else {'state': 'absent', 'idle_seconds': idle, 'language': language}

    @app.post('/notebooks/{key}/execute')
    async def execute(key: str, body: Execute):
        if (key,body.request_id) in cancelled: raise HTTPException(409,'该单元格已取消，不会执行。')
        k = await obtain(key)
        if (key,body.request_id) in cancelled: raise HTTPException(409,'该单元格已在内核启动期间取消。')
        if body.request_id in k.results: return k.results[body.request_id]
        if k.task and not k.task.done(): raise HTTPException(409, '内核正在执行另一个单元格。')
        while len(k.results) >= 32: k.results.pop(next(iter(k.results)))
        row = {'id': body.request_id, 'status': 'running', 'outputs': [], 'count': None,
               'generation': k.generation, 'detail': '', 'revision': 1}
        k.results[body.request_id] = row; k.current = body.request_id
        k.task = asyncio.create_task(k.execute(body))
        return row

    @app.get('/notebooks/{key}/runs/{request_id}')
    async def result(key: str, request_id: str):
        check(key); check(request_id)
        if key not in kernels or request_id not in kernels[key].results: raise HTTPException(404, '运行结果已过期。')
        return kernels[key].results[request_id]

    @app.post('/notebooks/{key}/interrupt')
    async def interrupt(key: str, body:dict|None=None):
        check(key)
        request_id=(body or {}).get('request_id')
        if request_id:
            check(request_id)
            cancelled[key,request_id]=time.monotonic()
            for token,when in list(cancelled.items()):
                if time.monotonic()-when>600:cancelled.pop(token,None)
        k = kernels.get(key)
        if k and request_id and k.current!=request_id:return {'state':'cancelled'}
        if k and k.task and not k.task.done():
            if language == 'rust': k.restart_required = True
            await k.manager.interrupt_kernel()
            return {'state': 'interrupting'}
        return {'state': 'idle' if k else 'absent'}

    @app.post('/notebooks/{key}/close')
    async def close(key: str):
        check(key)
        async with creating:
            k = kernels.pop(key, None)
            if k: await k.close()
        return {'state': 'absent'}

    @app.post('/notebooks/{key}/complete')
    async def complete(key: str, body: Complete):
        k = await obtain(key)
        if k.lock.locked(): return {'matches': [], 'detail': '执行结束后可补全。'}
        async with k.lock:
            msg_id = k.client.complete(body.code, cursor_pos=min(body.cursor, len(body.code)))
            async with asyncio.timeout(8):
                while True:
                    reply = await k.client.get_shell_msg(timeout=8)
                    if reply.get('parent_header', {}).get('msg_id') == msg_id:
                        result = reply['content']
                        return {n: result.get(n) for n in ('matches', 'cursor_start', 'cursor_end', 'metadata')}

    @app.post('/notebooks/{key}/exchange')
    async def put_exchange(key: str, body: Exchange):
        k = await obtain(key)
        if k.lock.locked(): raise HTTPException(409, '请在单元格运行结束后交换数据。')
        if len(body.content.encode()) > 1024**2: raise HTTPException(400, '共享文件最多 1 MB。')
        # Replace a name atomically; never follow a symlink written by a cell.
        directory = os.open(k.exchange, os.O_DIRECTORY | os.O_NOFOLLOW)
        temp = '.upload-' + uuid.uuid4().hex
        try:
            fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
            with os.fdopen(fd, 'w', encoding='utf-8') as stream:
                os.fchown(stream.fileno(), k.uid, k.uid)
                stream.write(body.content)
            os.rename(temp, body.name, src_dir_fd=directory, dst_dir_fd=directory)
        finally: os.close(directory)
        return {'name': body.name, 'path': 'exchange/' + body.name}

    @app.get('/notebooks/{key}/exchange/{name}')
    async def get_exchange(key: str, name: str):
        check(key)
        if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_-]{0,63}\.(json|csv|txt)', name): raise HTTPException(400, '文件名无效。')
        k = kernels.get(key)
        if not k: raise HTTPException(404, '内核未启动。')
        if k.lock.locked(): raise HTTPException(409, '请在运行结束后交换数据。')
        import stat
        try:
            directory = os.open(k.exchange, os.O_DIRECTORY | os.O_NOFOLLOW)
            try: fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            finally: os.close(directory)
            with os.fdopen(fd, 'rb') as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > 1024**2: raise ValueError()
                content = stream.read(1024**2+1).decode('utf-8')
        except (OSError, ValueError, UnicodeError): raise HTTPException(400, '请提供 1 MB 以内的 UTF-8 普通文件。')
        return {'name': name, 'content': content}

    async def sweep():
        while True:
            await asyncio.sleep(30)
            async with creating:
                for key, k in list(kernels.items()):
                    if k.state()['state'] == 'idle' and time.monotonic()-k.touched > idle:
                        kernels.pop(key, None); await k.close()

    @app.on_event('startup')
    async def start_sweeper():
        nonlocal sweeper
        sweeper = asyncio.create_task(sweep())

    @app.on_event('shutdown')
    async def shutdown():
        if sweeper: sweeper.cancel()
        for k in list(kernels.values()): await k.close()
