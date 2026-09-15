"""Optional teaching videos explicitly registered by book and chapter."""
import html,json,re
from pathlib import Path
ROOT=Path(__file__).resolve().parent/'static'/'lessons'

def lesson_fragment(book,path):
    slug=book.get('lessons',{}).get(path)
    if not isinstance(slug,str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}',slug):return ''
    manifest=ROOT/slug/'lesson.json'
    if not manifest.is_file():return ''
    data=json.loads(manifest.read_text(encoding='utf-8'));cues=data['cues']
    if not cues:return ''
    def asset(name):
        if not re.fullmatch(r'[A-Za-z0-9_.-]+',name) or name.startswith('.'):raise ValueError('Invalid lesson asset')
        return '/_assist/lessons/'+slug+'/'+name
    esc=lambda value:html.escape(str(value),quote=True)
    movie=asset(data['video']);poster=asset(data['poster']) if data.get('poster') else ''
    narration='embedded' if data.get('narration')=='embedded' else 'browser'
    options=''.join(f'<option value="{i}">{i+1:02d} · {esc(c["title"])}</option>' for i,c in enumerate(cues))
    transcript=''.join(f'<li><strong>{esc(c["title"])}</strong><p>{esc(c["text"])}</p></li>' for c in cues)
    config=json.dumps(cues,ensure_ascii=False).replace('<','\\u003c')
    return f'''<section id="ba-lesson" class="ba-lesson" data-read-aloud="ignore" data-narration="{narration}" aria-labelledby="ba-lesson-title">
    <div class="ba-lesson-heading"><span>本章动画</span><h2 id="ba-lesson-title">{esc(data['title'])}</h2><p>{esc(data.get('description',''))}</p></div>
    <div class="ba-lesson-screen"><video id="ba-lesson-video" controls playsinline preload="metadata" poster="{poster}"><source src="{movie}" type="video/mp4"></video></div>
    <div class="ba-lesson-controls" hidden><button id="ba-lesson-play" type="button">播放动画</button><button id="ba-lesson-replay" type="button">重播本节</button><button id="ba-lesson-fullscreen" type="button">全屏</button>
    <label><input id="ba-lesson-voice" type="checkbox" checked>语音讲解</label><button id="ba-lesson-settings" type="button">音色与语速</button>
    <label>播放速度 <select id="ba-lesson-rate"><option value="1">1×</option><option value="1.25">1.25×</option><option value="1.5">1.5×</option></select></label><label>跳转小节 <select id="ba-lesson-select">{options}</select></label></div>
    <p id="ba-lesson-status" role="status">点击播放后开始讲解。</p><div class="ba-lesson-caption"><strong id="ba-lesson-cue-title">{esc(cues[0]['title'])}</strong><p id="ba-lesson-caption">{esc(cues[0]['text'])}</p></div>
    <details class="ba-lesson-transcript"><summary>讲解全文</summary><ol>{transcript}</ol><a href="{movie}" download>下载动画</a></details><script type="application/json" id="ba-lesson-cues">{config}</script></section>'''
