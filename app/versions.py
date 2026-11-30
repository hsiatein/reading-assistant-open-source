"""Immutable discussion post snapshots shared by reader edits and AI tools."""
import difflib,json,time
from fastapi import HTTPException,Request
from pydantic import BaseModel,ConfigDict,Field
from .discussion_formats import validate_format

class Restore(BaseModel):
    model_config=ConfigDict(extra='forbid')
    revision:int=Field(ge=1)
    target_revision:int=Field(ge=1)

class Versions:
    def __init__(self,repo):
        self.repo=repo;self.db=repo.db
        self.db.execute('''CREATE TABLE IF NOT EXISTS discussion_post_versions(
            post TEXT,revision INTEGER,snapshot TEXT,actor TEXT,reason TEXT,created REAL,
            PRIMARY KEY(post,revision))''')
        for row in self.db.execute("SELECT id FROM discussion_posts WHERE status!='running'").fetchall():
            self.record(row['id'],'legacy','已有内容')
        self.db.commit()

    def record(self,key,actor,reason):
        row=self.db.execute('SELECT * FROM discussion_posts WHERE id=?',(key,)).fetchone()
        if not row or row['status']=='running':return
        snapshot={'text':row['text'],'kind':row['kind'] or 'markdown','assets':json.loads(row['assets']),'reply_to':row['reply_to']}
        self.db.execute('INSERT OR IGNORE INTO discussion_post_versions VALUES(?,?,?,?,?,?)',
            (key,row['revision'],json.dumps(snapshot,ensure_ascii=False),actor,reason[:400],row['updated']))
        achievements=getattr(self.repo.store,'achievements',None)
        if achievements and actor=='user':achievements.note(key)

    def meta(self,key):
        row=self.db.execute('SELECT actor,reason,created FROM discussion_post_versions WHERE post=? ORDER BY revision DESC LIMIT 1',(key,)).fetchone()
        count=self.db.execute('SELECT COUNT(*) FROM discussion_post_versions WHERE post=?',(key,)).fetchone()[0]
        return {'version_count':count,'last_edit':dict(row) if row else None}

    def get(self,key,revision):
        row=self.db.execute('SELECT * FROM discussion_post_versions WHERE post=? AND revision=?',(key,revision)).fetchone()
        if not row:raise ValueError('历史版本不存在。')
        result=dict(row);result['snapshot']=json.loads(result['snapshot']);result['snapshot'].setdefault('kind','markdown');return result

    def change(self,key,board,revision,*,text,kind=None,assets=None,reply_to=None,actor='user',reason='编辑纸条'):
        post=self.repo.post(key,board)
        if not post:raise ValueError('纸条不存在。')
        if post['status']=='running':raise ValueError('AI 正在回复这张纸条，请结束后再修改。')
        if post['revision']!=revision:raise ValueError('纸条已被修改，请重新读取最新版本后再保存。')
        kind=validate_format(text,kind or post['kind'])
        if not text.strip() and not (post['assets'] if assets is None else assets):raise ValueError('纸条内容不能为空。')
        with self.db:
            self.record(key,'legacy','修改前版本')
            changed=self.db.execute('UPDATE discussion_posts SET text=?,kind=?,assets=?,reply_to=?,revision=revision+1,updated=? WHERE id=? AND board=? AND revision=?',
                (text,kind,json.dumps(post['assets'] if assets is None else assets,ensure_ascii=False),reply_to,time.time(),key,board,revision)).rowcount
            if not changed:raise ValueError('纸条版本冲突，请重新读取。')
            self.db.execute('UPDATE discussions SET updated=? WHERE id=?',(time.time(),board))
            self.record(key,actor,reason)
        return self.repo.post(key,board)

def install_versions(app,repo,owner,protect):
    def post(board,key,live=False):
        row=repo.board(board,owner);p=repo.post(key,board)
        if not row or not p:raise HTTPException(404,'纸条不存在。')
        if live and row['deleted']:raise HTTPException(409,'请先恢复讨论板。')
        return p

    @app.get('/_assist/discussions/{board}/posts/{key}/versions')
    async def listing(board:str,key:str,before:int=2147483647):
        p=post(board,key)
        rows=[dict(r) for r in repo.db.execute('SELECT revision,actor,reason,created FROM discussion_post_versions WHERE post=? AND revision<? ORDER BY revision DESC LIMIT 100',(key,before))]
        return {'current_revision':p['revision'],'versions':rows,'next_before':rows[-1]['revision'] if len(rows)==100 else None}

    @app.get('/_assist/discussions/{board}/posts/{key}/versions/{revision}')
    async def detail(board:str,key:str,revision:int):
        p=post(board,key)
        try:old=repo.versions.get(key,revision)
        except ValueError as e:raise HTTPException(404,str(e))
        old['current_revision']=p['revision']
        old['diff']=''.join(difflib.unified_diff([line+'\n' for line in old['snapshot']['text'].splitlines()],[line+'\n' for line in p['text'].splitlines()],fromfile='所选历史版本',tofile='当前版本'))
        old['attachments_changed']=old['snapshot']['assets']!=p['assets']
        old['current_kind']=p['kind'];old['format_changed']=old['snapshot']['kind']!=p['kind']
        return old

    @app.post('/_assist/discussions/{board}/posts/{key}/restore')
    async def restore(board:str,key:str,body:Restore,request:Request):
        protect(request);post(board,key,True)
        try:
            old=repo.versions.get(key,body.target_revision)['snapshot']
            return repo.versions.change(key,board,body.revision,**old,reason='恢复版本 '+str(body.target_revision))
        except ValueError as e:raise HTTPException(409,str(e))
