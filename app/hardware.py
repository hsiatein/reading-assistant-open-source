"""Same-origin backend bridge for the unified hardware laboratory."""
import mimetypes,re
from typing import Literal
from fastapi import HTTPException,Request
from fastapi.responses import Response
from pydantic import BaseModel,ConfigDict,Field
from .python_api import PythonRunner

class HardwareStart(BaseModel):
    model_config=ConfigDict(extra='forbid')
    kind:Literal['verilator','modelica','renode']
    code:str=Field(min_length=1,max_length=60000)
    mode:Literal['run','debug']='run'
    breakpoints:list[int]=Field(default_factory=list,max_length=100)
    duration:float=Field(default=2,gt=0,le=1000)
    intervals:int=Field(default=500,ge=10,le=5000)

class HardwareCommand(BaseModel):
    model_config=ConfigDict(extra='forbid')
    action:Literal['stop','pause','continue','next','step','instruction','memory']
    address:str=Field(default='0x80000000',pattern=r'^0x[0-9a-fA-F]{1,8}$')

def install_hardware(app,protect):
    runner=PythonRunner('HARDWARE_RUNNER_SOCKET','/hardware-control/hardware.sock','硬件实验',timeout=110)
    @app.post('/_assist/hardware/sessions')
    async def start(body:HardwareStart,request:Request):
        protect(request);return await runner.request('POST','/sessions',body.model_dump())
    @app.post('/_assist/hardware/sessions/{key}/command')
    async def command(key:str,body:HardwareCommand,request:Request):
        protect(request);return await runner.request('POST','/sessions/'+runner.session_key(key)+'/command',body.model_dump())
    @app.get('/_assist/hardware/{path:path}')
    async def get(path:str):
        asset=re.fullmatch(r'(?:lab|circuit)/[a-zA-Z0-9_./-]+',path) and '..' not in path.split('/')
        session=re.fullmatch(r'sessions/[a-f0-9]{32}(?:/files/(?:wave\.vcd|result\.csv))?',path)
        if not asset and not session and path!='healthz':raise HTTPException(404)
        if asset and not path.endswith(('.html','.js','.css','.json','.txt','.png','.gif','.jpg','.svg','.woff','.woff2','.ttf','.map')):raise HTTPException(404)
        raw=await runner.request('GET','/'+path,raw=True)
        mime=(mimetypes.guess_type(path)[0] or 'application/octet-stream') if asset else 'text/plain' if '/files/' in path else 'application/json'
        if path.endswith('.js'):mime='text/javascript'
        headers={}
        if '/files/' in path:headers['Content-Disposition']='attachment; filename="'+path.rsplit('/',1)[-1]+'"'
        if asset:headers['Cache-Control']='no-cache'
        return Response(raw,media_type=mime,headers=headers)
