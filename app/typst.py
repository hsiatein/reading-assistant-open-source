"""Forward Typst language queries to the PC; never execute them on NAS."""
import asyncio
import base64
from pathlib import Path
import re
from typing import Literal
from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field
from .artifacts import Renderer


class Analysis(BaseModel):
    model_config = ConfigDict(extra='forbid')
    kind: Literal['complete', 'hover', 'signature', 'definition', 'diagnostics']
    code: str = Field(max_length=60000)
    line: int = Field(default=1, ge=1, le=60001)
    column: int = Field(default=0, ge=0, le=60000)


def install_typst(app, store, owner, protect):
    @app.post('/_assist/typst/analysis')
    async def analysis(body: Analysis, request: Request):
        protect(request)
        images = {}
        total = 0
        for key in sorted(set(re.findall(r'/_assist/images/([a-f0-9]{32})', body.code)))[:12]:
            saved = store.image(key, owner)
            file = Path(saved) if saved else None
            if file and file.is_file() and not file.is_symlink():
                total += file.stat().st_size
                if total > 24*1024*1024:
                    break
                images[key] = base64.b64encode(file.read_bytes()).decode()
        try:
            return await asyncio.wait_for(Renderer().request('/typst/analysis', {**body.model_dump(), 'images': images}), 10)
        except (ValueError, TimeoutError) as error:
            return {'unavailable': True, 'detail': str(error) or 'Typst 语言服务超时；编辑和保存仍可用。'}
