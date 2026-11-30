import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import AsyncMock

from bs4 import BeautifulSoup
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.achievements import Achievements, install_achievements
from app.content import compose_page
from app.reading_extent import ExtentBody, UNIT
from app.source_length import annotate_source, normalized, section_range, baseline
from app.store import Store

SOURCE = '''<html><head><title>测试</title></head><body><main>
<h1 id="chapter">一章</h1><h2 id="agm">算术几何平均</h2><p>第一段文字。</p>
<div class="display-math">\\[ x^2 + y^2 = 1 \\]</div><h3 id="exercises">练习</h3>
<ol><li>计算。<p>原始解答。</p></li></ol><pre>print(1 + 2)</pre>
<h2 id="gauss">Gauss 的推导</h2><p>下一节。</p></main></body></html>'''


class SourceLengthTests(unittest.TestCase):
    def test_nonoverlapping_partition_includes_tex_code_and_exercises_stops_before_next_section(self):
        soup = BeautifulSoup(SOURCE, 'html.parser')
        expected = len(normalized(soup.main))
        manifest = annotate_source(soup)
        self.assertEqual(manifest['total'], expected)
        selected = section_range(manifest, 'agm')
        gauss = next(h for h in manifest['headings'] if h['id'] == 'gauss')
        self.assertEqual(selected[-1], manifest['blocks'][gauss['block'] - 1])
        self.assertEqual(len(selected), 7)
        self.assertEqual(UNIT, 3174)
        self.assertEqual(baseline()['stop_before'], 'gauss-对基本极限公式的推导')

    def test_whitespace_style_and_assistant_additions_never_inflate_source_weight(self):
        original = annotate_source(BeautifulSoup(SOURCE, 'html.parser'))
        other = SOURCE.replace('第一段文字。', '第 一 段\n文 字。').replace('</main>',
            '<section class="ba-discussion"><p>' + '新增纸条' * 1000 + '</p></section>'
            '<section class="ba-notebook"><pre>999</pre></section><div data-read-aloud="ignore">附加讲课</div></main>')
        changed = annotate_source(BeautifulSoup(other, 'html.parser'))
        self.assertEqual(original['blocks'], changed['blocks'])
        self.assertEqual(original['revision'], changed['revision'])
        html = compose_page(SOURCE, {'id': 'sample', 'title': '测试'}, 'a.html', '', '', '<aside class="ba-panel">助手</aside>')
        soup = BeautifulSoup(html, 'html.parser')
        config = json.loads(soup.find(id='book-assistant-context').get_text())
        self.assertEqual(config['sourceExtentRevision'], original['revision'])
        self.assertEqual(sum(int(n['data-ba-length']) for n in soup.select('[data-ba-source]')), original['total'])
        self.assertEqual(soup.find('pre').get_text(), 'print(1 + 2)')

    def test_katex_and_mathml_are_counted_once_and_duplicate_paragraphs_keep_separate_identity(self):
        soup = BeautifulSoup('''<main><p>一样</p><p>一样</p><p><span class="katex"><span class="katex-mathml"><math><semantics><mi>x</mi><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span aria-hidden="true">xxx rendered copy</span></span></p></main>''', 'html.parser')
        manifest = annotate_source(soup)
        self.assertEqual([b['length'] for b in manifest['blocks']], [2, 2, 3])
        self.assertNotEqual(manifest['blocks'][0]['id'], manifest['blocks'][1]['id'])


class ExtentTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / 'reader.sqlite3')
        self.library = AsyncMock()
        self.library.response.return_value = httpx.Response(200, text=SOURCE, headers={'content-type': 'text/html'})
        self.ach = Achievements(self.store, 'reader', {'sample': {}, 'other': {}}, self.library)

    async def asyncTearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    async def body(self, book='sample', chapter='a.html'):
        manifest = await self.ach.extent.page(book, chapter)
        return ExtentBody(book=book, chapter=chapter, revision=manifest['revision'],
            ranges=[dict(block=b['id'], start=0, end=b['length']) for b in manifest['blocks']])

    async def test_interval_union_retry_restart_and_books_do_not_conflate(self):
        body = await self.body(chapter='chapter/')
        expected = sum(r.end for r in body.ranges)
        result = self.ach.extent.record(body)
        self.assertEqual(result['added_characters'], expected)
        body.chapter = 'chapter/index.html'
        self.assertEqual(self.ach.extent.record(body)['added_characters'], 0)
        newer = Achievements(self.store, 'reader', {'sample': {}}, self.library)
        self.assertEqual(newer.extent.total(), expected)
        other = await self.body(book='other')
        self.assertEqual(self.ach.extent.record(other)['added_characters'], expected)
        self.assertEqual(self.ach.progress()['series'][1]['value'], expected * 2 / UNIT)

    async def test_partial_overlaps_and_skipped_gaps_only_credit_new_positions(self):
        body = await self.body()
        row = body.ranges[2]
        def record(start, end):
            data = body.model_copy(update={'ranges': [row.model_copy(update={'start': start, 'end': end})]})
            return self.ach.extent.record(data)['added_characters']
        self.assertEqual(record(0, 2), 2)
        self.assertEqual(record(4, 6), 2)
        self.assertEqual(self.ach.extent.total(), 4)
        self.assertEqual(record(1, 5), 2)
        self.assertEqual(record(0, 6), 0)

    async def test_ten_reference_units_not_ten_sections_is_exact_level_threshold(self):
        self.library.response.return_value = httpx.Response(200, text='<main><p>' + '文' * (UNIT * 10) + '</p></main>', headers={'content-type': 'text/html'})
        body = await self.body()
        whole = body.ranges[0].end
        body.ranges[0].end = whole - 1
        self.ach.extent.record(body)
        self.assertEqual(self.ach.progress()['series'][1]['level'], 0)
        body.ranges[0].start, body.ranges[0].end = whole - 1, whole
        result = self.ach.extent.record(body)
        series = self.ach.progress()['series'][1]
        self.assertEqual(result['new_units'], 1)
        self.assertEqual((series['value'], series['level'], series['unit']), (10, 1, '单元'))
        self.assertEqual(series['fraction'], 0)

    async def test_legacy_section_migration_keeps_original_evidence_without_guessing_reading_time(self):
        source = self.ach.section_source('sample', 'a.html', 'agm')
        with self.store.db:
            self.ach.event('sections', source, 'sample', 'a.html', '原小节', stamp=time.time() - 86400)
        await self.ach.extent.migrate_legacy()
        manifest = annotate_source(BeautifulSoup(SOURCE, 'html.parser'))
        expected = sum(b['length'] for b in section_range(manifest, 'agm'))
        self.assertEqual(self.ach.extent.total(), expected)
        await self.ach.extent.migrate_legacy()
        self.assertEqual(self.ach.extent.total(), expected)
        self.assertEqual(self.ach.progress()['series'][0]['value'], 0)
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM achievement_events WHERE source=?', (source,)).fetchone()[0], 1)

    async def test_forged_weights_unknown_blocks_and_stale_revisions_are_rejected_atomically(self):
        body = await self.body()
        invalid = body.model_copy(deep=True)
        invalid.ranges[-1].end += 1
        with self.assertRaises(ValueError):
            self.ach.extent.record(invalid)
        self.assertEqual(self.ach.extent.total(), 0)
        invalid = body.model_copy(update={'revision': '0' * 64})
        with self.assertRaises(ValueError):
            self.ach.extent.record(invalid)

    async def test_endpoint_protection_and_old_manual_confirmation_deprecation(self):
        body = await self.body()
        app = FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant') != '1':
                raise HTTPException(403)
        install_achievements(app, self.ach, protect, lambda _: None)
        with TestClient(app) as client:
            self.assertEqual(client.post('/_assist/achievements/extent', json=body.model_dump()).status_code, 403)
            response = client.post('/_assist/achievements/extent', json=body.model_dump(), headers={'X-Book-Assistant': '1'})
            self.assertEqual(response.status_code, 200)
            self.assertGreater(response.json()['added_characters'], 0)
            response = client.post('/_assist/achievements/sections', json={'book': 'sample', 'chapter': 'a.html', 'section': 'agm'}, headers={'X-Book-Assistant': '1'})
            self.assertEqual(response.status_code, 410)
