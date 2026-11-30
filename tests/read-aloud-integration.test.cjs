const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.join(__dirname, '..');
const panel = fs.readFileSync(path.join(root, 'app/panel.html'), 'utf8');
const code = name => fs.readFileSync(path.join(root, 'app', name), 'utf8');
const book = `<main><h1>阅读章节</h1><p id="first">今天投入货币，以期未来获得收益。这是一段完整的正文。</p>
<p id="second">买入 investment 股票，理解风险。</p><p id="formula">公式前面<mjx-container data-ba-math="$SECRET_TEX$"><span class="ba-math-source">$SECRET_TEX$</span><mjx-assistive-mml aria-hidden="true">SECRET_MATHML</mjx-assistive-mml></mjx-container>公式后面。</p>
<table><tr><td>SECRET_TABLE</td></tr></table><pre>SECRET_CODE</pre>
<details><summary>查看答案</summary><p>SECRET_CLOSED_ANSWER</p></details><p hidden>SECRET_HIDDEN</p><p id="last">最后一段，读完停止。</p></main>`;

function fixture({stored = {}, supported = true, voices = null, clipboard = 'modern'} = {}) {
  const dom = new JSDOM(`<!doctype html><html><head><title>阅读章节</title></head><body>${book}${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"测试书","chapter":"ch.html"}</script></body></html>`, {url: 'http://reader.test/b/sample/ch.html', runScripts: 'outside-only', pretendToBeVisual: true});
  const w = dom.window, spoken = [], fetched = [], scrolls = [], copied = [];
  w.localStorage.setItem('mathbook-read-aloud:prefs:v1',JSON.stringify({engine:'browser'}));
  for (const [key, value] of Object.entries(stored)) w.localStorage.setItem(key, value);
  w.HTMLElement.prototype.getClientRects = function () { return this.closest('[hidden]') ? [] : [{top: 120}]; };
  w.HTMLElement.prototype.getBoundingClientRect = () => ({top: 120, bottom: 180});
  w.HTMLElement.prototype.scrollIntoView = function () { scrolls.push(this.id); };
  const available = voices || [{name: '本地中文', lang: 'zh-CN', voiceURI: 'local', localService: true}, {name: '联网中文', lang: 'zh-CN', voiceURI: 'online', localService: false}];
  if (supported) {
    w.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    w.speechSynthesis = {getVoices: () => available, addEventListener() {}, cancel() {}, speak(u) { spoken.push(u); u.onstart?.(); }};
  }
  w.fetch = async url => { fetched.push(url); return {ok: true, json: async () => url.endsWith('/status') ? {ready: true, model: 'test'} : []}; };
  if (clipboard !== 'http') Object.defineProperty(w.navigator, 'clipboard', {value:{writeText:async text => {if(clipboard !== 'modern') throw Error('denied');copied.push(text);}}});
  w.document.execCommand = command => {
    assert.equal(command,'copy');if(clipboard === 'blocked') return false;
    const event = new w.Event('copy',{cancelable:true});let text;
    event.clipboardData = {setData:(_,value) => text=value};w.document.dispatchEvent(event);
    copied.push(event.defaultPrevented ? text : w.document.activeElement.value);return true;
  };
  w.eval(code('math-selection.js')); w.eval(code('panel.js')); w.eval(code('context-menu.js')); w.eval(code('read-aloud.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const $ = id => w.document.getElementById('ba-' + id);
  const selection = (id, start, end) => {const r = w.document.createRange(); const n = w.document.getElementById(id).firstChild;r.setStart(n, start);r.setEnd(n, end);w.getSelection().removeAllRanges();w.getSelection().addRange(r);w.document.dispatchEvent(new w.Event('selectionchange'));};
  const context = (target=w.document.getElementById('first'), changes={}) => {const e=new w.MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:240,clientY:250,...changes});target.dispatchEvent(e);return e;};
  return {w, $, spoken, fetched, scrolls, copied, selection, context, close: () => w.close()};
}

test('reading is a server-composed assistant tab and does not connect to Codex or autoplay', () => {
  const f = fixture(); try {
    f.$('tab-read').click();f.$('open').click();
    assert.equal(f.$('feature-read').hidden, false);
    assert.equal(f.$('feature-ai').hidden, true);
    assert.equal(f.fetched.length, 0);assert.equal(f.spoken.length, 0);
    assert.equal(f.w.document.querySelectorAll('#ba-read-play').length, 1);
    assert.equal(f.w.document.querySelectorAll('#mb-reader,#mb-reader-menu').length, 0);
  } finally {f.close();}
});

test('pause, continue and stop discard stale callbacks; closing the panel keeps playback controllable', () => {
  const f = fixture(); try {
    f.$('read-play').click();assert.equal(f.$('feature-read').dataset.state, 'playing');
    const stale = f.spoken.at(-1);f.$('read-play').click();
    assert.equal(f.$('feature-read').dataset.state, 'paused');stale.onend();assert.equal(f.spoken.length, 1);
    f.$('read-play').click();assert.equal(f.spoken.length, 2);
    f.$('close').click();assert.equal(f.$('panel').hidden, true);assert.equal(f.$('read-badge').hidden, false);
    f.$('read-stop').click();f.spoken.at(-1).onend();assert.equal(f.spoken.length, 2);
    assert.equal(f.$('feature-read').dataset.state, 'idle');assert.equal(f.$('read-badge').hidden, true);
    assert.equal(f.w.document.querySelectorAll('.ba-read-current').length, 0);
  } finally {f.close();}
});

test('selection starts at the containing sentence boundary and survives refreshing the page', () => {
  const f = fixture();let stored;try {
    f.selection('first', 3, 7);assert.equal(f.$('read-from-selection').disabled, false);
    f.$('read-from-selection').click();assert.match(f.spoken[0].text, /^今天投入/);
    assert.equal(f.w.document.getElementById('first').classList.contains('ba-read-current'), true);
    f.$('read-play').click();stored = Object.fromEntries(Object.keys(f.w.localStorage).map(k => [k, f.w.localStorage.getItem(k)]));
  } finally {f.close();}
  const next = fixture({stored});try {
    assert.equal(next.$('feature-read').dataset.state, 'paused');assert.equal(next.spoken.length, 0);
    assert.match(next.$('read-preview').textContent, /^今天投入/);
    next.$('read-play').click();assert.match(next.spoken[0].text, /^今天投入/);
  } finally {next.close();}
});

test('formulas, tables and code use placeholders; hidden answers and assistant UI are excluded', () => {
  const f = fixture();try {
    f.$('read-beginning').click();
    for (let i = 0; f.$('feature-read').dataset.state === 'playing' && i < 40; i++) f.spoken.at(-1).onend();
    const text = f.spoken.map(u => u.text).join('');
    assert.match(text, /公式请看页面/);assert.match(text, /表格请看页面/);assert.match(text, /代码请看页面/);
    assert.doesNotMatch(text, /SECRET_|AI 讲解|边听，边读/);
    assert.equal(f.$('feature-read').dataset.state, 'idle');assert.match(f.$('read-status').textContent, /本页已读完/);
    assert.equal(f.$('read-progress').value, f.$('read-progress').max);
  } finally {f.close();}
});

test('formula text-layer selections map to the formula placeholder', () => {
  const f = fixture();try {
    const n = f.w.document.querySelector('.ba-math-source').firstChild;
    const r = f.w.document.createRange();r.selectNodeContents(n);f.w.getSelection().addRange(r);
    f.w.document.dispatchEvent(new f.w.Event('selectionchange'));f.$('read-from-selection').click();
    assert.match(f.spoken[0].text, /^公式前面，公式请看页面，/);assert.doesNotMatch(f.spoken[0].text, /SECRET/);
  } finally {f.close();}
});

test('voice and speed preferences are used; network voices require explicit opt-in', () => {
  const f = fixture();try {
    assert.equal(f.$('read-voice').options.length, 1);
    f.$('read-rate').value = '1.5';f.$('read-rate').dispatchEvent(new f.w.Event('change'));
    f.$('read-play').click();assert.equal(f.spoken[0].rate, 1.5);assert.equal(f.spoken[0].voice.localService, true);
    f.$('read-online').checked = true;f.$('read-online').dispatchEvent(new f.w.Event('change'));
    assert.equal(f.$('feature-read').dataset.state, 'paused');assert.equal(f.$('read-voice').options.length, 2);
    f.$('read-voice').value = 'online';f.$('read-voice').dispatchEvent(new f.w.Event('change'));f.$('read-play').click();
    assert.equal(f.spoken.at(-1).voice.voiceURI, 'online');
    f.$('read-next').click();assert.match(f.spoken.at(-1).text, /^今天投入/);
    f.$('read-previous').click();assert.equal(f.spoken.at(-1).text, '阅读章节');
  } finally {f.close();}
});

test('missing speech support or voices shows an actionable state without starting playback', () => {
  const absent = fixture({supported: false});try {assert.equal(absent.$('read-play').disabled, true);assert.match(absent.$('read-status').textContent, /不支持/);} finally {absent.close();}
  const empty = fixture({voices: []});try {empty.$('read-play').click();assert.equal(empty.spoken.length, 0);assert.match(empty.$('read-status').textContent, /没有可用/);} finally {empty.close();}
});

async function settle(){for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));}
test('selected text offers narration, copy and an encoded search without sending data on menu open', async () => {
  const f=fixture();try{
    f.selection('first',3,7);assert.equal(f.context().defaultPrevented,true);
    assert.equal(f.$('read-menu').hidden,false);assert.equal(f.$('read-copy').hidden,false);assert.equal(f.$('read-search').hidden,false);
    assert.equal(new URL(f.$('read-search').href).searchParams.get('q'),'入货币，');
    assert.equal(new URL(f.$('read-search').href).hostname,'www.google.com');
    assert.equal(f.$('read-search').target,'_blank');assert.match(f.$('read-search').rel,/noreferrer/);
    assert.equal(f.fetched.length,0);assert.equal(f.spoken.length,0);
    f.w.getSelection().removeAllRanges();f.$('read-copy').click();await settle();
    assert.deepEqual(f.copied,['入货币，']);assert.equal(f.$('read-menu-status').textContent,'已复制');
    assert.equal(f.$('read-menu').hidden,true);
    f.$('read-here').click();assert.match(f.spoken[0].text,/^今天投入/);
  }finally{f.close();}
});
test('search engine preference changes encoded destinations and updates an open menu without requests',()=>{
  for(const [engine,host,param]of [['bing','www.bing.com','q'],['baidu','www.baidu.com','wd'],['duckduckgo','duckduckgo.com','q'],['__proto__','www.google.com','q']]){
    const key='book-assistant:reading:settings:v1',f=fixture({stored:{[key]:JSON.stringify({search_engine:engine})}});try{
      f.selection('first',3,7);f.context();let url=new URL(f.$('read-search').href);
      assert.equal(url.hostname,host);assert.equal(url.searchParams.get(param),'入货币，');
      f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:reading-settings',{detail:{search_engine:'google'}}));
      assert.equal(new URL(f.$('read-search').href).hostname,'www.google.com');assert.match(f.$('read-search').textContent,/Google/);
      f.w.localStorage.setItem(key,JSON.stringify({search_engine:'baidu'}));f.w.dispatchEvent(new f.w.StorageEvent('storage',{key}));
      assert.equal(new URL(f.$('read-search').href).searchParams.get('wd'),'入货币，');assert.match(f.$('read-search').textContent,/百度/);assert.equal(f.fetched.length,0);
    }finally{f.close();}
  }
});

test('selected formula is copied and searched as complete TeX, while narration still uses a placeholder', async () => {
  const f=fixture();try{
    const n=f.w.document.querySelector('.ba-math-source').firstChild,r=f.w.document.createRange();r.setStart(n,2);r.setEnd(n,5);f.w.getSelection().addRange(r);
    f.w.document.dispatchEvent(new f.w.Event('selectionchange'));
    assert.equal(f.context(n.parentElement).defaultPrevented,true);
    assert.equal(new URL(f.$('read-search').href).searchParams.get('q'),'$SECRET_TEX$');
    f.$('read-copy').click();await settle();assert.deepEqual(f.copied,['$SECRET_TEX$']);
    f.$('read-here').click();assert.match(f.spoken[0].text,/公式请看页面/);assert.doesNotMatch(f.spoken[0].text,/SECRET/);
  }finally{f.close();}
});
test('copy works on HTTP and after clipboard denial without truncating long selections or losing them', async () => {
  for(const clipboard of ['http','denied']){
    const f=fixture({clipboard});try{
      const text='选区 & # + <script>不执行</script> '.repeat(1000);f.w.document.getElementById('first').textContent=text;
      f.selection('first',0,text.length);f.context();f.$('read-copy').click();await settle();
      assert.equal(f.copied[0],text.trim());assert.ok(f.copied[0].length>20000);
      assert.equal(f.$('read-menu').hidden,true);
      assert.equal(f.w.getSelection().toString(),text);assert.equal(f.w.document.querySelectorAll('textarea[aria-hidden]').length,0);
      assert.equal(new URL(f.$('read-search').href).searchParams.get('q'),text.trim());
      assert.equal(f.$('read-menu-preview').querySelector('script'),null);
    }finally{f.close();}
  }
});
test('copy and search remain available without speech support; copy failure keeps an actionable message', async () => {
  const f=fixture({supported:false,clipboard:'blocked'});try{
    f.selection('first',0,4);assert.equal(f.context().defaultPrevented,true);
    assert.equal(f.$('read-here').disabled,true);assert.equal(f.$('read-copy').disabled,false);assert.equal(f.$('read-search').hidden,false);
    f.$('read-copy').click();await settle();assert.match(f.$('read-menu-status').textContent,/Ctrl/);assert.equal(f.copied.length,0);
    assert.equal(f.$('read-menu').hidden,false);
  }finally{f.close();}
});
test('unselected right-click and Shift-right-click retain existing narration and native menu behavior', () => {
  const f=fixture();try{
    const n=f.w.document.getElementById('first').firstChild;f.w.document.caretPositionFromPoint=()=>({offsetNode:n,offset:3});
    f.w.Range.prototype.getClientRects=()=>[{left:230,right:250,top:240,bottom:260}];
    assert.equal(f.context().defaultPrevented,true);assert.equal(f.$('read-copy').hidden,false);assert.equal(f.$('read-search').hidden,false);assert.equal(f.$('read-copy').disabled,true);assert.equal(f.$('read-search').getAttribute('aria-disabled'),'true');
    f.w.document.dispatchEvent(new f.w.Event('pointerdown'));f.selection('first',0,4);
    assert.equal(f.context(undefined,{shiftKey:true}).defaultPrevented,false);assert.equal(f.$('read-menu').hidden,true);
    f.w.getSelection().removeAllRanges();assert.equal(f.context(f.w.document.querySelector('mjx-container')).defaultPrevented,true);
  }finally{f.close();}
});
test('menu keyboard navigation stays in the menu and Escape closes it', () => {
  const f=fixture();try{
    f.selection('first',0,4);f.context();let bookKeys=0;f.w.document.addEventListener('keydown',()=>bookKeys++);
    f.$('read-here').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));assert.equal(f.w.document.activeElement,f.$('read-copy'));
    f.$('read-copy').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));assert.equal(f.w.document.activeElement,f.$('read-ocr'));
    f.$('read-ocr').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(f.$('read-menu').hidden,true);assert.equal(bookKeys,0);
  }finally{f.close();}
});
