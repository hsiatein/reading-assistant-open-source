"""Union original-source intervals, independent of layout and injected panels."""
import asyncio
import hashlib
import json
import time

from bs4 import BeautifulSoup
from pydantic import BaseModel, ConfigDict, Field

from .external_books import adapt_source
from .reading import chapter_key
from .source_length import VERSION, annotate_source, baseline, section_range

BASELINE = baseline()
UNIT = BASELINE['characters']


class ExtentRange(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    block: str = Field(pattern=r'^[a-f0-9]{24}-[1-9][0-9]{0,7}$')
    start: int = Field(ge=0, le=16_000_000)
    end: int = Field(gt=0, le=16_000_000)


class ExtentBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    book: str = Field(min_length=1, max_length=200)
    chapter: str = Field(min_length=1, max_length=2000)
    revision: str = Field(pattern=r'^[a-f0-9]{64}$')
    ranges: list[ExtentRange] = Field(min_length=1, max_length=128)


class ReadingExtent:
    def __init__(self, achievements):
        self.ach = achievements
        self.db, self.owner = achievements.db, achievements.owner
        self.library, self.books = achievements.library, achievements.books
        self.locks = {}
        self.db.executescript('''
        CREATE TABLE IF NOT EXISTS achievement_source_pages(
          book TEXT,chapter TEXT,revision TEXT,manifest TEXT,updated REAL,
          PRIMARY KEY(book,chapter));
        CREATE TABLE IF NOT EXISTS achievement_source_seen(
          owner TEXT,book TEXT,chapter TEXT,block TEXT,start INTEGER,end INTEGER,
          PRIMARY KEY(owner,book,chapter,block,start));
        ''')
        self.db.commit()

    def total(self):
        return self.db.execute('SELECT COALESCE(SUM(end-start),0) FROM achievement_source_seen WHERE owner=?', (self.owner,)).fetchone()[0]

    def merge(self, book, chapter, ranges):
        added = 0
        for item in ranges:
            rows = self.db.execute('''SELECT start,end FROM achievement_source_seen
                WHERE owner=? AND book=? AND chapter=? AND block=? AND start<=? AND end>=?''',
                (self.owner, book, chapter, item.block, item.end, item.start)).fetchall()
            start = min([item.start] + [row['start'] for row in rows])
            end = max([item.end] + [row['end'] for row in rows])
            added += end - start - sum(row['end'] - row['start'] for row in rows)
            self.db.executemany('DELETE FROM achievement_source_seen WHERE owner=? AND book=? AND chapter=? AND block=? AND start=?',
                                [(self.owner, book, chapter, item.block, row['start']) for row in rows])
            self.db.execute('INSERT INTO achievement_source_seen VALUES(?,?,?,?,?,?)',
                            (self.owner, book, chapter, item.block, start, end))
        return added

    def legacy_rows(self, book=None, chapter=None):
        rows = self.db.execute("SELECT * FROM achievement_events WHERE owner=? AND kind='sections'", (self.owner,)).fetchall()
        result = []
        for row in rows:
            if not row['source'].startswith('[') or (book is not None and (book != row['book'] or chapter != row['chapter'])):
                continue
            key = 'extent-legacy:' + hashlib.sha256(row['source'].encode()).hexdigest()
            if not self.db.execute('SELECT 1 FROM achievement_meta WHERE owner=? AND key=?', (self.owner, key)).fetchone():
                result.append((row, key))
        return result

    def migrate_page(self, book, chapter, manifest):
        for row, key in self.legacy_rows(book, chapter):
            try:
                identity = json.loads(row['source'])
                if len(identity) != 3 or identity[:2] != [book, chapter]:
                    continue
                selected = section_range(manifest, identity[2])
            except (ValueError, TypeError, IndexError):
                continue  # Preserve evidence and retry if the original page returns.
            with self.db:
                self.merge(book, chapter, [ExtentRange(block=b['id'], start=0, end=b['length']) for b in selected])
                self.db.execute('INSERT OR IGNORE INTO achievement_meta VALUES(?,?,?)', (self.owner, key, str(time.time())))

    async def page(self, book, chapter, revision=''):
        chapter = chapter_key(chapter)
        async with self.locks.setdefault((book, chapter), asyncio.Lock()):
            row = self.db.execute('SELECT * FROM achievement_source_pages WHERE book=? AND chapter=?', (book, chapter)).fetchone()
            if row and time.time() - row['updated'] < 60 and (not revision or row['revision'] == revision):
                manifest = json.loads(row['manifest'])
            else:
                response = await asyncio.wait_for(self.library.response(book, chapter), 20)
                if response.status_code != 200 or 'text/html' not in response.headers.get('content-type', ''):
                    raise ValueError('原文章节暂不可用，恢复后会继续同步阅读长度。')
                soup = BeautifulSoup(adapt_source(response.content.decode('utf-8'), self.books[book]), 'html.parser')
                manifest = annotate_source(soup)
                if not manifest['blocks']:
                    raise ValueError('此页面没有可计量的正文。')
                with self.db:
                    self.db.execute('INSERT OR REPLACE INTO achievement_source_pages VALUES(?,?,?,?,?)',
                        (book, chapter, manifest['revision'], json.dumps(manifest, ensure_ascii=False), time.time()))
            self.migrate_page(book, chapter, manifest)
        seen = [dict(row) for row in self.db.execute('SELECT block,start,end FROM achievement_source_seen WHERE owner=? AND book=? AND chapter=?',
                                                   (self.owner, book, chapter))]
        return {**manifest, 'seen': seen, 'unit_characters': UNIT, 'server_time': time.time()}

    async def migrate_legacy(self):
        pages = {(row['book'], row['chapter']) for row, _ in self.legacy_rows()}
        for book, chapter in sorted(pages):
            if book not in self.books:
                continue
            try:
                await self.page(book, chapter)
            except Exception:
                pass  # Offline sources are retried when visited, never guessed.

    def record(self, body):
        chapter = chapter_key(body.chapter)
        row = self.db.execute('SELECT * FROM achievement_source_pages WHERE book=? AND chapter=?', (body.book, chapter)).fetchone()
        if not row or row['revision'] != body.revision:
            raise ValueError('原文版本发生变化，请刷新书页后继续累计。')
        lengths = {b['id']: b['length'] for b in json.loads(row['manifest'])['blocks']}
        for item in body.ranges:
            if item.block not in lengths or not 0 <= item.start < item.end <= lengths[item.block]:
                raise ValueError('阅读范围不属于本页原文。')
        with self.db:
            before = self.total()
            added = self.merge(body.book, chapter, body.ranges)
            total = before + added
            if total // UNIT > before // UNIT:
                self.ach.event('sections', 'extent-unit:' + str(total // UNIT), body.book, chapter,
                               '累计扫过 ' + str(total // UNIT) + ' 个原文单元')
        return {'added_characters': added, 'characters': total, 'units': total / UNIT,
                'new_units': total // UNIT - before // UNIT, 'unit_characters': UNIT}
