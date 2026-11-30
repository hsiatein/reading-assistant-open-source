"""Read-only, bounded execution-service probes; never start a language kernel."""
import asyncio
import os
import time
from .python_api import PythonRunner
from .browser_python import capability as python_browser_capability
from .browser_clang import capability as clang_capability
from .browser_rust import capability as rust_browser_capability


class CodeCapabilities:
    def __init__(self):
        self.cached = None
        self.expires = 0
        self.lock = asyncio.Lock()

    async def probe(self, language):
        if not os.getenv(language.upper() + '_RUNNER_URL'):
            return {'ready': False, 'runtime': 'pc', 'detail': '未配置计算服务'}
        try:
            runner = PythonRunner(language.upper() + '_RUNNER_SOCKET', language=language, timeout=3)
            data = await asyncio.wait_for(runner.request('GET', '/healthz'), 3.5)
            ready = data.get('ready') is True
            return {'ready': ready, 'runtime': 'pc', 'detail': '计算服务在线' if ready else '计算服务尚未就绪'}
        except Exception:
            return {'ready': False, 'runtime': 'pc', 'detail': '计算服务未连接'}

    async def get(self):
        async with self.lock:
            if self.cached is not None and time.monotonic() < self.expires:
                return self.cached
            names = ['python', 'julia', 'rust', 'wolfram', 'hardware']
            found = dict(zip(names, await asyncio.gather(*(self.probe(n) for n in names))))
            hardware = found.pop('hardware')
            for name in ['verilator', 'modelica', 'renode', 'circuitjs']:
                found[name] = dict(hardware)
            found['circuitjs']['detail'] = '浏览器模拟；资源服务在线' if hardware['ready'] else '电路模拟资源服务未连接'
            found['typescript'] = {'ready': True, 'runtime': 'browser', 'detail': '浏览器本地运行 · TypeScript 类型检查'}
            found['javascript'] = {'ready': True, 'runtime': 'browser', 'detail': '浏览器本地运行'}
            found['pyodide'] = python_browser_capability()
            found['c'] = clang_capability()
            found['cpp'] = clang_capability()
            found['rustwasm'] = rust_browser_capability()
            self.cached = {'languages': found}
            self.expires = time.monotonic() + 10
            return self.cached


def install_code_capabilities(app):
    service = CodeCapabilities()

    @app.get('/_assist/code/capabilities')
    async def capabilities():
        return await service.get()

    return service
