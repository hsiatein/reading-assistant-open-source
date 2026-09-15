import json,sqlite3,time,uuid

class Store:
    def __init__(self,path):
        self.db=sqlite3.connect(path,check_same_thread=False);self.db.row_factory=sqlite3.Row
        self.db.executescript('''PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,owner TEXT,book TEXT,chapter TEXT,title TEXT,thread TEXT,updated REAL);
        CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,conversation TEXT,role TEXT,text TEXT,images TEXT,status TEXT,created REAL);
        CREATE TABLE IF NOT EXISTS images(id TEXT PRIMARY KEY,owner TEXT,conversation TEXT,path TEXT);
        CREATE TABLE IF NOT EXISTS comments(id TEXT PRIMARY KEY,owner TEXT,book TEXT,chapter TEXT,text TEXT,anchor TEXT,revision INTEGER,deleted INTEGER,created REAL,updated REAL);
        CREATE INDEX IF NOT EXISTS comments_chapter ON comments(owner,book,chapter,deleted);
        ''')
        self.db.execute("UPDATE messages SET status='interrupted' WHERE status='running'");self.db.commit()
    def create(self,owner,book,chapter,title):
        key=uuid.uuid4().hex
        self.db.execute('INSERT INTO conversations VALUES(?,?,?,?,?,?,?)',(key,owner,book,chapter,title[:100],None,time.time()));self.db.commit()
        return self.conversation(key,owner)
    def conversation(self,key,owner):
        row=self.db.execute('SELECT * FROM conversations WHERE id=? AND owner=?',(key,owner)).fetchone()
        return dict(row) if row else None
    def list(self,owner,book,chapter):
        return [dict(r) for r in self.db.execute('SELECT id,title,updated FROM conversations WHERE owner=? AND book=? AND chapter=? ORDER BY updated DESC LIMIT 60',(owner,book,chapter))]
    def set_thread(self,key,thread):
        self.db.execute('UPDATE conversations SET thread=? WHERE id=?',(thread,key));self.db.commit()
    def message(self,conversation,role,text,images=None,status='complete'):
        key=uuid.uuid4().hex
        self.db.execute('INSERT INTO messages VALUES(?,?,?,?,?,?,?)',(key,conversation,role,text,json.dumps(images or []),status,time.time()))
        self.db.execute('UPDATE conversations SET updated=? WHERE id=?',(time.time(),conversation));self.db.commit();return key
    def update_message(self,key,text,status):
        self.db.execute('UPDATE messages SET text=?,status=? WHERE id=?',(text,status,key));self.db.commit()
    def history(self,conversation):
        result=[dict(r) for r in self.db.execute('SELECT id,role,text,images,status,created FROM messages WHERE conversation=? ORDER BY created',(conversation,))]
        for r in result:r['images']=json.loads(r['images'])
        return result
    def image(self,key,owner):
        r=self.db.execute('SELECT path FROM images WHERE id=? AND owner=?',(key,owner)).fetchone();return r['path'] if r else None
    def add_image(self,key,owner,conversation,path):
        self.db.execute('INSERT INTO images VALUES(?,?,?,?)',(key,owner,conversation,str(path)));self.db.commit()

    def comment(self,key,owner):
        row=self.db.execute('SELECT * FROM comments WHERE id=? AND owner=?',(key,owner)).fetchone()
        if not row:return None
        result=dict(row);result['anchor']=json.loads(result['anchor']);result.pop('owner')
        result['deleted']=bool(result['deleted']);return result

    def comments(self,owner,book,chapter,deleted=False):
        keys=self.db.execute('SELECT id FROM comments WHERE owner=? AND book=? AND chapter=? AND deleted=? ORDER BY created LIMIT 500',(owner,book,chapter,int(deleted))).fetchall()
        return [self.comment(row['id'],owner) for row in keys]

    def save_comment(self,key,owner,book,chapter,text,anchor,revision):
        now=time.time();old=self.comment(key,owner)
        if old:
            if revision is None:
                if not old['deleted'] and old['book']==book and old['chapter']==chapter and old['text']==text and old['anchor']==anchor:return old
                raise ValueError('该便签已保存，请刷新列表后继续编辑；当前草稿仍保留。')
            if old['deleted'] or old['book']!=book or old['chapter']!=chapter:raise ValueError('便签位置不匹配或已被删除，请刷新列表。')
            changed=self.db.execute('UPDATE comments SET text=?,anchor=?,revision=revision+1,updated=? WHERE id=? AND owner=? AND revision=?',(text,json.dumps(anchor,ensure_ascii=False),now,key,owner,revision)).rowcount
            if not changed:raise ValueError('便签已在其他页面修改，请刷新列表后再编辑。')
        else:
            if revision is not None:raise ValueError('便签不存在，请刷新列表。')
            if self.db.execute('SELECT COUNT(*) FROM comments WHERE owner=? AND book=? AND chapter=?',(owner,book,chapter)).fetchone()[0]>=500:raise ValueError('本章便签已达到 500 条上限。')
            self.db.execute('INSERT INTO comments VALUES(?,?,?,?,?,?,?,?,?,?)',(key,owner,book,chapter,text,json.dumps(anchor,ensure_ascii=False),1,0,now,now))
        self.db.commit();return self.comment(key,owner)

    def set_comment_deleted(self,key,owner,revision,deleted):
        changed=self.db.execute('UPDATE comments SET deleted=?,revision=revision+1,updated=? WHERE id=? AND owner=? AND revision=?',(int(deleted),time.time(),key,owner,revision)).rowcount
        if not changed:raise ValueError('便签已被修改，请刷新列表后重试。')
        self.db.commit();return self.comment(key,owner)
