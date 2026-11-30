"""Stable original-content units, measured before any assistant UI is injected."""
import hashlib
import json
import re
import unicodedata
from pathlib import Path

from bs4 import Comment, NavigableString, Tag

VERSION = 'source-length-v1'
HEADINGS = {'h1', 'h2', 'h3', 'h4', 'h5', 'h6'}
BLOCKS = HEADINGS | {'p', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
                    'li', 'ul', 'ol', 'div', 'section', 'article', 'blockquote', 'dt', 'dd',
                    'dl', 'figure', 'figcaption', 'details', 'summary', 'hr'}
ATOMIC = HEADINGS | {'p', 'pre', 'td', 'th', 'dt', 'dd', 'figcaption', 'summary'}
IGNORE = {'style', 'nav', 'aside', 'button', 'input', 'textarea', 'select', 'noscript', 'template'}


def excluded(node):
    if not isinstance(node, Tag):
        return False
    return (node.name in IGNORE or node.get('data-read-aloud') == 'ignore' or node.get('aria-hidden') == 'true'
            or any(c.startswith('ba-') or c == 'book-assistant' for c in node.get('class', [])))


def source_text(node):
    if isinstance(node, Comment):
        return ''
    if isinstance(node, NavigableString):
        return str(node)
    if not isinstance(node, Tag) or excluded(node):
        return ''
    if node.name == 'script':
        return node.get_text() if node.get('type', '').startswith('math/tex') else ''
    if node.name == 'img':
        return node.get('alt', '')
    if node.name in ('math', 'mjx-container') or 'katex' in node.get('class', []):
        annotation = node.find('annotation', attrs={'encoding': re.compile(r'tex', re.I)})
        return annotation.get_text() if annotation else node.get_text()
    if node.get('aria-hidden') == 'true':
        return ''
    return ''.join(source_text(child) for child in node.children)


def normalized(node):
    return ''.join(unicodedata.normalize('NFC', source_text(node)).split())


def annotate_source(soup):
    """Partition original text into non-overlapping elements with immutable weights."""
    main = soup.find('main')
    blocks, headings, occurrences = [], [], {}
    if main is None:
        return {'version': VERSION, 'revision': '', 'blocks': [], 'headings': [], 'total': 0}
    # A caller may parse already composed HTML; never trust previously supplied marks.
    for node in main.select('[data-ba-source]'):
        node.attrs.pop('data-ba-source', None)
        node.attrs.pop('data-ba-length', None)

    def record(node, kind=None):
        text = normalized(node)
        if not text:
            return
        kind = kind or node.name
        digest = hashlib.sha256((kind + '\n' + text).encode()).hexdigest()[:24]
        occurrences[digest] = occurrences.get(digest, 0) + 1
        key = digest + '-' + str(occurrences[digest])
        node['data-ba-source'] = key
        node['data-ba-length'] = str(len(text))
        if node.name in HEADINGS:
            headings.append({'id': node.get('id', ''), 'title': node.get_text(' ', strip=True)[:300],
                             'level': int(node.name[1]), 'index': len(headings), 'block': len(blocks)})
        blocks.append({'id': key, 'length': len(text)})

    def walk(node):
        if excluded(node):
            return
        math = (node.name in ('math', 'mjx-container') or 'katex' in node.get('class', [])
                or any(c in ('math', 'math-display', 'display-math') for c in node.get('class', [])))
        if node.name in ATOMIC or math:
            record(node)
            return
        # Keep inline runs intact (including TeX delimiters), and recurse through
        # layout containers so an inserted board cannot enlarge a counted block.
        inline = []
        def flush():
            if not inline:
                return
            if any(normalized(child) for child in inline):
                wrapper = soup.new_tag('span')
                inline[0].insert_before(wrapper)
                for child in inline:
                    wrapper.append(child.extract())
                record(wrapper, 'inline')
            inline.clear()
        for child in list(node.children):
            if isinstance(child, Tag) and (child.name in BLOCKS or excluded(child)):
                flush()
                if not excluded(child):
                    walk(child)
            else:
                inline.append(child)
        flush()
    walk(main)
    signature = json.dumps(blocks, separators=(',', ':'))
    return {'version': VERSION, 'revision': hashlib.sha256(signature.encode()).hexdigest(),
            'blocks': blocks, 'headings': headings, 'total': sum(b['length'] for b in blocks)}


def section_range(manifest, identifier):
    heads = manifest['headings']
    selected = next((h for h in heads if h['id'] == identifier), None)
    if selected is None:
        if identifier == 'whole-page':
            return manifest['blocks']
        # Match the legacy identifier for headings without an HTML fragment.
        counts = {}
        for index, heading in enumerate(heads):
            if index + 1 < len(heads) and heads[index + 1]['level'] > heading['level']:
                continue
            marker = str(heading['level']) + ':' + heading['title']
            counts[marker] = counts.get(marker, 0) + 1
            key = 'heading-' + hashlib.sha256((marker + ':' + str(counts[marker])).encode()).hexdigest()[:24]
            if not heading['id'] and identifier == key:
                selected = heading
                break
    if selected is None:
        raise ValueError('原小节已改变，暂时无法按原文长度迁移。')
    end = next((h['block'] for h in heads[selected['index'] + 1:] if h['level'] <= selected['level']), len(manifest['blocks']))
    return manifest['blocks'][selected['block']:end]


def baseline():
    return json.loads(Path(__file__).with_name('source-length-baseline.json').read_text(encoding='utf-8'))
