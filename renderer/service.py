"""Credential-free, networkless render worker. Each job gets a separate Unix uid."""
import asyncio,base64,json,os,resource,shutil,signal,socket,uuid,time
from pathlib import Path
from fastapi import FastAPI,HTTPException,Request
from pydantic import BaseModel,ConfigDict,Field
from typing import Literal
app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
ROOT=Path('/renders');lock=asyncio.Lock();next_uid=22000
class Render(BaseModel):
    model_config=ConfigDict(extra='forbid')
    html:str=Field(default='',max_length=300000)
    format:Literal['interactive','image','video','import-video']
    width:int=Field(default=960,ge=320,le=1280)
    height:int=Field(default=540,ge=240,le=900)
    seconds:float=Field(default=6,ge=1,le=20)
    data:str=Field(default='',max_length=45*1024*1024)

def limits():
    os.umask(0o077)
    for kind,value in [(resource.RLIMIT_CPU,150),(resource.RLIMIT_NPROC,200),(resource.RLIMIT_NOFILE,1024),(resource.RLIMIT_FSIZE,48*1024*1024),(resource.RLIMIT_CORE,0)]:resource.setrlimit(kind,(value,value))
def kill(uid):
    for p in Path('/proc').iterdir():
        if p.name.isdigit():
            try:
                if p.stat().st_uid==uid:os.kill(int(p.name),signal.SIGKILL)
            except (FileNotFoundError,ProcessLookupError,PermissionError):pass
@app.get('/healthz')
async def health():return {'ready':True,'formats':['interactive','image','video'],'busy':lock.locked()}
@app.post('/render')
async def render(body:Render,request:Request):
    global next_uid
    if lock.locked():raise HTTPException(429,'渲染器正在处理另一项任务，请稍后重试。')
    async with lock:
        uid=next_uid;next_uid+=1;folder=ROOT/uuid.uuid4().hex;folder.mkdir(mode=0o700);os.chown(folder,uid,uid);process=None
        try:
            request_file=folder/'request.json';request_file.write_text(body.model_dump_json());request_file.chmod(0o600);os.chown(request_file,uid,uid)
            process=await asyncio.create_subprocess_exec('/usr/local/bin/python','-I','/renderer/render.py',str(folder),cwd=folder,user=uid,group=uid,extra_groups=[],preexec_fn=limits,start_new_session=True,stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL,env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(folder),'TMPDIR':str(folder),'LANG':'C.UTF-8'})
            deadline=time.monotonic()+180
            while process.returncode is None:
                if await request.is_disconnected():raise HTTPException(499,'渲染已取消。')
                if time.monotonic()>deadline:raise TimeoutError()
                try:await asyncio.wait_for(process.wait(),1)
                except TimeoutError:pass
            result=folder/'result.json'
            if not result.exists():raise HTTPException(422,'渲染进程未完成，可能超出资源限制。请简化场景后重试。')
            meta=json.loads(result.read_text())
            if meta.get('error'):raise HTTPException(422,meta['error'][:2000])
            file=folder/('result.mp4' if body.format in ['video','import-video'] else 'result.png')
            if file.is_symlink() or not file.is_file() or file.stat().st_size>32*1024*1024:raise HTTPException(422,'渲染文件过大或无效。')
            meta['data']=base64.b64encode(file.read_bytes()).decode();return meta
        except TimeoutError:raise HTTPException(504,'渲染超过 180 秒，请减少画面大小、时长或计算量。')
        finally:
            kill(uid)
            if process:await process.wait()
            shutil.rmtree(folder,ignore_errors=True)
if __name__=='__main__':
    ROOT.mkdir(exist_ok=True);ROOT.chmod(0o711);control=Path('/control');control.mkdir(exist_ok=True);os.chown(control,0,1000);control.chmod(0o710)
    name='/control/render.sock';Path(name).unlink(missing_ok=True);s=socket.socket(socket.AF_UNIX);s.bind(name);os.chown(name,0,1000);os.chmod(name,0o660)
    import uvicorn
    uvicorn.run(app,fd=s.fileno(),host=None,port=None,log_level='warning',access_log=False)
