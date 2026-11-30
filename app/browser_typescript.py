"""Serve the lazy browser compiler. Never compile or execute reader code here."""
import json
from pathlib import Path
from fastapi import HTTPException
from fastapi.responses import FileResponse

ROOT = Path(__file__).resolve().parent
VERSION = '6.0.3'
ASSETS = ROOT / 'vendor/typescript' / VERSION


def install_browser_typescript(app):
    @app.get('/_assist/assets/typescript-engine.js')
    async def engine():
        return FileResponse(ROOT / 'typescript-engine.js', media_type='text/javascript')

    @app.get('/_assist/assets/typescript/{version}/{name}')
    async def compiler(version: str, name: str):
        if version != VERSION or name != 'typescript-worker.js':
            raise HTTPException(404)
        manifest = json.loads((ASSETS / 'manifest.json').read_text(encoding='utf-8'))
        return FileResponse(ASSETS / name, media_type='text/javascript', headers={
            'Cache-Control': 'public, max-age=31536000, immutable',
            'ETag': '"' + manifest['files'][name] + '"',
            'Content-Security-Policy': "default-src 'none'; connect-src 'none'; script-src 'none'",
            'X-Content-Type-Options': 'nosniff'})
