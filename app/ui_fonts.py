"""Same-origin UI fonts, with optional display fonts kept outside the source release."""
from pathlib import Path
from fastapi import HTTPException
from fastapi.responses import FileResponse, Response

ROOT = Path(__file__).resolve().parent
VENDOR = ROOT/'vendor/fonts'
OPTIONAL = {
    'Beaufort-Regular.otf': ('BA Beaufort', '400'),
    'Beaufort-Medium.otf': ('BA Beaufort', '500 600'),
    'Beaufort-Bold.otf': ('BA Beaufort', '650 900'),
    'Spiegel-Regular.otf': ('BA Spiegel', '400 500'),
    'Spiegel-SemiBold.otf': ('BA Spiegel', '550 650'),
    'Spiegel-Bold.otf': ('BA Spiegel', '700 900'),
}

def font_css(data):
    faces = []
    for name, (family, weight) in OPTIONAL.items():
        path = data/'ui-fonts'/name
        if path.is_file() and not path.is_symlink():
            faces.append(f'@font-face{{font-family:"{family}";font-style:normal;font-weight:{weight};font-display:swap;src:url("/_assist/assets/ui-fonts/{name}") format("opentype")}}')
    return '\n'.join(faces)+ '\n'+(VENDOR/'noto-serif-sc.css').read_text(encoding='utf-8')+'\n'+(ROOT/'ui-fonts.css').read_text(encoding='utf-8')

def install_ui_fonts(app, data):
    public = {path.name:path for path in VENDOR.glob('*.woff2')}

    @app.get('/_assist/assets/ui-fonts.css')
    async def stylesheet():
        return Response(font_css(data), media_type='text/css', headers={'Cache-Control':'no-cache'})

    @app.get('/_assist/assets/ui-fonts/{name}')
    async def font(name: str):
        path = data/'ui-fonts'/name if name in OPTIONAL else public.get(name)
        if path is None or not path.is_file() or path.is_symlink():
            raise HTTPException(404)
        return FileResponse(path, media_type='font/otf' if name in OPTIONAL else 'font/woff2',
                            headers={'Cache-Control':'public, max-age=86400'})
