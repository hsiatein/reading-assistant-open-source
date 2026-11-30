"""Reader diagnostics are evidence, not permission to run or modify a work."""
import json
from fastapi import HTTPException,Request
from fastapi.responses import Response
from pydantic import BaseModel,ConfigDict,Field
from typing import Literal

class RuntimeReport(BaseModel):
    model_config=ConfigDict(extra='forbid')
    kind:Literal['artifact','post']
    target:str=Field(pattern='^[0-9a-f]{32}$')
    session:str=Field(pattern='^[0-9a-f]{32}$')
    revision:int|None=Field(default=None,ge=1)
    state:Literal['ready','error','timeout','load_error']
    detail:str=Field(default='',max_length=2000)

def install_visual_routes(app,service,repo,owner,protect):
    def board(key):
        value=repo.board(key,owner)
        if not value:raise HTTPException(404,'讨论板不存在。')
        return value

    @app.get('/_assist/discussions/{key}/visual-attempts/{attempt}')
    async def attempt_detail(key:str,attempt:str,download:bool=False):
        board(key)
        try:value=service.delivery.read(attempt,key)
        except ValueError as error:raise HTTPException(404,str(error))
        if download:return Response(json.dumps(value,ensure_ascii=False,indent=2),media_type='application/json',headers={'Content-Disposition':'attachment; filename="visual-attempt-'+value['id']+'.json"'})
        return value

    @app.post('/_assist/visual-runtime')
    async def runtime(body:RuntimeReport,request:Request):
        protect(request)
        if body.kind=='artifact':
            try:row=service.get(body.target)
            except ValueError as error:raise HTTPException(404,str(error))
            board(row['board']);source=row['source']
        else:
            row=repo.db.execute('SELECT board FROM discussion_posts WHERE id=?',(body.target,)).fetchone()
            if not row:raise HTTPException(404,'画板不存在。')
            board(row['board']);post=repo.post(body.target,row['board'])
            if not post or post['kind']!='jsxgraph':raise HTTPException(404,'画板不存在。')
            if body.revision!=post['revision']:raise HTTPException(409,'画板已经更新，这次旧版运行记录未覆盖新版。')
            source=post['text']
        # A later ready message must not erase a failure from the same session.
        previous=service.delivery.db.execute('SELECT state FROM visual_runtime_reports WHERE kind=? AND target=? AND session=?',(body.kind,body.target,body.session)).fetchone()
        if body.state=='ready' and previous and previous['state']!='ready':return {'saved':True,'state':previous['state']}
        service.delivery.report(body.kind,body.target,body.session,source,body.state,body.detail)
        return {'saved':True,'state':body.state}
