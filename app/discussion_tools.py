"""Explicit context reads and versioned writes for a server-bound discussion job."""
import asyncio,base64,hashlib,io,json,uuid
from pathlib import Path
from PIL import Image
from pydantic import BaseModel,ConfigDict,Field
from .artifacts import TOOLS as MEDIA_TOOLS,Revise,compile_html
from .discussion_formats import PostKind
from .math_board import INSTRUCTIONS as GRAPH_INSTRUCTIONS
from .math_board import graph_html
from .visual_contract import validation_ok

class Strict(BaseModel):model_config=ConfigDict(extra='forbid')
class Outline(Strict):
    cursor:int=Field(default=0,ge=0,le=100000)
    limit:int=Field(default=60,ge=1,le=100)
class Section(Strict):
    chapter:str=Field(default='',max_length=1200)
    section:str=Field(default='',max_length=600)
    cursor:int=Field(default=0,ge=0,le=100000)
    limit:int=Field(default=6,ge=1,le=20)
    source_sha256:str|None=Field(default=None,pattern='^[0-9a-f]{64}$')
class Search(Strict):
    query:str=Field(min_length=1,max_length=200)
    chapter:str=Field(default='',max_length=1200)
    cursor:int=Field(default=0,ge=0,le=100000)
    pages:int=Field(default=20,ge=1,le=40)
class BoardList(Outline):chapter:str=Field(default='',max_length=1200)
class BoardRead(Strict):
    board_id:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')
    cursor:int=Field(default=0,ge=0,le=100000)
    limit:int=Field(default=6,ge=1,le=20)
class PostRead(Strict):
    post_id:str=Field(pattern='^[0-9a-f]{32}$')
    offset:int=Field(default=0,ge=0,le=120000)
    limit:int=Field(default=12000,ge=1,le=24000)
class Attachment(Strict):
    attachment_id:str=Field(min_length=1,max_length=100)
    chapter:str=Field(default='',max_length=1200)
    source_sha256:str|None=Field(default=None,pattern='^[0-9a-f]{64}$')
class Append(Strict):
    text:str=Field(min_length=1,max_length=120000)
    kind:PostKind=Field(default='markdown',description='纸条格式。Typst 使用原生语法，不能用 Markdown 或 LaTeX 代替。')
    reply_to:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')
    retry_of:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')
class Update(Strict):
    post_id:str=Field(pattern='^[0-9a-f]{32}$')
    revision:int=Field(ge=1)
    text:str=Field(min_length=1,max_length=120000)
    kind:PostKind|None=Field(default=None,description='不填写则保留原格式。kind=typst 必须提供 Typst 源码；仅在明确转换格式时改变 kind。')
    reason:str=Field(min_length=1,max_length=400)
    retry_of:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')
class UpdateVisual(Revise):
    artifact_id:str=Field(pattern='^[0-9a-f]{32}$')
    reason:str=Field(min_length=1,max_length=400)
class AttemptRead(Strict):
    attempt_id:str=Field(pattern='^[0-9a-f]{32}$')
    offset:int=Field(default=0,ge=0)
    limit:int=Field(default=12000,ge=1,le=24000)
class ValidatePost(Strict):
    post_id:str=Field(pattern='^[0-9a-f]{32}$')
    revision:int=Field(ge=1)
    retry_of:str|None=Field(default=None,pattern='^[0-9a-f]{32}$')

DEFINITIONS=[
 ('read_visual_attempt','读取当前讨论板中失败或成功的作品提交：原始参数、完整源码分页、错误和验证结果。源码没有被截断丢弃；有 next_offset 时继续读取。',AttemptRead),
 ('validate_visual','在本机隔离渲染器中验证已有 JSXGraph 纸条。先 read_post 获取 revision；返回静态预览状态和真实截图，不代表所有交互已测试。本机离线时明确失败，纸条源码仍保留。',ValidatePost),
 ('get_book_outline','分页读取当前书籍的章节目录，返回可用于 read_section 的章节路径。不要猜测路径。',Outline),
 ('read_section','按需读取本书指定章节、小节或段落，保留公式和代码，返回小节目录、正文块、图片 ID 和原文哈希。chapter 为空表示当前章；section 可用返回的小节或 block ID。cursor 是选定范围的分页位置，配合 source_sha256 继续读。',Section),
 ('search_book','按原文词或短语搜索本书，跨章每次最多 40 章；有 next_cursor 时可以继续。返回匹配片段、章节和段落编号。chapter 可限定章节。没有匹配不代表未扫描的章节也没有。',Search),
 ('list_discussions','列出同一本书的讨论板及所在章节、引用位置和内容摘要；chapter 为空查全书，分页读取。',BoardList),
 ('read_discussion','读取指定讨论板的一页纸条，返回作者、版本、附件和完整内容的读取入口；默认当前板。同书其他讨论板只读。',BoardRead),
 ('read_post','分段读取完整纸条文本及最新版本号、附件和修改信息。目标预览被截断时主动调用；修改前务必读取最新版本。',PostRead),
 ('read_attachment','查看同书讨论附件图片、视频元信息或交互作品预览。若查看正文图片，传入 read_section 返回的 image ID、chapter 和 source_sha256。不会播放或理解完整视频，不要声称已看过视频。完整生成源码用 read_visual。',Attachment),
 ('append_post','在当前讨论板新增独立 AI 纸条，可引用当前板中的已有纸条。用于读者要求单独整理的总结、练习等；普通回答会自动保存，无需重复调用。',Append),
 ('update_post','修改当前讨论板中指定纸条的全文，保留附件和引用关系，原作者不变并标注 AI 修改。必须先 read_post 获得最新 revision，保留旧版和修改原因；冲突时重新读取，不得盲目覆盖。不要改写无关纸条。',Update),
 ('update_visual','修改当前讨论板已有作品并替换原附件，保留旧源码、文件和纸条版本。先 read_visual 获取源码和 post_revision；提供完整新源码及修改原因。不得修改正在生成的回复。',UpdateVisual),
]
TOOLS=[{**tool,'description':'读取同一本书可访问讨论中的作品元数据和完整源码，返回当前纸条 post_revision；修改时用 update_visual，其他讨论板只读。' if tool['name']=='read_visual' else tool['description']} for tool in MEDIA_TOOLS]+[{'type':'function','name':name,'description':description,'inputSchema':model.model_json_schema()} for name,description,model in DEFINITIONS]
for tool in TOOLS:
    if tool['name'] in ('append_post','update_post'):tool['description']+='\n'+GRAPH_INSTRUCTIONS
    if tool['name']=='publish_visual':tool['description']+='\n数学交互可用 JSXGraph 1.13.3，出现 JXG 时自动加载本地库。自建容器并 JXG.JSXGraph.initBoard，使用 JS 函数不使用字符串表达式；要让读者保存点/滑块状态，优先 append_post(kind="jsxgraph")。'
TOOLS_VERSION=hashlib.sha256(json.dumps(TOOLS,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
MODELS={name:model for name,_,model in DEFINITIONS}
WRITE_TOOLS={'publish_visual','import_media','append_post','update_post','update_visual','validate_visual'}
LABELS={'read_visual_attempt':'读取失败源码','validate_visual':'验证数学画板','get_book_outline':'查看书籍目录','read_section':'读取正文','search_book':'搜索书籍','list_discussions':'查找讨论板','read_discussion':'读取讨论','read_post':'读取纸条','read_attachment':'查看附件','read_visual':'读取作品源码','append_post':'新增纸条','update_post':'更新纸条','update_visual':'更新作品','publish_visual':'创建可视化','import_media':'保存媒体'}

def result(data,image=None):
    items=[{'type':'inputText','text':json.dumps(data,ensure_ascii=False)}]
    if image:
        im=Image.open(io.BytesIO(image))
        if im.width*im.height>24_000_000:raise ValueError('图片尺寸过大。')
        im.thumbnail((1600,1600));out=io.BytesIO();im.convert('RGB').save(out,'PNG')
        items.append({'type':'inputImage','imageUrl':'data:image/png;base64,'+base64.b64encode(out.getvalue()).decode()})
    return {'success':True,'contentItems':items}

class DiscussionTools:
    def __init__(self,repo,media,library,owner):self.repo=repo;self.media=media;self.library=library;self.owner=owner

    async def execute(self,board,reply,name,args):
        if name not in WRITE_TOOLS:return await self.call(board,reply,name,args)
        self.board(board);self.post(reply,self.board(board)['book'],board)
        attempt=self.media.delivery.start(board,reply,name,args)
        try:
            if isinstance(args,str):args=json.loads(args)
            if isinstance(args,dict):self.media.delivery.verify_retry(args.get('retry_of'),board)
            outcome=await self.call(board,reply,name,args)
            self.media.delivery.finish(attempt,outcome)
            for part in outcome.get('contentItems',[]):
                if part.get('type')=='inputText':
                    data=json.loads(part['text']);data['attempt_id']=attempt;data['source_preserved']=True;part['text']=json.dumps(data,ensure_ascii=False);break
            return outcome
        except asyncio.CancelledError:
            self.media.delivery.failed(attempt,'提交已取消或超时；参数和源码仍保留。');raise
        except Exception as error:
            self.media.delivery.failed(attempt,error)
            return self.media.delivery.error_result(attempt,board,error)

    async def validate_graph(self,post):
        try:
            rendered=await self.media.renderer.request('/render',{'html':graph_html(post['text'],'http://visual.local','0'*32),'format':'interactive','width':960,'height':540,'require_ready':True})
            if not validation_ok(rendered.get('validation')):raise ValueError('本机渲染器版本不支持当前验证协议。')
            report=rendered['validation'];image=base64.b64decode(rendered['data'],validate=True)
            self.media.delivery.validated('post',post['id'],post['text'],report)
            return result({'saved':True,'post':self.post_view(post),'validation':report,'message':'画板源码已保存，静态预览通过；所有交互尚未测试。'},image)
        except Exception as error:
            report={'static_preview':'failed','interaction':'not_tested','error':str(error)}
            self.media.delivery.validated('post',post['id'],post['text'],report)
            response=result({'saved':True,'post':self.post_view(post),'validation':report,'error':str(error),'recovery':'源码已保存但尚未验证通过。用 read_post 获取最新版本，修复后 update_post；仅需重试验证时用 validate_visual。'});response['success']=False;return response

    def board(self,key,book=None):
        row=self.repo.board(key,self.owner)
        if not row or row['deleted'] or (book and row['book']!=book):raise ValueError('讨论板不存在、已删除或不属于本书。')
        return row

    def post(self,key,book,board=None):
        row=self.repo.db.execute('SELECT board FROM discussion_posts WHERE id=?',(key,)).fetchone()
        if not row or (board and row['board']!=board):raise ValueError('目标纸条不属于当前讨论板。')
        self.board(row['board'],book)
        post=self.repo.post(key,row['board'])
        if not post:raise ValueError('目标条目已删除，请选择仍保留的内容。')
        return post

    def post_view(self,post,offset=0,limit=12000):
        return {**{k:v for k,v in post.items() if k!='html'},'text':post['text'][offset:offset+limit],'text_length':len(post['text']),'text_offset':offset,'next_offset':offset+limit if offset+limit<len(post['text']) else None}

    async def call(self,board_id,reply_id,name,args):
        board=self.board(board_id);book=board['book'];chapter=board['chapter']
        if name in ['publish_visual','import_media']:return await self.media.tool(board_id,reply_id,name,args)
        if name=='read_visual':
            from .artifacts import ReadArtifact
            row=self.media.get(ReadArtifact.model_validate(args).artifact_id);post=self.post(row['post'],book)
            return result({**self.media.info(row),'source':row['source'],'post_revision':post['revision'],'currently_attached':any(a.get('id')==row['id'] for a in post['assets'])})
        if name not in MODELS:raise ValueError('未知讨论工具。')
        body=MODELS[name].model_validate(args)
        if name=='read_visual_attempt':
            attempt=self.media.delivery.read(body.attempt_id,board_id);arguments=attempt.pop('args')
            field='source' if isinstance(arguments,dict) and 'source' in arguments else 'text'
            source=arguments.get(field,'') if isinstance(arguments,dict) else str(arguments)
            if not isinstance(source,str):source=json.dumps(source,ensure_ascii=False)
            metadata={k:v for k,v in arguments.items() if k!=field} if isinstance(arguments,dict) else {}
            return result({**attempt,'arguments':metadata,'source_field':field,'source':source[body.offset:body.offset+body.limit],'source_length':len(source),'next_offset':body.offset+body.limit if body.offset+body.limit<len(source) else None})
        if name=='validate_visual':
            post=self.post(body.post_id,book,board_id)
            if post['revision']!=body.revision or post['kind']!='jsxgraph':raise ValueError('请先读取当前 JSXGraph 纸条及最新版本。')
            return await self.validate_graph(post)
        if name=='get_book_outline':return result(await self.library.outline(book,chapter,body.cursor,body.limit))
        if name=='read_section':return result(await self.library.section(book,body.chapter or chapter,body.section,body.cursor,body.limit,body.source_sha256))
        if name=='search_book':return result(await self.library.search(book,chapter,body.query,body.chapter,body.cursor,body.pages))
        if name=='list_discussions':
            keys=[r['id'] for r in self.repo.db.execute('SELECT id FROM discussions WHERE owner=? AND book=? AND deleted=0 AND (?="" OR chapter=?) ORDER BY created,id',(self.owner,book,body.chapter,body.chapter))]
            rows=[]
            for key in keys[body.cursor:body.cursor+body.limit]:
                row=self.board(key);posts=self.repo.posts(key)
                rows.append({'id':key,'chapter':row['chapter'],'anchor':row['anchor']['quote'],'post_count':len(posts),'preview':posts[0]['text'][:180] if posts else ''})
            return result({'discussions':rows,'total':len(keys),'next_cursor':body.cursor+body.limit if body.cursor+body.limit<len(keys) else None})
        if name=='read_discussion':
            target=self.board(body.board_id or board_id,book);posts=self.repo.posts(target['id']);selected=posts[body.cursor:body.cursor+body.limit]
            return result({'id':target['id'],'chapter':target['chapter'],'anchor':target['anchor'],'posts':[self.post_view(p,0,1200) for p in selected],'total_posts':len(posts),'next_cursor':body.cursor+len(selected) if body.cursor+len(selected)<len(posts) else None,'writable':target['id']==board_id})
        if name=='read_post':return result(self.post_view(self.post(body.post_id,book),body.offset,body.limit))
        if name=='read_attachment':
            if body.chapter:
                page=await self.library.page(book,body.chapter)
                if body.source_sha256 and body.source_sha256!=page['sha256']:raise ValueError('原文已变化，请重新读取章节图片列表。')
                image=next((i for i in page['images'] if i['id']==body.attachment_id),None)
                if not image:raise ValueError('正文图片不存在。')
                r=await self.library.response(book,image['path']);mime=r.headers.get('content-type','').split(';')[0]
                if mime not in ['image/png','image/jpeg','image/webp','image/gif']:raise ValueError('正文图片目前只支持 PNG、JPEG、WebP 和 GIF 首帧。')
                return result({'chapter':body.chapter,'id':image['id'],'alt':image['alt'],'source_sha256':page['sha256'],'first_frame_only':mime=='image/gif'},r.content)
            try:
                media=self.media.get(body.attachment_id);self.post(media['post'],book)
                return result({**self.media.info(media),'video_content_read':False} if media['mime'].startswith('video/') else self.media.info(media),Path(media['path']).read_bytes() if media['mime']=='image/png' else None)
            except ValueError:
                for row in self.repo.db.execute('SELECT p.id,p.board,p.assets FROM discussion_posts p JOIN discussions d ON d.id=p.board WHERE d.book=? AND d.owner=? AND d.deleted=0',(book,self.owner)):
                    if any(a.get('id')==body.attachment_id and a.get('type')=='image' for a in json.loads(row['assets'])):
                        path=self.repo.store.image(body.attachment_id,self.owner)
                        if path:return result({'id':body.attachment_id,'post':row['id'],'mime':'image/png'},Path(path).read_bytes())
                raise ValueError('附件不属于本书可读取的讨论内容。')
        if name=='append_post':
            if len(self.repo.posts(board_id))>=500:raise ValueError('本讨论板已达到 500 条内容上限。')
            if body.reply_to:self.post(body.reply_to,book,board_id)
            if not body.text.strip():raise ValueError('纸条内容不能为空。')
            post=self.repo.add_post(uuid.uuid4().hex,board_id,'assistant',body.text,[],body.reply_to,'completed',kind=body.kind)
            if post['kind']=='jsxgraph':return await self.validate_graph(post)
            return result({'saved':True,'post':self.post_view(post),'display':'text_only','message':'文字纸条已保存；Markdown 代码块和 HTML 不会执行，不算交互作品。'})
        if name=='update_post':
            post=self.post(body.post_id,book,board_id)
            updated=self.repo.versions.change(post['id'],board_id,body.revision,text=body.text,kind=body.kind,reply_to=post['reply_to'],actor='assistant',reason=body.reason)
            if updated['kind']=='jsxgraph':return await self.validate_graph(updated)
            return result({'saved':True,'post':self.post_view(updated),'display':'text_only','message':'文字纸条已更新；代码仅作文字展示。'})
        if name=='update_visual':
            row,post=self.media.attached(board_id,body.artifact_id)
            if post['status']=='running' or post['revision']!=body.post_revision:raise ValueError('纸条正在生成或版本已变化，请重新读取。')
            if self.media.lock.locked():raise ValueError('另一项媒体任务正在执行，请稍后再试。')
            async with self.media.lock:
                new=await self.media.publish(board_id,row['post'],body,previous=row['id'],expected_revision=body.post_revision,reason=body.reason)
            return result({'saved':True,'artifact':self.media.info(new),'post_revision':self.repo.post(row['post'],board_id)['revision']},Path(new['path']).read_bytes() if new['mime']=='image/png' else None)
