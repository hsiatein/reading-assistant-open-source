"""One offline worker for CircuitJS assets, Renode, OpenModelica and Verilator."""
import asyncio, codecs, functools, json, mimetypes, os, re, resource, shutil, signal, socket, stat, time, uuid
from pathlib import Path
from typing import Literal
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from formats import csv_plot, vcd_wave
from gdb_rpc import GDB

ROOT=Path('/runs');SOCKET='/control/hardware.sock';MAX_AGE=600
versions=json.loads(Path('/runner/versions.json').read_text())
app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
sessions={};lock=asyncio.Lock();next_uid=30000

class Start(BaseModel):
    model_config=ConfigDict(extra='forbid')
    kind:Literal['verilator','modelica','renode']
    code:str=Field(min_length=1,max_length=60000)
    mode:Literal['run','debug']='run'
    breakpoints:list[int]=Field(default_factory=list,max_length=100)
    duration:float=Field(default=2,gt=0,le=1000)
    intervals:int=Field(default=500,ge=10,le=5000)

class Command(BaseModel):
    model_config=ConfigDict(extra='forbid')
    action:Literal['stop','pause','continue','next','step','instruction','memory']
    address:str=Field(default='0x80000000',pattern=r'^0x[0-9a-fA-F]{1,8}$')

def kill_uid(uid):
    for p in Path('/proc').iterdir():
        if p.name.isdigit():
            try:
                if p.stat().st_uid==uid:os.kill(int(p.name),signal.SIGKILL)
            except (OSError,ProcessLookupError):pass

def limits(jit=False):
    os.umask(0o077)
    # .NET reserves a large virtual heap; physical memory is bounded by the container.
    # Renode's .NET JIT uses large anonymous memory files and loads many assemblies.
    # Its real writable storage remains bounded by the /runs and /tmp tmpfs mounts.
    bounds=[(resource.RLIMIT_CPU,120),(resource.RLIMIT_NPROC,160),(resource.RLIMIT_NOFILE,1024 if jit else 256),(resource.RLIMIT_CORE,0)]
    if not jit:bounds.append((resource.RLIMIT_FSIZE,32*1024**2))
    for key,value in bounds:
        resource.setrlimit(key,(value,value))

def read_file(path,limit=4*1024**2):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        info=os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size>limit:raise ValueError('结果文件超出大小限制')
        with os.fdopen(fd,'rb',closefd=False) as f:return f.read(limit+1)
    finally:os.close(fd)

class Session:
    def __init__(self,body):
        global next_uid
        next_uid+=1;self.uid=next_uid;self.id=uuid.uuid4().hex;self.created=time.monotonic();self.body=body
        self.folder=ROOT/self.id;self.folder.mkdir(mode=0o700);os.chown(self.folder,self.uid,self.uid)
        self.state={'id':self.id,'kind':body.kind,'state':'running','detail':'正在准备实验…','output':'','uart':'',
                    'line':None,'locals':[],'registers':[],'assembly':[],'memory':None,'result':None,'files':[]}
        self.files={};self.gdb=None;self.ready=False;self.busy=False;self.processes=[];self.task=None
    def update(self,**kw):
        if self.state['state'] in ('stopped','expired','error') and kw.get('state') in ('running','paused','finished'):return
        self.state.update(kw)
    def write(self,name,text):
        p=self.folder/name;p.write_text(text,encoding='utf-8');p.chmod(0o644);return p
    def options(self):
        return dict(cwd=self.folder,user=self.uid,group=self.uid,extra_groups=[],preexec_fn=limits,start_new_session=True,
            env={'PATH':'/opt/renode:/usr/local/bin:/usr/bin:/bin','HOME':str(self.folder),'TMPDIR':str(self.folder),
                 'LANG':'C.UTF-8','OPENMODELICALIBRARY':'/opt/modelica',
                 'DOTNET_EnableDiagnostics':'0','DOTNET_GCHeapHardLimit':'0x60000000'})
    def log(self,text):
        room=100000-len(self.state['output']);self.state['output']+=text[:max(0,room)]
        if len(text)>room:raise RuntimeError('日志超过 100 KB 上限')
    async def spawn(self,args,interactive=False):
        options=self.options()
        if args[0]=='/opt/renode/renode':options['preexec_fn']=functools.partial(limits,jit=True)
        p=await asyncio.create_subprocess_exec(*args,stdin=asyncio.subprocess.PIPE if interactive else asyncio.subprocess.DEVNULL,
              stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.STDOUT,limit=256*1024,**options)
        self.processes.append(p);return p
    async def drain(self,p):
        decoder=codecs.getincrementaldecoder('utf-8')('replace')
        while chunk:=await p.stdout.read(4096):self.log(decoder.decode(chunk))
        self.log(decoder.decode(b'',final=True));return await p.wait()
    async def run_command(self,args,timeout=120):
        p=await self.spawn(args)
        code=await asyncio.wait_for(self.drain(p),timeout)
        if code:raise RuntimeError(f'工具退出，状态码 {code}；请检查日志。')
    async def run(self):
        try:
            if self.body.kind=='renode':await self.renode()
            elif self.body.kind=='verilator':await self.verilator()
            else:await self.modelica()
        except asyncio.CancelledError:pass
        except Exception as e:
            self.update(state='error',detail=str(e) or '实验执行超时。');kill_uid(self.uid)
        finally:
            if self.body.kind!='renode' or self.state['state'] in ('error','stopped','expired'):self.cleanup()
    def cleanup(self):
        kill_uid(self.uid)
        if self.folder.exists():shutil.rmtree(self.folder,ignore_errors=True)
    async def expire(self):
        await asyncio.sleep(MAX_AGE)
        if self.state['state'] in ('running','paused'):self.update(state='expired',detail='实验已达到 10 分钟上限。')
        self.cleanup();sessions.pop(self.id,None)
    def save_result(self,name,data):
        self.files[name]=data;self.state['files']=list(self.files)
    async def verilator(self):
        self.write('main.sv',self.body.code);self.update(detail='编译 SystemVerilog…')
        await self.run_command(['verilator','--binary','--timing','--trace','--top-module','Main','-Wno-fatal','-j','2','--Mdir','obj','main.sv'])
        self.update(detail='运行仿真…');await self.run_command([str(self.folder/'obj/VMain')],45)
        wave=self.folder/'wave.vcd'
        if wave.exists():
            raw=read_file(wave,8*1024**2);self.state['result']=vcd_wave(raw.decode('utf-8','replace'));self.save_result('wave.vcd',raw)
        self.update(state='finished',detail='仿真完成。' if wave.exists() else '运行完成；使用 $dumpfile("wave.vcd") 和 $dumpvars 导出波形。')
    async def modelica(self):
        self.write('Main.mo',self.body.code)
        script=f'loadModel(Modelica, {{"4.0.0"}});\nloadFile("Main.mo");\ngetErrorString();\nbuildModel(Main, stopTime={self.body.duration}, numberOfIntervals={self.body.intervals}, outputFormat="csv");\ngetErrorString();\n'
        self.write('build.mos',script);self.update(detail='编译 Modelica 模型…')
        await self.run_command(['omc','build.mos'])
        if not (self.folder/'Main').is_file():raise RuntimeError('模型未生成；请检查语法，并将顶层模型命名为 Main。')
        self.update(detail='求解物理模型…');await self.run_command([str(self.folder/'Main'),'-r=result.csv'],90)
        raw=read_file(self.folder/'result.csv',8*1024**2)
        self.state['result']=csv_plot(raw.decode('utf-8','replace'));self.save_result('result.csv',raw)
        self.update(state='finished',detail='求解完成；可选择变量比较曲线。')
    async def renode(self):
        self.write('main.c',self.body.code)
        self.write('start.S','.section .text.start\n.global _start\n_start:\n la sp, _stack\n call main\n.global _exit\n_exit:\n j _exit\n')
        self.write('link.ld','ENTRY(_start)\nMEMORY { RAM (rwx) : ORIGIN = 0x80000000, LENGTH = 16K }\nSECTIONS { .text : { *(.text.start) *(.text*) } > RAM\n.rodata : { *(.rodata*) } > RAM\n.data : { *(.data*) *(.sdata*) } > RAM\n.bss : { *(.bss*) *(.sbss*) *(COMMON) } > RAM\n_stack = ORIGIN(RAM) + LENGTH(RAM); }')
        await self.run_command(['riscv64-unknown-elf-gcc','-march=rv32imac','-mabi=ilp32','-g','-gdwarf-4','-O0','-ffreestanding','-nostdlib','-fno-builtin','-msmall-data-limit=0','-Wl,--no-relax','-T','link.ld','start.S','main.c','-o','firmware.elf'])
        script=f'mach create\nmachine LoadPlatformDescription @/opt/renode/platforms/cpus/sifive-fe310.repl\nsysbus LoadELF @{self.folder}/firmware.elf\nsysbus.uart0 CreateFileBackend @{self.folder}/uart.log true\nmachine StartGdbServer 3333\n'
        self.write('board.resc',script)
        p=await self.spawn(['/opt/renode/renode','--disable-gui','--console',str(self.folder/'board.resc')],True)
        asyncio.create_task(self.drain(p));self.update(detail='连接 RISC-V 虚拟开发板…')
        for _ in range(100):
            if p.returncode is not None:raise RuntimeError(f'Renode 启动失败（{p.returncode}）；请查看日志。')
            # A connect/disconnect readiness probe resumes Renode before breakpoints
            # are installed. Observe the listening socket without becoming a client.
            listening=False
            for table in ('/proc/net/tcp','/proc/net/tcp6'):
                for row in Path(table).read_text().splitlines()[1:]:
                    fields=row.split()
                    if fields[1].endswith(':0D05') and fields[3]=='0A':listening=True
            if listening:break
            await asyncio.sleep(.1)
        else:raise RuntimeError('Renode 调试端口未就绪。')
        g=await self.spawn(['gdb-multiarch','--interpreter=mi2','--quiet','--nx'],True);self.gdb=GDB(g,self.on_stop)
        await self.gdb.command('-gdb-set mi-async on');await self.gdb.command('-gdb-set pagination off')
        await self.gdb.command('-file-exec-and-symbols '+str(self.folder/'firmware.elf'))
        await self.gdb.command('-target-select remote 127.0.0.1:3333')
        await self.gdb.command('-break-insert _exit')
        for line in self.body.breakpoints:await self.gdb.command(f'-break-insert main.c:{line}')
        if self.body.mode=='debug':await self.gdb.command('-break-insert -t main')
        self.ready=True;self.update(state='running',detail='固件运行中…');await self.gdb.command('-exec-continue')
    async def on_stop(self,payload):
        if not self.ready or self.state['state'] in ('finished','stopped','error','expired'):return
        try:
            frame=payload.get('frame') or {};self.update(detail='正在读取调试现场…',line=int(frame.get('line',0)) or None)
            self.refresh_uart()
            if frame.get('func')=='_exit':
                self.update(state='finished',detail='main 已返回，固件实验完成。');self.cleanup();return
            data=await self.gdb.command('-stack-list-variables --simple-values');self.state['locals']=(data.get('variables') or [])[:80]
            names=(await self.gdb.command('-data-list-register-names')).get('register-names',[])
            values=(await self.gdb.command('-data-list-register-values x '+' '.join(str(x) for x in range(33)))).get('register-values',[])
            self.state['registers']=[{'name':names[int(x['number'])] if int(x['number'])<len(names) else x['number'],'value':x['value']} for x in values]
            pc=frame.get('addr','0x80000000')
            self.state['assembly']=(await self.gdb.command(f'-data-disassemble -s {pc} -e {int(pc,16)+24} -- 0')).get('asm_insns',[])
            self.update(state='paused',detail='已暂停：'+payload.get('reason',''))
        except Exception as e:self.update(state='paused',detail='已暂停；部分调试数据不可用：'+str(e))
    def refresh_uart(self):
        try:self.state['uart']=read_file(self.folder/'uart.log',100000).decode('utf-8','replace')
        except (OSError,ValueError):pass
    async def command(self,body):
        if body.action=='stop':
            self.update(state='stopped',detail='实验已停止。');self.task.cancel();self.cleanup();return
        if not self.gdb or not self.ready:raise HTTPException(409,'请等待固件调试器就绪。')
        if body.action=='pause':
            if self.state['state']!='running':raise HTTPException(409,'固件当前未运行。')
            await self.gdb.command('-exec-interrupt');return
        if self.state['state']!='paused' or self.busy:raise HTTPException(409,'请先暂停固件。')
        self.busy=True
        try:
            if body.action=='memory':
                self.state['memory']=await self.gdb.command(f'-data-read-memory-bytes {body.address} 64');return
            cmd={'continue':'-exec-continue','next':'-exec-next','step':'-exec-step','instruction':'-exec-step-instruction'}[body.action]
            self.update(state='running',detail='固件运行中…',line=None);await self.gdb.command(cmd)
        finally:self.busy=False

@app.get('/healthz')
async def health():return {'ready':True,'tools':versions,'network':False,'max_sessions':1,'session_seconds':MAX_AGE}

@app.get('/circuit/{path:path}')
async def circuit(path:str):
    root=Path('/opt/circuitjs');file=(root/path).resolve()
    if not file.is_relative_to(root) or not file.is_file() or file.suffix not in ('.html','.js','.css','.txt','.png','.gif','.jpg','.svg','.woff','.woff2','.ttf','.map'):raise HTTPException(404)
    return FileResponse(file)

@app.get('/lab/{name}')
async def lab(name:str):
    if name not in ('index.html','lab.js','lab.css','examples.json'):raise HTTPException(404)
    return FileResponse(Path('/runner/web')/name)

def session(key):
    if key not in sessions:raise HTTPException(404,'实验已过期或服务已重启，请重新运行。')
    return sessions[key]

@app.post('/sessions')
async def start(body:Start):
    if len(body.code.splitlines())>2000:raise HTTPException(400,'代码最多 2000 行。')
    if any(n<1 or n>len(body.code.splitlines()) for n in body.breakpoints):raise HTTPException(400,'断点行号超出代码范围。')
    async with lock:
        if any(s.state['state'] in ('running','paused') for s in sessions.values()):raise HTTPException(409,'已有硬件实验正在运行，请先停止它。')
        if len(sessions)>=8:
            old=min(sessions.values(),key=lambda s:s.created);old.cleanup();sessions.pop(old.id,None)
        s=Session(body);sessions[s.id]=s;s.task=asyncio.create_task(s.run());asyncio.create_task(s.expire())
    return s.state

@app.get('/sessions/{key}')
async def state(key:str):
    s=session(key);s.refresh_uart();return s.state

@app.post('/sessions/{key}/command')
async def command(key:str,body:Command):
    s=session(key)
    try:await s.command(body)
    except (RuntimeError,TimeoutError) as e:raise HTTPException(409,str(e))
    return s.state

@app.get('/sessions/{key}/files/{name}')
async def file(key:str,name:str):
    s=session(key)
    if name not in s.files:raise HTTPException(404)
    return Response(s.files[name],media_type='text/plain',headers={'Content-Disposition':f'attachment; filename="{name}"'})

if __name__=='__main__':
    ROOT.mkdir(exist_ok=True,mode=0o711);ROOT.chmod(0o711)
    p=Path('/control');p.mkdir(exist_ok=True);os.chown(p,0,1000);p.chmod(0o710)
    Path(SOCKET).unlink(missing_ok=True);sock=socket.socket(socket.AF_UNIX);sock.bind(SOCKET)
    os.chown(SOCKET,0,1000);os.chmod(SOCKET,0o660)
    import uvicorn
    uvicorn.run(app,fd=sock.fileno(),log_level='warning',access_log=False)
