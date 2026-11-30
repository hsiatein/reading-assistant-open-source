"""Pinned Rust static resources. No reader Rust code runs on this server."""
from functools import lru_cache
import json
from pathlib import Path
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse

ROOT=Path(__file__).resolve().parent
VERSION='weblings-test7-d0cd7a9'
ASSETS=ROOT/'vendor/rust'/VERSION

@lru_cache(maxsize=1)
def manifest():
    try:
        data=json.loads((ASSETS/'manifest.json').read_text(encoding='utf-8'))
        if data['version']!=VERSION or not all((ASSETS/item['file']).is_file() for item in data['files'].values()):return None
        return data
    except (OSError,ValueError,KeyError):return None

def capability():
    return {'ready':manifest() is not None,'runtime':'browser','detail':'浏览器 Rust 1.96.0-dev · 实验性 · edition 2024' if manifest() else '尚未准备 Rust 资源'}

def install_browser_rust(app):
    @app.get('/_assist/assets/rust/{version}/{name}')
    async def resource(version: str,name: str):
        data=manifest()
        if version!=VERSION or not data or name not in data['files']:raise HTTPException(404)
        entry=data['files'][name]
        headers={'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin',
                 'Cache-Control':'public, max-age=31536000, immutable','ETag':'"'+entry['sha256']+'"','X-Content-Type-Options':'nosniff'}
        if entry['gzip']:headers['Content-Encoding']='gzip'
        return FileResponse(ASSETS/entry['file'],media_type='application/wasm' if name.endswith('.wasm') else 'text/javascript' if name.endswith('.js') else 'application/octet-stream',headers=headers)

    @app.get('/_assist/assets/rust-browser-engine.js')
    async def engine():return FileResponse(ROOT/'rust-browser-engine.js',media_type='text/javascript')

    @app.get('/_assist/assets/rust-browser-worker.js')
    async def worker():return FileResponse(ROOT/'vendor/rust-browser-worker.js',media_type='text/javascript',headers={'Access-Control-Allow-Origin':'*','Cross-Origin-Resource-Policy':'cross-origin'})

    @app.get('/_assist/assets/rust-browser-frame.html')
    async def frame(request:Request):
        origin=str(request.base_url).rstrip('/');assets=origin+'/_assist/assets/rust/'+VERSION+'/'
        return FileResponse(ROOT/'browser-frame.html',media_type='text/html',headers={
            'Content-Security-Policy':"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: "+assets+' '+origin+"/_assist/assets/rust-browser-worker.js; worker-src blob:; connect-src "+assets+"; base-uri 'none'; form-action 'none'",
            'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'})
