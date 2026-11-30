"""Board-scoped media tools and immutable visual source revisions."""
import asyncio,base64,hashlib,html,io,ipaddress,json,os,socket,time,uuid
from pathlib import Path
from urllib.parse import urlsplit,urljoin
import httpx
from bs4 import BeautifulSoup
from PIL import Image
from fastapi import HTTPException,Request,Query
from fastapi.responses import FileResponse,HTMLResponse,Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel,ConfigDict,Field
from typing import Literal
from .content import normalize_image
from .math_board import INSTRUCTIONS as GRAPH_INSTRUCTIONS
from .visual_contract import INSTRUCTIONS as VISUAL_INSTRUCTIONS,source_warnings,validation_ok
from .visual_delivery import VisualDelivery

class Visual(BaseModel):
    model_config=ConfigDict(extra='forbid',allow_inf_nan=False)
    title:str=Field(min_length=1,max_length=160)
    format:Literal['interactive','image','video']='interactive'
    source:str=Field(min_length=1,max_length=60000)
    width:int=Field(default=960,ge=320,le=1280)
    height:int=Field(default=540,ge=240,le=900)
    seconds:float=Field(default=6,ge=1,le=20)
    retry_of:str|None=Field(default=None,pattern='^[0-9a-f]{32}$',description='修复失败的作品时填写原 attempt_id。')
class ImportMedia(BaseModel):
    model_config=ConfigDict(extra='forbid')
    title:str=Field(min_length=1,max_length=160)
    url:str=Field(min_length=1,max_length=2000)
    retry_of:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')
class ReadArtifact(BaseModel):
    model_config=ConfigDict(extra='forbid')
    artifact_id:str=Field(pattern='^[0-9a-f]{32}$')
class Revise(Visual):
    post_revision:int=Field(ge=1)

TOOLS=[{'type':'function','name':name,'description':description,'inputSchema':model.model_json_schema()} for name,description,model in [
 ('publish_visual','创建并发布一张可视化卡片到当前 AI 回复。支持完整 HTML/CSS/JS、Canvas、SVG、Three.js。format=interactive 保存可交互页面和截图；image 导出 PNG；video 导出 1–20 秒、15fps 的 MP4，必须定义 window.renderFrame(t) 按秒绘制每帧。可用 import * as THREE from "three" 及 import {OrbitControls} from "three/addons/controls/OrbitControls.js"。库已本地提供，无 CDN、网络和本地文件访问。请让页面自包含、适应容器、中文标注清楚；可添加滑块、按钮、拖动交互。工具会实际渲染校验并返回截图或错误，可修正代码再次调用。卡片自动附在回复，无需粘贴完整源码到正文。',Visual),
 ('import_media','从公开 HTTP(S) 直链下载图片或视频，保存到 NAS 并附在当前回复。支持 PNG/JPEG/WebP（8 MB）、MP4/WebM（32 MB，120 秒内）。只接受真实文件链接，不接受网页、登录链接、本机文件和局域网地址。保留来源 URL。不要编造 URL。生成示意图或动画请使用 publish_visual。',ImportMedia),
 ('read_visual','读取本讨论板内已有媒体或可视化的元数据及完整源码，用于继续改进；不能读取其他讨论板或服务器文件。',ReadArtifact),
]]
TOOLS[0]['description']+='\n'+VISUAL_INSTRUCTIONS

def policy(origin):
    return "default-src 'none'; script-src 'unsafe-inline' "+origin+"/_assist/visual-libs/; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; media-src data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'"
def compile_html(source,origin='http://visual.local',*,strict=False,token=''):
    warnings=source_warnings(source)
    if strict and warnings:raise ValueError('作品源码不受支持：'+' '.join(warnings))
    soup=BeautifulSoup(source,'html.parser')
    for n in soup.select('base,meta[http-equiv],script[type="importmap"]'):n.decompose()
    imports=json.dumps({'imports':{'three':origin+'/_assist/visual-libs/three.module.js','three/addons/':origin+'/_assist/visual-libs/addons/'}})
    head='<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="'+html.escape(policy(origin),quote=True)+'"><script type="importmap">'+imports+'</script><style>html,body{margin:0;min-height:100%;font:16px/1.6 system-ui,sans-serif}*{box-sizing:border-box}canvas{max-width:100%}img,svg{max-width:100%}</style>'
    config=json.dumps({'origin':origin,'token':token,'warnings':warnings},ensure_ascii=False).replace('<','\\u003c')
    runtime=(Path(__file__).parent/'visual-runtime.js').read_text(encoding='utf-8')
    head+='<script>window.__bookVisualConfig='+config+';'+runtime+'</script>'
    if 'JXG' in source or 'JSXGraph' in source:
        head+='<script src="'+html.escape(origin,quote=True)+'/_assist/visual-libs/jsxgraph-1.13.3.js"></script><script>JXG.Options.jc.compile=false;</script>'
    if soup.head:soup.head.insert(0,BeautifulSoup(head,'html.parser'));return str(soup)
    return '<!doctype html><html><head>'+head+'</head><body>'+str(soup)+'</body></html>'

class Renderer:
    async def request(self,path,body=None):
        endpoint=os.getenv('RENDERER_URL','').rstrip('/')
        if not endpoint and os.getenv('ASSIST_REMOTE_EXECUTION_ONLY')=='1':raise ValueError('未配置本机渲染服务；NAS 不执行渲染代码。')
        transport=httpx.AsyncHTTPTransport() if endpoint else httpx.AsyncHTTPTransport(uds=os.getenv('RENDERER_SOCKET','/render-control/render.sock'))
        try:
            async with httpx.AsyncClient(transport=transport,timeout=210,trust_env=False) as client:r=await client.request('POST' if body is not None else 'GET',(endpoint or 'http://renderer')+path,json=body,headers={'X-Book-Assistant':'1'})
        except httpx.HTTPError:raise ValueError('渲染服务暂时不可用，请稍后再试。')
        if r.status_code!=200:
            try:detail=r.json().get('detail','渲染失败')
            except ValueError:detail='渲染服务发生内部错误，请稍后重试。'
            raise ValueError(str(detail)[:2000])
        return r.json()

class Artifacts:
    def __init__(self,repo,data):
        self.repo=repo;self.db=repo.db;self.root=data/'artifacts';self.root.mkdir(exist_ok=True);self.renderer=Renderer();self.lock=asyncio.Lock()
        self.db.executescript('''CREATE TABLE IF NOT EXISTS discussion_artifacts(id TEXT PRIMARY KEY,board TEXT,post TEXT,title TEXT,format TEXT,source TEXT,path TEXT,mime TEXT,sha256 TEXT,width INTEGER,height INTEGER,seconds REAL,origin TEXT,previous TEXT,created REAL);
        CREATE INDEX IF NOT EXISTS discussion_artifacts_board ON discussion_artifacts(board);''');self.db.commit()
        self.delivery=repo.delivery=VisualDelivery(self.db)
        self.db.execute('CREATE TABLE IF NOT EXISTS discussion_tool_threads(conversation TEXT PRIMARY KEY,thread TEXT)')
        if 'tools_version' not in [r[1] for r in self.db.execute('PRAGMA table_info(discussion_tool_threads)')]:self.db.execute("ALTER TABLE discussion_tool_threads ADD COLUMN tools_version TEXT DEFAULT 'media-v1'")
        self.db.commit();self.tools_version='media-v1'
    def tool_thread(self,conversation,thread,version=None):
        return bool(self.db.execute('SELECT 1 FROM discussion_tool_threads WHERE conversation=? AND thread=? AND tools_version=?',(conversation,thread,version or self.tools_version)).fetchone())
    def remember_thread(self,conversation,thread,version=None):
        self.db.execute('INSERT OR REPLACE INTO discussion_tool_threads VALUES(?,?,?)',(conversation,thread,version or self.tools_version));self.db.commit()
    def get(self,key,board=None):
        row=self.db.execute('SELECT * FROM discussion_artifacts WHERE id=?',(key,)).fetchone()
        if not row or (board and row['board']!=board):raise ValueError('作品不存在或不属于当前讨论板。')
        return dict(row)
    def info(self,row):
        return {**{k:v for k,v in row.items() if k not in ['path','source']},'validation':self.delivery.validation('artifact',row['id'],row['source']),'source_warnings':source_warnings(row['source']) if row['source'] else []}
    def attached(self,board,key):
        row=self.get(key,board);post=self.repo.post(row['post'],board)
        if not post or not any(a.get('id')==key and a['type']=='artifact' for a in post['assets']):raise ValueError('该作品已被新版本替代，请刷新讨论。')
        return row,post
    def save(self,board,post,title,format,data,mime,*,source='',width=None,height=None,seconds=None,origin='',previous=None,expected_revision=None,actor='assistant',reason='更新作品附件'):
        current=self.repo.post(post,board)
        if not current:raise ValueError('目标回复不存在。')
        if expected_revision is not None and current['revision']!=expected_revision:raise ValueError('纸条已在其他页面修改；请刷新后再保存，源码草稿仍保留。')
        if len(current['assets'])>=8 and not previous:raise ValueError('每张纸条最多 8 个附件。')
        key=uuid.uuid4().hex;ext='.mp4' if mime=='video/mp4' else '.png';file=self.root/(key+ext);file.write_bytes(data);file.chmod(0o600)
        self.repo.versions.record(post,'legacy','修改前版本')
        self.db.execute('INSERT INTO discussion_artifacts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(key,board,post,title,format,source,str(file),mime,hashlib.sha256(data).hexdigest(),width,height,seconds,origin,previous,time.time()))
        row=self.get(key);assets=current['assets'];asset={'type':'artifact','id':key,**{k:row[k] for k in ['title','format','mime','width','height','seconds']}}
        if previous:assets=[asset if a.get('id')==previous else a for a in assets]
        else:assets.append(asset)
        self.db.execute('UPDATE discussion_posts SET assets=?,revision=revision+1,updated=? WHERE id=?',(json.dumps(assets,ensure_ascii=False),time.time(),post));self.repo.versions.record(post,actor,reason);self.db.commit();return row
    async def publish(self,board,post,body,**extra):
        current=self.repo.post(post,board)
        if not current:raise ValueError('目标纸条不存在，尚未发布。')
        if len(current['assets'])>=8 and not extra.get('previous'):raise ValueError('每张纸条最多 8 个附件，请另建纸条或修改已有作品。源码已保留。')
        if extra.get('expected_revision') is not None and current['revision']!=extra['expected_revision']:raise ValueError('纸条版本已变化，请重新读取后再修改。')
        result=await self.renderer.request('/render',{'html':compile_html(body.source,strict=True),'format':body.format,'width':body.width,'height':body.height,'seconds':body.seconds,'require_ready':True})
        if not validation_ok(result.get('validation')):raise ValueError('渲染器未提供匹配的隔离环境／就绪校验报告；尚未发布，请更新本机渲染服务。')
        data=base64.b64decode(result['data'],validate=True)
        if len(data)>32*1024*1024:raise ValueError('渲染输出过大。')
        if result['mime']=='image/png':
            with Image.open(io.BytesIO(data)) as image:
                if all(lo==hi for lo,hi in image.convert('RGB').getextrema()):raise ValueError('预览只有单一颜色，未确认生成可见内容。请检查画布尺寸、绘制时机和坐标；源码已保留，尚未发布。')
        row=self.save(board,post,body.title,body.format,data,result['mime'],source=body.source,width=body.width,height=body.height,seconds=body.seconds if body.format=='video' else None,**extra)
        self.delivery.validated('artifact',row['id'],body.source,result['validation'])
        return row
    async def upload(self,board,post,title,data,mime,origin='',actor='assistant'):
        if mime in ['image/png','image/jpeg','image/webp']:
            data=normalize_image('data:'+mime+';base64,'+base64.b64encode(data).decode());image=Image.open(io.BytesIO(data))
            return self.save(board,post,title,'image',data,'image/png',width=image.width,height=image.height,origin=origin,actor=actor)
        if mime not in ['video/mp4','video/webm'] or len(data)>32*1024*1024:raise ValueError('请使用 8 MB 内的图片或 32 MB 内的 MP4／WebM 视频。')
        result=await self.renderer.request('/render',{'format':'import-video','data':base64.b64encode(data).decode()})
        return self.save(board,post,title,'video',base64.b64decode(result['data'],validate=True),'video/mp4',seconds=result.get('duration'),origin=origin,actor=actor)
    async def import_url(self,board,post,body):
        url=body.url
        # Pin the validated address by overriding the request Host + TLS SNI for every hop.
        async with httpx.AsyncClient(trust_env=False,timeout=30,follow_redirects=False) as client:
            for _ in range(4):
                u=urlsplit(url)
                if u.scheme not in ['http','https'] or not u.hostname or u.username or u.password or u.port not in [None,80,443]:raise ValueError('仅支持公开 HTTP(S) 文件直链。')
                resolved=await asyncio.get_running_loop().getaddrinfo(u.hostname,u.port or (443 if u.scheme=='https' else 80),type=socket.SOCK_STREAM)
                addresses={r[4][0] for r in resolved}
                if not addresses or any(not ipaddress.ip_address(ip).is_global for ip in addresses):raise ValueError('不允许访问本机、局域网或保留地址。')
                ip=sorted(addresses)[0];host=('['+ip+']') if ':' in ip else ip;endpoint=u._replace(netloc=host+(':'+str(u.port) if u.port else '')).geturl()
                async with client.stream('GET',endpoint,headers={'Host':u.netloc,'Accept-Encoding':'identity'},extensions={'sni_hostname':u.hostname}) as r:
                    if r.is_redirect:url=urljoin(url,r.headers.get('location',''));continue
                    if r.status_code!=200:raise ValueError('媒体链接返回 '+str(r.status_code)+'，请提供可直接下载的文件。')
                    mime=r.headers.get('content-type','').split(';')[0]
                    if mime not in ['image/png','image/jpeg','image/webp','video/mp4','video/webm']:raise ValueError('该链接不是支持的图片或视频文件。')
                    data=bytearray();maximum=8*1024*1024 if mime.startswith('image/') else 32*1024*1024
                    async for part in r.aiter_bytes():
                        data.extend(part)
                        if len(data)>maximum:raise ValueError('媒体文件超过大小限制。')
                    return await self.upload(board,post,body.title,bytes(data),mime,origin=body.url)
        raise ValueError('媒体链接跳转次数过多。')
    async def tool(self,board,post,name,args):
        if name=='read_visual':
            row=self.get(ReadArtifact.model_validate(args).artifact_id,board)
            return {'success':True,'contentItems':[{'type':'inputText','text':json.dumps({**self.info(row),'source':row['source']},ensure_ascii=False)}]}
        if self.lock.locked():raise ValueError('另一项媒体任务正在执行，请稍后再试。')
        async with self.lock:
            row=await self.publish(board,post,Visual.model_validate(args)) if name=='publish_visual' else await self.import_url(board,post,ImportMedia.model_validate(args)) if name=='import_media' else None
            if not row:raise ValueError('未知讨论工具。')
        items=[{'type':'inputText','text':json.dumps({'saved':True,'published':True,'artifact':self.info(row),'message':'已附在当前 AI 纸条上，文件和源码保存在 NAS。静态预览通过不代表所有交互均已测试。'},ensure_ascii=False)}]
        if row['mime']=='image/png':
            im=Image.open(row['path']);im.thumbnail((800,600));out=io.BytesIO();im.save(out,'PNG');items.append({'type':'inputImage','imageUrl':'data:image/png;base64,'+base64.b64encode(out.getvalue()).decode()})
        return {'success':True,'contentItems':items}

def install_artifacts(app,repo,store,data,owner,protect):
    service=Artifacts(repo,data)
    from .visual_routes import install_visual_routes
    install_visual_routes(app,service,repo,owner,protect)
    def readable(key):
        try:row=service.get(key)
        except ValueError as e:raise HTTPException(404,str(e))
        if not repo.board(row['board'],owner):raise HTTPException(404,'作品不存在。')
        return row
    def editable(key):
        row=readable(key);board=repo.board(row['board'],owner)
        if board['deleted']:raise HTTPException(409,'请先恢复讨论板。')
        return row
    @app.get('/_assist/artifacts/status')
    async def status():
        try:return await service.renderer.request('/healthz')
        except ValueError:return {'ready':False}
    @app.post('/_assist/artifact-preview')
    async def draft_preview(body:Visual,request:Request,token:str=Query(default='',pattern='^(?:[0-9a-f]{32})?$')):
        protect(request)
        try:return {'html':compile_html(body.source,str(request.base_url).rstrip('/'),strict=True,token=token)}
        except ValueError as error:raise HTTPException(422,str(error))
    @app.get('/_assist/artifacts/{key}')
    async def details(key:str):
        row=readable(key);return {**service.info(row),'source':row['source']}
    @app.get('/_assist/artifacts/{key}/file')
    async def file(key:str):
        row=readable(key);return FileResponse(row['path'],media_type=row['mime'],headers={'Cache-Control':'private, max-age=31536000, immutable'})
    @app.get('/_assist/artifacts/{key}/source')
    async def source(key:str):
        row=readable(key);return Response(row['source'],media_type='text/plain',headers={'Content-Disposition':'attachment; filename="visual-'+row['id']+'.html"'})
    @app.get('/_assist/artifacts/{key}/preview')
    async def preview(key:str,request:Request,token:str=Query(default='',pattern='^(?:[0-9a-f]{32})?$')):
        row=readable(key);origin=str(request.base_url).rstrip('/')
        return HTMLResponse(compile_html(row['source'],origin,token=token),headers={'Content-Security-Policy':policy(origin)+'; sandbox allow-scripts','Referrer-Policy':'no-referrer'})
    @app.post('/_assist/artifacts/{key}/revise')
    async def revise(key:str,body:dict,request:Request):
        protect(request);row=editable(key)
        attempt=service.delivery.start(row['board'],row['post'],'update_visual',{**body,'artifact_id':key})
        try:
            body=Revise.model_validate(body);service.delivery.verify_retry(body.retry_of,row['board'])
            _,post=service.attached(row['board'],key)
            if post['status']=='running':raise ValueError('AI 正在写入这张纸条，请结束后再编辑作品。')
            if post['revision']!=body.post_revision:raise ValueError('纸条版本已变化，请刷新后再保存，源码草稿仍保留。')
            if service.lock.locked():raise ValueError('正在处理另一项媒体任务，请稍后再试。')
            async with service.lock:new=await service.publish(row['board'],row['post'],body,previous=key,expected_revision=body.post_revision,actor='user')
            info=service.info(new)
            service.delivery.finish(attempt,{'success':True,'contentItems':[{'type':'inputText','text':json.dumps({'saved':True,'artifact':info})}]})
            return info
        except asyncio.CancelledError:
            service.delivery.failed(attempt,'保存已取消；源码仍保留。');raise
        except Exception as e:
            service.delivery.failed(attempt,e)
            raise HTTPException(409,'新版本未发布，源码已保留（提交 '+attempt+'）：'+str(e)[:1000])
    @app.post('/_assist/discussions/{board}/posts/{post}/media')
    async def upload(board:str,post:str,request:Request):
        protect(request);b=repo.board(board,owner);p=repo.post(post,board)
        if not b or not p:raise HTTPException(404,'纸条不存在，请先保存。')
        if b['deleted'] or p['status']=='running':raise HTTPException(409,'请先恢复讨论板或等待 AI 回复结束。')
        mime=request.headers.get('content-type','').split(';')[0];title=request.query_params.get('title','附件')[:160]
        try:
            if service.lock.locked():raise ValueError('正在处理另一项媒体任务，请稍后再试。')
            async with service.lock:row=await service.upload(board,post,title,await request.body(),mime,actor='user')
            return service.info(row)
        except ValueError as e:raise HTTPException(400,str(e))
    @app.get('/_assist/visual-libs/{name:path}')
    async def library(name:str):
        root=Path(__file__).parent/'vendor/visual';target=(root/name).resolve()
        if not target.is_relative_to(root.resolve()) or not target.is_file() or target.suffix!='.js':raise HTTPException(404)
        return FileResponse(target,media_type='text/javascript',headers={'Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=86400'})
    return service
