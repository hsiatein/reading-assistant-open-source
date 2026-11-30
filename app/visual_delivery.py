"""Durable submissions and explicit verification states; never execute code here."""
import hashlib,json,time,uuid
from pathlib import Path
from .visual_contract import LIMITS,validation_ok

def encoded(value):return json.dumps(value,ensure_ascii=False,default=str)
def digest(text):return hashlib.sha256(text.encode()).hexdigest()

class DeliveryError(ValueError):
    def __init__(self,data):
        self.data=data
        super().__init__(encoded(data))

class VisualDelivery:
    def __init__(self,db):
        self.db=db
        db.executescript('''
        CREATE TABLE IF NOT EXISTS visual_attempts(
          id TEXT PRIMARY KEY,board TEXT,post TEXT,tool TEXT,args TEXT,status TEXT,
          error TEXT,outcome TEXT,resolved_by TEXT,created REAL,updated REAL);
        CREATE INDEX IF NOT EXISTS visual_attempts_post ON visual_attempts(post,created);
        CREATE TABLE IF NOT EXISTS visual_validations(
          kind TEXT,target TEXT,source_sha256 TEXT,report TEXT,created REAL,
          PRIMARY KEY(kind,target));
        CREATE TABLE IF NOT EXISTS visual_runtime_reports(
          kind TEXT,target TEXT,session TEXT,source_sha256 TEXT,state TEXT,detail TEXT,updated REAL,
          PRIMARY KEY(kind,target,session));
        ''')
        # Interrupted submissions remain recoverable after a service restart.
        db.execute("UPDATE visual_attempts SET status='interrupted',error='服务重启，提交未完成；源码已保留。',updated=? WHERE status='pending'",(time.time(),));db.commit()

    def start(self,board,post,tool,args):
        if isinstance(args,str):
            try:args=json.loads(args)
            except ValueError:pass
        key=uuid.uuid4().hex;now=time.time()
        self.db.execute('INSERT INTO visual_attempts VALUES(?,?,?,?,?,?,?,?,?,?,?)',(key,board,post,tool,encoded(args),'pending','','{}',None,now,now));self.db.commit()
        return key

    def read(self,key,board):
        row=self.db.execute('SELECT * FROM visual_attempts WHERE id=? AND board=?',(key,board)).fetchone()
        if not row:raise ValueError('提交记录不存在或不属于当前讨论板。')
        value=dict(row);value['args']=json.loads(value['args']);value['outcome']=json.loads(value['outcome']);return value

    def summaries(self,post):
        rows=[]
        for record in self.db.execute('SELECT * FROM visual_attempts WHERE post=? ORDER BY created',(post,)):
            row=dict(record);args=json.loads(row.pop('args'));outcome=json.loads(row.pop('outcome'))
            row['title']=str(args.get('title') or args.get('reason') or row['tool'])[:160] if isinstance(args,dict) else row['tool']
            row['artifact_id']=(outcome.get('artifact') or {}).get('id');row['result_post_id']=(outcome.get('post') or {}).get('id')
            row['validation']=outcome.get('validation') or outcome.get('artifact',{}).get('validation')
            row['error']=row['error'][:2000];rows.append(row)
        return rows

    def failed(self,key,error):
        self.db.execute("UPDATE visual_attempts SET status='failed',error=?,updated=? WHERE id=?",(str(error),time.time(),key));self.db.commit()

    def finish(self,key,result):
        data={}
        for part in result.get('contentItems',[]):
            if part.get('type')=='inputText':
                try:data=json.loads(part['text'])
                except (ValueError,TypeError):continue
                if isinstance(data,dict):break
                data={}
        state='succeeded' if result.get('success') else 'failed'
        self.db.execute('UPDATE visual_attempts SET status=?,outcome=?,error=?,updated=? WHERE id=?',(state,encoded(data),str(data.get('error','')),time.time(),key))
        if state=='succeeded':
            current=self.db.execute('SELECT * FROM visual_attempts WHERE id=?',(key,)).fetchone();args=json.loads(current['args'])
            retry=args.get('retry_of') if isinstance(args,dict) else None
            if retry:self.db.execute("UPDATE visual_attempts SET resolved_by=? WHERE id=? AND board=? AND status IN ('failed','interrupted')",(key,retry,current['board']))
            # Same-title retries in one AI reply are also linked, without resolving unrelated failures.
            for old in self.db.execute("SELECT id,args FROM visual_attempts WHERE post=? AND tool=? AND status IN ('failed','interrupted') AND resolved_by IS NULL",(current['post'],current['tool'])).fetchall():
                previous=json.loads(old['args'])
                if isinstance(args,dict) and isinstance(previous,dict) and (args.get('artifact_id') and args.get('artifact_id')==previous.get('artifact_id') or args.get('title') and args.get('title')==previous.get('title')):
                    self.db.execute('UPDATE visual_attempts SET resolved_by=? WHERE id=?',(key,old['id']))
        self.db.commit()
        return data

    def verify_retry(self,key,board):
        if key:self.read(key,board)

    def validation(self,kind,target,source=None):
        row=self.db.execute('SELECT * FROM visual_validations WHERE kind=? AND target=?',(kind,target)).fetchone()
        value=json.loads(row['report']) if row and (source is None or row['source_sha256']==digest(source)) else {'static_preview':'not_checked','interaction':'not_tested'}
        value={**value,'browser_runs':self.runtime(kind,target,source)}
        return value

    def validated(self,kind,target,source,report):
        self.db.execute('INSERT OR REPLACE INTO visual_validations VALUES(?,?,?,?,?)',(kind,target,digest(source),encoded(report),time.time()));self.db.commit()

    def runtime(self,kind,target,source=None):
        return [dict(row) for row in self.db.execute('SELECT session,state,detail,source_sha256,updated FROM visual_runtime_reports WHERE kind=? AND target=? AND (? IS NULL OR source_sha256=?) ORDER BY updated DESC LIMIT 5',(kind,target,source,digest(source) if source is not None else None))]

    def report(self,kind,target,session,source,state,detail):
        self.db.execute('INSERT OR REPLACE INTO visual_runtime_reports VALUES(?,?,?,?,?,?,?)',(kind,target,session,digest(source),state,detail[:2000],time.time()))
        self.db.execute('DELETE FROM visual_runtime_reports WHERE kind=? AND target=? AND session NOT IN (SELECT session FROM visual_runtime_reports WHERE kind=? AND target=? ORDER BY updated DESC LIMIT 10)',(kind,target,kind,target));self.db.commit()

    def audit(self,post,expected=False):
        rows=self.summaries(post);visual=[];failures=[]
        for row in rows:
            if row['status'] in ('failed','interrupted','pending') and not row['resolved_by']:failures.append(row['id'])
            if row['status']!='succeeded':continue
            if row['artifact_id']:
                a=self.db.execute('SELECT * FROM discussion_artifacts WHERE id=?',(row['artifact_id'],)).fetchone()
                p=self.db.execute('SELECT assets FROM discussion_posts WHERE id=?',(a['post'],)).fetchone() if a else None
                deleted=self.db.execute('SELECT deleted FROM discussion_post_deletions WHERE post=?',(a['post'],)).fetchone() if a else None
                if a and p and Path(a['path']).is_file() and not (deleted and deleted['deleted']) and any(x.get('id')==a['id'] for x in json.loads(p['assets'])) and (not a['source'] or validation_ok(self.validation('artifact',a['id'],a['source']))):visual.append(a['id'])
            elif row['result_post_id']:
                p=self.db.execute('SELECT kind,text FROM discussion_posts WHERE id=?',(row['result_post_id'],)).fetchone()
                deleted=self.db.execute('SELECT deleted FROM discussion_post_deletions WHERE post=?',(row['result_post_id'],)).fetchone()
                if p and not (deleted and deleted['deleted']) and p['kind']=='jsxgraph' and validation_ok(self.validation('post',row['result_post_id'],p['text'])):visual.append(row['result_post_id'])
        required=expected or any(r['tool'] in ('publish_visual','update_visual','import_media','validate_visual') or r['validation'] for r in rows)
        complete=not failures and (bool(visual) or not required)
        return {'required':required,'complete':complete,'verified_ids':visual,'unresolved_attempts':failures,'interaction':'not_tested'}

    def error_result(self,key,board,error):
        entry=self.read(key,board)
        return {'success':False,'contentItems':[{'type':'inputText','text':encoded({'saved':False,'published':False,'attempt_id':key,'source_preserved':True,'error':str(error)[:2000],'limits':LIMITS,'recovery':'用 read_visual_attempt 读取完整参数及源码。修复后重新调用原工具，并填写 retry_of；不能声称已经发布。','tool':entry['tool']})}]}
