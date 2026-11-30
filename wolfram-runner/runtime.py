"""Bounded one-shot native kernels; no third-party Python dependencies."""
import ctypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time
import uuid

from symbols import SYMBOLS

ROOT = Path(__file__).resolve().parent
MAX_OUTPUT = 96000


class JobObject:
    """Terminate this kernel and its renderer children together on Windows."""
    def __init__(self, process):
        self.handle = None
        if os.name != 'nt': return
        from ctypes import wintypes as w
        class Basic(ctypes.Structure):
            _fields_ = [('process_time', ctypes.c_longlong), ('job_time', ctypes.c_longlong),
                        ('flags', w.DWORD), ('minimum', ctypes.c_size_t), ('maximum', ctypes.c_size_t),
                        ('processes', w.DWORD), ('affinity', ctypes.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]
        class IO(ctypes.Structure):
            _fields_ = [(n, ctypes.c_ulonglong) for n in ('read_ops', 'write_ops', 'other_ops', 'read_bytes', 'write_bytes', 'other_bytes')]
        class Extended(ctypes.Structure):
            _fields_ = [('basic', Basic), ('io', IO), ('process_memory', ctypes.c_size_t),
                        ('job_memory', ctypes.c_size_t), ('peak_process', ctypes.c_size_t), ('peak_job', ctypes.c_size_t)]
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]; kernel.CreateJobObjectW.restype = w.HANDLE
        kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
        kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
        kernel.CloseHandle.argtypes = [w.HANDLE]
        handle = kernel.CreateJobObjectW(None, None)
        if not handle: raise OSError('Cannot create the kernel process limit.')
        limits = Extended(); limits.basic.flags = 0x2000 | 0x200  # KILL_ON_JOB_CLOSE | JOB_MEMORY
        limits.job_memory = 2 * 1024**3
        if not kernel.SetInformationJobObject(handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)) or not kernel.AssignProcessToJobObject(handle, int(process._handle)):
            kernel.CloseHandle(handle)
            raise OSError('Cannot apply the kernel process limit.')
        self.kernel, self.handle = kernel, handle

    def close(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle); self.handle = None


class Runtime:
    def __init__(self, kernel, data):
        self.kernel = Path(kernel).resolve()
        self.data = Path(data).resolve(); self.data.mkdir(parents=True, exist_ok=True)
        self.version = '本机内核'; self.sessions = {}; self.lock = threading.RLock(); self.slot = threading.Lock()

    def health(self):
        return {'ready': self.kernel.is_file(), 'wolfram': self.version, 'libraries': ['符号计算', '数值计算', '二维 / 三维静态绘图'],
                'debug': False, 'busy': self.slot.locked(), 'policy': 'math-only', 'service': 'reading-wolfram-v1'}

    def start(self, body):
        code = body.get('code')
        if not isinstance(code, str) or not code.strip() or len(code) > 60000 or code.count('\n') > 1999:
            raise ValueError('请输入 60000 字、2000 行以内的 Wolfram 代码。')
        if body.get('mode', 'run') != 'run' or body.get('breakpoints') or body.get('stdin'):
            raise ValueError('Wolfram 当前支持运行、停止、结果和变量；暂不支持断点或标准输入。')
        seconds = body.get('timeout_seconds', 45)
        if type(seconds) is not int or not 1 <= seconds <= 90: raise ValueError('计算时限应为 1–90 秒。')
        if not self.kernel.is_file(): raise ValueError('未找到配置的 Wolfram 内核。')
        if not self.slot.acquire(blocking=False): raise BlockingIOError('另一项 Wolfram 计算正在运行，请稍后重试。')
        try:
            key = uuid.uuid4().hex
            with self.lock:
                for old, item in list(self.sessions.items()):
                    if item['state'] != 'running' and (time.time() - item['created'] > 1800 or len(self.sessions) >= 24):
                        self.sessions.pop(old)
                self.sessions[key] = {'id': key, 'state': 'running', 'revision': 1, 'created': time.time(),
                    'output': '', 'detail': '', 'locals': [], 'globals': [], 'stack': [], 'figures': [], 'latex': [],
                    '_images': {}, '_stop': threading.Event(), '_process': None}
            threading.Thread(target=self._run, args=(key, code, seconds), daemon=True).start()
            return self.state(key)
        except BaseException:
            self.slot.release(); raise

    def state(self, key):
        with self.lock:
            s = self.sessions[key]
            return {k: v for k, v in s.items() if not k.startswith('_')}

    def image(self, key, number):
        with self.lock: return self.sessions[key]['_images'][number]

    def stop(self, key):
        with self.lock:
            s = self.sessions[key]
            if s['state'] == 'running': s['_stop'].set()
        return self.state(key)

    def close(self):
        with self.lock:
            for s in self.sessions.values(): s['_stop'].set()

    def _run(self, key, code, seconds):
        directory = Path(tempfile.mkdtemp(prefix='run-', dir=self.data))
        process = None; job = None; logs = bytearray()
        def drain():
            while True:
                block = process.stdout.read(4096)
                if not block: return
                remaining = MAX_OUTPUT - len(logs)
                if remaining > 0: logs.extend(block[:remaining])
        try:
            (directory / 'request.json').write_text(json.dumps({'code': code, 'timeout_seconds': seconds}, ensure_ascii=False), encoding='utf-8')
            (directory / 'allowed.json').write_text(json.dumps(sorted(SYMBOLS)), encoding='utf-8')
            environment = dict(os.environ)
            for name in ('WOLFRAMINIT', 'MATHKERNELINIT'): environment.pop(name, None)
            process = subprocess.Popen([str(self.kernel), '-noinit', '-noprompt', '-noicon', '-script', str(ROOT / 'evaluate.wls')],
                cwd=directory, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
            job = JobObject(process)
            reader = threading.Thread(target=drain, daemon=True); reader.start()
            with self.lock: self.sessions[key]['_process'] = process
            deadline = time.monotonic() + seconds + 25
            terminal, detail = 'finished', ''
            while process.poll() is None:
                with self.lock: stopped = self.sessions[key]['_stop'].is_set()
                if stopped: terminal, detail = 'stopped', '已停止计算。'; break
                if time.monotonic() > deadline: terminal, detail = 'expired', '内核达到总时限，已终止。'; break
                time.sleep(.1)
            if process.poll() is None:
                job.close(); process.kill(); process.wait(timeout=5)
            job.close(); reader.join(timeout=3)
            result_file = directory / 'result.json'; result = {}
            if terminal == 'finished':
                if not result_file.is_file() or result_file.stat().st_size > 1024*1024:
                    terminal, detail = 'error', '内核没有返回结果；请检查语法、内核安装或缩小计算规模。'
                else:
                    result = json.loads(result_file.read_text(encoding='utf-8-sig'))
                    if not result.get('ok'): terminal, detail = 'error', str(result.get('detail', '计算失败。'))[:2000]
            images = {}
            for number in result.get('figures', [])[:4]:
                if type(number) is int and 1 <= number <= 4:
                    file = directory / f'figure-{number}.png'
                    if file.is_file() and file.stat().st_size <= 8*1024*1024:
                        data = file.read_bytes()
                        if data.startswith(b'\x89PNG\r\n\x1a\n'): images[number] = data
            log = logs.decode('utf-8', errors='replace').strip()
            with self.lock:
                s = self.sessions[key]
                if result.get('version'): self.version = result['version']
                s.update(state=terminal, detail=detail, revision=2, output=(str(result.get('output', '')) + ('\n\n' + log if log else ''))[:MAX_OUTPUT],
                    latex=result.get('latex', [])[:8], figures=list(images), _images=images,
                    locals=result.get('variables', [])[:40], globals=result.get('variables', [])[:40],
                    version=result.get('version', ''), seconds=result.get('seconds', 0), _process=None)
        except Exception:
            with self.lock: self.sessions[key].update(state='error', detail='Wolfram 内核启动或结果读取失败。', revision=2)
        finally:
            if job: job.close()
            if process and process.poll() is None:
                process.kill(); process.wait(timeout=5)
            if process and process.stdout: process.stdout.close()
            shutil.rmtree(directory, ignore_errors=True)
            self.slot.release()
