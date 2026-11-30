"""Lifetime learning counters. Reading intervals are unioned; source events are unique."""
import hashlib
import json
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException, Request, Query
from fastapi.responses import HTMLResponse, FileResponse
from pydantic import BaseModel, ConfigDict, Field, model_validator
from .reading import chapter_key
from .speech import Prepare
from .reader_profile import ReaderProfile
from .reading_extent import ReadingExtent, ExtentBody, UNIT, BASELINE
from .source_length import VERSION

SERIES = [
    dict(id='reading', name='灯下时光', subtitle='每一刻专注，都有回响', step=7200, unit='小时', rule='浏览器书页可见且拥有焦点，或 VS Code 窗口拥有焦点时累计。VS Code 内切换习题、编辑器或终端均继续计时；切到其他应用或最小化后暂停。同一时段合并计算。'),
    dict(id='sections', name='书海行舟', subtitle='扫过的原文，成为航迹', step=10, unit='单元', metric=VERSION, rule=f'只累计前台进入视野的原始正文内容，同一书籍、章节和原文位置不重复。正文、公式源码和代码去空白计量，不含助手讨论板或工作台。{UNIT:,} 个原文字符为一单元：π 与 AGM 的“算术—几何平均迭代”及其评论与练习，到“Gauss 对基本极限公式的推导”前截止；每十单元升一级。'),
    dict(id='days', name='常来坐坐', subtitle='日子不必连续，积累始终在', step=5, unit='天', rule='当天焦点阅读累计满一分钟，或保存个人笔记、扫过一个新的原文单元、提交有内容的习题批改，即算一个学习日。按显示的时区去重，不要求连续。'),
    dict(id='notes', name='纸上留痕', subtitle='留下自己的思考', step=10, unit='篇', rule='讨论板中你保存的非空纸条，每条只计一次；文字或图片均可。编辑不增加篇数，AI 纸条不计入。'),
    dict(id='submitted', name='执笔求解', subtitle='让思路接受检验', step=10, unit='题', rule='有作答内容的习题工作台，提交 AI 批改被服务接受后计一题；同一工作台重复提交、修改、重试均不重复计数。'),
    dict(id='correct', name='解有所得', subtitle='推理落定，答案有据', step=10, unit='题', rule='AI 对整份作答判为“正确·标准解”或“正确·替代／开放解”，且批改完成后均计一题；同一工作台最多一次，历史“正确”仍有效。部分正确、未能判断和运行成功均不等于正确。'),
]


class FocusInterval(BaseModel):
    model_config = ConfigDict(extra='forbid', allow_inf_nan=False)
    start: float = Field(gt=0)
    end: float = Field(gt=0)

    @model_validator(mode='after')
    def bounded(self):
        if not 0 < self.end - self.start <= 30:
            raise ValueError('单次焦点计时须在 30 秒以内。')
        return self


class FocusBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    book: str = Field(min_length=1, max_length=200)
    chapter: str = Field(min_length=1, max_length=2000)
    intervals: list[FocusInterval] = Field(min_length=1, max_length=12)


class EditorFocusBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    intervals: list[FocusInterval] = Field(min_length=1, max_length=12)


class SectionBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    book: str = Field(min_length=1, max_length=200)
    chapter: str = Field(min_length=1, max_length=2000)
    section: str = Field(min_length=1, max_length=1500)


class WelcomeAudio(BaseModel):
    model_config = ConfigDict(extra='forbid')
    session: str = Field(pattern=r'^[a-zA-Z0-9-]{8,80}$')


class Achievements:
    def __init__(self, store, owner, books, library, zone=None):
        self.db, self.owner, self.books, self.library = store.db, owner, books, library
        self.profile = ReaderProfile(store, owner)
        self.zone_name = zone or os.getenv('ASSIST_TIMEZONE', 'Asia/Shanghai')
        try:
            self.zone = ZoneInfo(self.zone_name)
        except ZoneInfoNotFoundError:
            if self.zone_name != 'Asia/Shanghai':
                raise
            self.zone = timezone(timedelta(hours=8))
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS achievement_events(
          owner TEXT,kind TEXT,source TEXT,book TEXT,chapter TEXT,label TEXT,created REAL,
          PRIMARY KEY(owner,kind,source));
        CREATE TABLE IF NOT EXISTS achievement_days(owner TEXT,day TEXT,PRIMARY KEY(owner,day));
        CREATE TABLE IF NOT EXISTS achievement_focus(owner TEXT,start INTEGER,end INTEGER,PRIMARY KEY(owner,start));
        CREATE INDEX IF NOT EXISTS achievement_focus_end ON achievement_focus(owner,end);
        CREATE TABLE IF NOT EXISTS achievement_daily(owner TEXT,day TEXT,milliseconds INTEGER,PRIMARY KEY(owner,day));
        CREATE TABLE IF NOT EXISTS achievement_meta(owner TEXT,key TEXT,value TEXT,PRIMARY KEY(owner,key));
        ''')
        self.db.commit()
        self.extent = ReadingExtent(self)

    def day(self, stamp):
        return datetime.fromtimestamp(stamp, self.zone).date().isoformat()

    def activity(self, stamp=None):
        self.db.execute('INSERT OR IGNORE INTO achievement_days VALUES(?,?)',
                        (self.owner, self.day(time.time() if stamp is None else stamp)))

    def event(self, kind, source, book, chapter, label, stamp=None, activity=True):
        stamp = time.time() if stamp is None else stamp
        added = self.db.execute('INSERT OR IGNORE INTO achievement_events VALUES(?,?,?,?,?,?,?)',
                               (self.owner, kind, source, book, chapter, label[:300], stamp)).rowcount
        if activity:
            self.activity(stamp)
        return bool(added)

    def note(self, key, stamp=None):
        row = self.db.execute('''SELECT p.*,d.owner,d.book,d.chapter FROM discussion_posts p
            JOIN discussions d ON d.id=p.board WHERE p.id=?''', (key,)).fetchone()
        if not row or row['owner'] != self.owner or row['role'] != 'user' or row['status'] != 'complete':
            return
        if not row['text'].strip() and not json.loads(row['assets'] or '[]'):
            return
        self.event('notes', key, row['book'], row['chapter'], row['text'].strip() or '图片笔记', stamp)

    @staticmethod
    def has_answer(snapshot):
        return any(isinstance(c.get('source'), str) and c['source'].strip()
                   for c in snapshot.get('document', {}).get('cells', []))

    def submitted(self, key, snapshot, stamp=None):
        if not self.has_answer(snapshot):
            return
        row = self.db.execute('SELECT * FROM exercise_notebooks WHERE id=? AND owner=?',
                              (key, self.owner)).fetchone()
        if row:
            self.event('submitted', key, row['book'], row['chapter'],
                       snapshot['document'].get('prompt') or '习题工作台', stamp)

    def graded(self, grade, stamp=None):
        row = self.db.execute('''SELECT g.*,n.owner,n.book,n.chapter FROM exercise_grades g
            JOIN exercise_notebooks n ON n.id=g.notebook WHERE g.id=?''', (grade,)).fetchone()
        if not row or row['owner'] != self.owner or row['status'] != 'completed':
            return
        feedback, snapshot = json.loads(row['feedback'] or '{}'), json.loads(row['snapshot'])
        if feedback.get('verdict') == 'correct' and self.has_answer(snapshot):
            self.event('correct', row['notebook'], row['book'], row['chapter'],
                       snapshot['document'].get('prompt') or '习题工作台', stamp, activity=False)

    def backfill(self):
        """Import reliable saved evidence once; never infer focus time or old prose verdicts."""
        if self.db.execute("SELECT 1 FROM achievement_meta WHERE owner=? AND key='backfill-v1'", (self.owner,)).fetchone():
            return
        with self.db:
            for row in self.db.execute('''SELECT p.id,p.created FROM discussion_posts p
                JOIN discussions d ON p.board=d.id WHERE d.owner=? AND p.role='user' ''', (self.owner,)).fetchall():
                self.note(row['id'], row['created'])
            for row in self.db.execute('''SELECT g.* FROM exercise_grades g JOIN exercise_notebooks n
                ON n.id=g.notebook WHERE n.owner=? ORDER BY g.created''', (self.owner,)).fetchall():
                self.submitted(row['notebook'], json.loads(row['snapshot']), row['created'])
                self.graded(row['id'], row['created'])
            self.db.execute("INSERT INTO achievement_meta VALUES(?,'backfill-v1',?)", (self.owner, str(time.time())))

    def focus(self, body, now=None):
        chapter_key(body.chapter)
        return self.focus_intervals(body.intervals, now)

    def focus_intervals(self, intervals, now=None):
        now = time.time() if now is None else now
        if any(i.start < now - 120 or i.end > now + 5 for i in intervals):
            raise ValueError('计时已过期，请重新同步页面时钟。')
        added = 0
        with self.db:
            for interval in intervals:
                start, end = round(interval.start * 1000), round(min(now, interval.end) * 1000)
                # Split at local midnight, preserving the actual day of reading.
                while start < end:
                    dt = datetime.fromtimestamp(start / 1000, self.zone)
                    midnight = datetime.combine(dt.date() + timedelta(days=1), datetime.min.time(), self.zone)
                    stop = min(end, round(midnight.timestamp() * 1000))
                    overlaps = self.db.execute('SELECT start,end FROM achievement_focus WHERE owner=? AND start<=? AND end>=?',
                                               (self.owner, stop, start)).fetchall()
                    lo, hi = min([start] + [r['start'] for r in overlaps]), max([stop] + [r['end'] for r in overlaps])
                    delta = hi - lo - sum(r['end'] - r['start'] for r in overlaps)
                    # Adjacency across midnight is fine: daily totals still use only the new slice.
                    self.db.executemany('DELETE FROM achievement_focus WHERE owner=? AND start=?',
                                        [(self.owner, r['start']) for r in overlaps])
                    self.db.execute('INSERT INTO achievement_focus VALUES(?,?,?)', (self.owner, lo, hi))
                    if delta:
                        day = dt.date().isoformat()
                        self.db.execute('''INSERT INTO achievement_daily VALUES(?,?,?) ON CONFLICT(owner,day)
                            DO UPDATE SET milliseconds=milliseconds+excluded.milliseconds''', (self.owner, day, delta))
                        total = self.db.execute('SELECT milliseconds FROM achievement_daily WHERE owner=? AND day=?', (self.owner, day)).fetchone()[0]
                        if total >= 60000:
                            self.activity(start / 1000)
                        added += delta
                    start = stop
        return {'added_ms': added, 'server_time': now}

    async def sections(self, book, chapter):
        chapter = chapter_key(chapter)
        page = await self.library.page(book, chapter)
        heads = [b for b in page['blocks'] if b.get('heading_level') and b.get('part_offset', 0) == 0]
        counts, sections = {}, []
        for index, b in enumerate(heads):
            level = b['heading_level']
            if index + 1 < len(heads) and heads[index + 1]['heading_level'] > level:
                continue  # Parents with subsections do not double-count their children.
            title = b['text'].strip()
            marker = str(level) + ':' + title
            counts[marker] = counts.get(marker, 0) + 1
            key = b.get('fragment') or 'heading-' + hashlib.sha256((marker + ':' + str(counts[marker])).encode()).hexdigest()[:24]
            sections.append(dict(id=key, title=title[:300], dom_id=b.get('fragment', ''), heading_index=index))
        if not sections and page['blocks']:
            sections = [dict(id='whole-page', title=page['title'][:300], dom_id='', heading_index=-1)]
        done = {r[0] for r in self.db.execute("SELECT source FROM achievement_events WHERE owner=? AND kind='sections' AND book=? AND chapter=?",
                                             (self.owner, book, chapter))}
        for s in sections:
            s['completed'] = self.section_source(book, chapter, s['id']) in done
        return {'chapter': chapter, 'sections': sections, 'server_time': time.time()}

    @staticmethod
    def section_source(book, chapter, section):
        return json.dumps([book, chapter, section], ensure_ascii=False, separators=(',', ':'))

    async def complete_section(self, body):
        page = await self.sections(body.book, body.chapter)
        selected = next((s for s in page['sections'] if s['id'] == body.section), None)
        if not selected:
            raise ValueError('小节不存在或原文已更新，请刷新页面。')
        with self.db:
            source = self.section_source(body.book, page['chapter'], body.section)
            added = self.event('sections', source, body.book, page['chapter'], selected['title'], activity=False)
            if added:
                self.activity()
        return {'completed': True, 'new': added}

    def progress(self):
        counts = {r['kind']: r['n'] for r in self.db.execute(
            'SELECT kind,COUNT(*) n FROM achievement_events WHERE owner=? GROUP BY kind', (self.owner,))}
        counts['reading'] = self.db.execute('SELECT COALESCE(SUM(milliseconds),0)/1000 FROM achievement_daily WHERE owner=?', (self.owner,)).fetchone()[0]
        counts['days'] = self.db.execute('SELECT COUNT(*) FROM achievement_days WHERE owner=?', (self.owner,)).fetchone()[0]
        characters = self.extent.total()
        counts['sections'] = characters / UNIT
        series = []
        for spec in SERIES:
            value = counts.get(spec['id'], 0)
            level = characters // (UNIT * spec['step']) if spec['id'] == 'sections' else value // spec['step']
            series.append(dict(spec, value=value, level=level, next_target=(level+1)*spec['step'],
                               fraction=(value % spec['step'])/spec['step']))
            if spec['id'] == 'sections':
                series[-1].update(characters=characters, unit_characters=UNIT, baseline=BASELINE)
        return {'series': series, 'user_level': int(sum(s['level'] for s in series)),
                'username': self.profile.read()['username'], 'server_time': time.time()}

    def summary(self):
        progress = self.progress()
        events = [dict(r) for r in self.db.execute('''SELECT kind,book,chapter,label,created FROM achievement_events
            WHERE owner=? ORDER BY created DESC LIMIT 12''', (self.owner,))]
        return {**progress, 'recent': events, 'timezone': self.zone_name,
                'days': [r[0] for r in self.db.execute('SELECT day FROM achievement_days WHERE owner=? ORDER BY day DESC LIMIT 90', (self.owner,))]}


def install_achievements(app, service, protect, book_record, speech=None):
    root = Path(__file__).resolve().parent

    @app.get('/achievements', response_class=HTMLResponse)
    async def gallery():
        return HTMLResponse((root/'achievements.html').read_text(encoding='utf-8'), headers={'Cache-Control': 'no-cache'})

    @app.get('/_assist/assets/achievements/{name}')
    async def asset(name: str):
        if name not in ('gallery.js', 'gallery.css', 'medals.js', 'welcome.js', 'welcome.css'):
            raise HTTPException(404)
        return FileResponse(root/('achievement-'+name), media_type='text/css' if name.endswith('.css') else 'text/javascript')

    @app.get('/_assist/achievements')
    async def summary():
        return service.summary()

    @app.get('/_assist/achievements/progress')
    async def progress():
        return service.progress()

    @app.post('/_assist/achievements/welcome/audio')
    async def welcome_audio(body: WelcomeAudio, request: Request):
        protect(request)
        if speech is None:
            raise HTTPException(503, '祥子配音未配置，可使用浏览器音色。')
        progress = service.progress()
        text = f"欢迎回来，尊贵的{progress['user_level']}级用户{progress['username']}大人。"
        audio = await speech.prepare(Prepare(session=body.session, sequence=0, texts=[text]), background=True)
        return {**progress, 'text': text, **audio}

    @app.get('/_assist/achievements/sections')
    async def sections(book: str, chapter: str = 'index.html'):
        book_record(book)
        try:
            return await service.sections(book, chapter)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.post('/_assist/achievements/sections')
    async def complete(body: SectionBody, request: Request):
        protect(request); book_record(body.book)
        raise HTTPException(410, '书海行舟已改为自动累计原文长度，请刷新书页。')

    @app.get('/_assist/achievements/extent')
    async def extent(book: str, chapter: str = 'index.html', revision: str = Query('', pattern=r'^$|^[a-f0-9]{64}$')):
        book_record(book)
        try:
            return await service.extent.page(book, chapter, revision)
        except (ValueError, TimeoutError) as e:
            raise HTTPException(400, str(e) or '原文章节读取超时。')

    @app.post('/_assist/achievements/extent')
    async def extent_save(body: ExtentBody, request: Request):
        protect(request); book_record(body.book)
        try:
            return service.extent.record(body)
        except ValueError as e:
            raise HTTPException(409, str(e))

    @app.post('/_assist/achievements/focus')
    async def focus(body: FocusBody, request: Request):
        protect(request); book_record(body.book)
        try:
            return service.focus(body)
        except ValueError as e:
            raise HTTPException(400, str(e))

    @app.post('/_assist/achievements/vscode-focus')
    async def editor_focus(body: EditorFocusBody, request: Request):
        protect(request)
        try:
            return service.focus_intervals(body.intervals)
        except ValueError as e:
            raise HTTPException(400, str(e))
