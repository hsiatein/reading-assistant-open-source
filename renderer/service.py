"""Credential-free, networkless render worker. Each job gets a separate Unix uid."""
import asyncio,base64,json,os,resource,shutil,signal,socket,uuid,time
from pathlib import Path
from fastapi import FastAPI,HTTPException,Request
from pydantic import BaseModel,ConfigDict,Field
from typing import Literal
app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
ROOT=Path('/renders');lock=asyncio.Lock();next_uid=22000
intel_lock=asyncio.Lock()
class Analysis(BaseModel):
    model_config=ConfigDict(extra='forbid')
    kind:Literal['complete','hover','signature','definition','diagnostics']
    code:str=Field(max_length=60000)
    line:int=Field(default=1,ge=1,le=60001)
    column:int=Field(default=0,ge=0,le=60000)
    images:dict[str,str]=Field(default_factory=dict,max_length=12)
class Render(BaseModel):
    model_config=ConfigDict(extra='forbid')
    html:str=Field(default='',max_length=300000)
    format:Literal['interactive','image','video','import-video','typst']
    source:str=Field(default='',max_length=60000)
    images:dict[str,str]=Field(default_factory=dict,max_length=12)
    width:int=Field(default=960,ge=320,le=1280)
    height:int=Field(default=540,ge=240,le=900)
    seconds:float=Field(default=6,ge=1,le=20)
    data:str=Field(default='',max_length=45*1024*1024)
    require_ready:bool=False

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
async def health():return {'ready':True,'formats':['interactive','image','video','typst'],'visual_contract':1,'typst':'0.15.1','typst_intelligence':'Tinymist 0.15.0' if shutil.which('tinymist') else None,'busy':lock.locked()}
@app.post('/typst/analysis')
async def analysis(body:Analysis,request:Request):
    global next_uid
    if intel_lock.locked() or lock.locked():raise HTTPException(429,'Typst 服务忙，请稍后重试补全。')
    async with intel_lock:
        uid=next_uid;next_uid+=1;folder=ROOT/uuid.uuid4().hex;folder.mkdir(mode=0o700);os.chown(folder,uid,uid);process=None
        try:
            request_file=folder/'request.json';request_file.write_text(body.model_dump_json());request_file.chmod(0o600);os.chown(request_file,uid,uid)
            process=await asyncio.create_subprocess_exec('/usr/local/bin/python','/renderer/typst_intelligence.py',str(folder),cwd=folder,user=uid,group=uid,extra_groups=[],preexec_fn=limits,start_new_session=True,stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL,env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(folder),'TMPDIR':str(folder),'LANG':'C.UTF-8','RAYON_NUM_THREADS':'2','TOKIO_WORKER_THREADS':'2'})
            deadline=time.monotonic()+8
            while process.returncode is None:
                if await request.is_disconnected():raise HTTPException(499,'语言分析已取消。')
                if time.monotonic()>deadline:raise HTTPException(504,'Typst 语言分析超时；编辑和保存仍可用。')
                try:await asyncio.wait_for(process.wait(),.2)
                except TimeoutError:pass
            result=folder/'result.json'
            if not result.is_file() or result.stat().st_size>2*1024*1024:raise HTTPException(422,'语言分析未完成。')
            data=json.loads(result.read_text());data.pop('error',None);return data
        finally:
            kill(uid)
            if process:await process.wait()
            shutil.rmtree(folder,ignore_errors=True)
@app.post('/render')
async def render(body:Render,request:Request):
    global next_uid
    if lock.locked():raise HTTPException(429,'渲染器正在处理另一项任务，请稍后重试。')
    async with lock:
        uid=next_uid;next_uid+=1;folder=ROOT/uuid.uuid4().hex;folder.mkdir(mode=0o700);os.chown(folder,uid,uid);process=None
        try:
            request_file=folder/'request.json';request_file.write_text(body.model_dump_json());request_file.chmod(0o600);os.chown(request_file,uid,uid)
            worker='/renderer/typst_render.py' if body.format=='typst' else '/renderer/render.py'
            process=await asyncio.create_subprocess_exec('/usr/local/bin/python','-I',worker,str(folder),cwd=folder,user=uid,group=uid,extra_groups=[],preexec_fn=limits,start_new_session=True,stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL,env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(folder),'TMPDIR':str(folder),'LANG':'C.UTF-8'})
            deadline=time.monotonic()+(40 if body.format=='typst' else 180)
            while process.returncode is None:
                if await request.is_disconnected():raise HTTPException(499,'渲染已取消。')
                if time.monotonic()>deadline:raise TimeoutError()
                try:await asyncio.wait_for(process.wait(),1)
                except TimeoutError:pass
            result=folder/'result.json'
            if not result.exists() or result.stat().st_size>24*1024*1024:raise HTTPException(422,'渲染进程未完成或输出过大，请简化内容后重试。')
            meta=json.loads(result.read_text())
            if meta.get('error'):raise HTTPException(422,meta['error'][:2000])
            if body.format=='typst':return meta
            file=folder/('result.mp4' if body.format in ['video','import-video'] else 'result.png')
            if file.is_symlink() or not file.is_file() or file.stat().st_size>32*1024*1024:raise HTTPException(422,'渲染文件过大或无效。')
            meta['data']=base64.b64encode(file.read_bytes()).decode();return meta
        except TimeoutError:raise HTTPException(504,'Typst 编译超时，请简化内容。' if body.format=='typst' else '渲染超过 180 秒，请减少画面大小、时长或计算量。')
        finally:
            kill(uid)
            if process:await process.wait()
            shutil.rmtree(folder,ignore_errors=True)
if __name__=='__main__':
    ROOT.mkdir(exist_ok=True);ROOT.chmod(0o711);control=Path('/control');control.mkdir(exist_ok=True);os.chown(control,0,1000);control.chmod(0o710)
    name='/control/render.sock';Path(name).unlink(missing_ok=True);s=socket.socket(socket.AF_UNIX);s.bind(name);os.chown(name,0,1000);os.chmod(name,0o660)
    import uvicorn
    uvicorn.run(app,fd=s.fileno(),host=None,port=None,log_level='warning',access_log=False)
