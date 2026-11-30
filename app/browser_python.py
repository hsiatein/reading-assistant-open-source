"""Static, versioned Pyodide assets. Reader code only executes in the browser."""
from functools import lru_cache
import json
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse

ROOT = Path(__file__).resolve().parent
VERSION = '314.0.7'
ASSETS = ROOT / 'vendor/pyodide' / VERSION


@lru_cache(maxsize=1)
def manifest():
    try:
        data = json.loads((ASSETS / 'manifest.json').read_text(encoding='utf-8'))
        if data['version'] != VERSION or not all((ASSETS / n).is_file() for n in data['files']):
            return None
        return data
    except (OSError, ValueError, KeyError):
        return None


def capability():
    return {'ready': manifest() is not None, 'runtime': 'browser',
            'detail': '浏览器本地运行 · 常用库按需加载' if manifest() else '尚未准备 Pyodide 资源'}


def install_browser_python(app):
    @app.get('/_assist/assets/pyodide/{version}/{name}')
    async def asset(version: str, name: str):
        data = manifest()
        if version != VERSION or not data or name not in data['files']:
            raise HTTPException(404, '未提供此浏览器 Python 资源。')
        mime = 'text/javascript' if name.endswith(('.js', '.mjs')) else 'application/wasm' if name.endswith('.wasm') else 'application/json' if name.endswith('.json') else 'application/octet-stream'
        return FileResponse(ASSETS / name, media_type=mime, headers={
            'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'ETag': '"' + data['files'][name] + '"', 'X-Content-Type-Options': 'nosniff'})

    @app.get('/_assist/assets/pyodide-engine.js')
    async def engine():
        return FileResponse(ROOT / 'pyodide-engine.js', media_type='text/javascript')

    @app.get('/_assist/assets/pyodide-frame.html')
    async def frame(request: Request):
        # The opaque-origin worker may only download the pinned local runtime. It
        # cannot access the reader page, assistant APIs or arbitrary network hosts.
        origin = str(request.base_url).rstrip('/')
        assets = origin + '/_assist/assets/pyodide/' + VERSION + '/'
        return FileResponse(ROOT / 'browser-frame.html', media_type='text/html', headers={
            'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: " + assets + "; worker-src blob:; connect-src " + assets + "; base-uri 'none'; form-action 'none'",
            'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache'})
