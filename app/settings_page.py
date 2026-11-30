"""Standalone assistant preferences; it never creates reading activity."""
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import FileResponse, HTMLResponse

ROOT = Path(__file__).resolve().parent
ASSETS = {
    'settings.css', 'settings.js', 'site-navigation.css', 'backup-settings.js',
    'ai-settings.css', 'ai-settings.js', 'companion.css', 'companion.js',
}


def install_settings_page(app):
    @app.get('/settings', response_class=HTMLResponse)
    async def settings_page():
        return HTMLResponse((ROOT / 'settings.html').read_text(encoding='utf-8'),
                            headers={'Cache-Control': 'no-store'})

    @app.get('/_assist/assets/settings/{name}')
    async def settings_asset(name: str):
        if name not in ASSETS:
            raise HTTPException(404)
        return FileResponse(ROOT / name, headers={'Cache-Control': 'no-cache'})
