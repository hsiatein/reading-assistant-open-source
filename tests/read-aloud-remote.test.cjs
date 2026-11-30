const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.join(__dirname,'..');
const read = name => fs.readFileSync(path.join(root,'app',name),'utf8');
function fixture({stored={}, pending=false}={}) {
  const dom = new JSDOM(`<main><p id="paragraph">第一句读完整。第二句记住信息。第三句继续推导。第四句解释结果。第五句收尾。</p><p>下一段的第一句。</p></main>${read('panel.html')}`,{url:'http://reader.test/b/demo/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window, requests=[], played=[];
  for (const [key,value] of Object.entries(stored)) w.localStorage.setItem(key,value);
  w.HTMLElement.prototype.getClientRects=()=>[{top:120}];
  w.HTMLElement.prototype.getBoundingClientRect=()=>({top:120,bottom:180});
  w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLMediaElement.prototype.pause=function(){};
  w.HTMLMediaElement.prototype.load=function(){};
  w.HTMLMediaElement.prototype.play=async function(){played.push(this.src);this.onplaying?.();};
  w.fetch=async (url,options={})=>{
    const body=options.body && JSON.parse(options.body);requests.push({url,body,options});
    if(url.endsWith('/prepare')) return {ok:true,json:async()=>({items:body.texts.map((text,i)=>({key:'key'+i,state:pending?'queued':'ready',url:'/_assist/speech/audio/'+encodeURIComponent(text)+'.wav'}))})};
    return {ok:true,json:async()=>({state:'ready',url:'/_assist/speech/audio/generated.wav'})};
  };
  w.eval(read('context-menu.js'));w.eval(read('read-aloud.js'));w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const $=id=>w.document.getElementById('ba-read-'+id);
  const select=(start,end)=>{const range=w.document.createRange(),node=w.document.getElementById('paragraph').firstChild;range.setStart(node,start);range.setEnd(node,end);w.getSelection().removeAllRanges();w.getSelection().addRange(range);w.document.dispatchEvent(new w.Event('selectionchange'));};
  return {w,$,select,requests,played,audio:w.document.querySelector('audio'),close(){ $('stop').click();w.close(); }};
}
async function settle(){for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));}
test('editor narration reuses sentence prefetch, resumes the current sentence and preserves book bookmark',async()=>{
 const f=fixture();try{
  f.select(10,13);f.$('from-selection').click();await settle();f.$('play').click();
  const key='mathbook-read-aloud:v1:/b/demo/ch.html',saved=f.w.localStorage.getItem(key);
  f.w.BookAssistantSpeech.readText('选区第一句。选区第二句。选区第三句。选区第四句。');await settle();
  assert.deepEqual(f.requests.filter(r=>r.url.endsWith('/prepare')).at(-1).body.texts,['选区第一句。','选区第二句。','选区第三句。','选区第四句。']);
  f.audio.onended();await settle();f.$('play').click();f.$('play').click();await settle();
  assert.equal(f.requests.filter(r=>r.url.endsWith('/prepare')).at(-1).body.texts[0],'选区第二句。');
  assert.equal(f.w.localStorage.getItem(key),saved);
  assert.equal(f.w.document.querySelector('main').textContent.includes('选区'),false);
  f.w.BookAssistantSpeech.useBook();f.$('play').click();await settle();
  assert.equal(f.requests.filter(r=>r.url.endsWith('/prepare')).at(-1).body.texts[0],'第二句记住信息。');
  f.w.BookAssistantSpeech.readText('再读选区。');await settle();f.select(20,23);f.$('from-selection').click();await settle();
  assert.equal(f.requests.filter(r=>r.url.endsWith('/prepare')).at(-1).body.texts[0],'第三句继续推导。');
 }finally{f.close();}
});
test('default remote voice needs no Web Speech; starts at sentence boundary and prefetches exactly three',async()=>{
  const f=fixture();try{
    assert.equal(f.$('play').disabled,false);assert.equal(f.requests.length,0);
    f.select(10,13);f.$('from-selection').click();await settle();
    const prepare=f.requests.find(r=>r.url.endsWith('/prepare'));
    assert.deepEqual(prepare.body.texts,['第二句记住信息。','第三句继续推导。','第四句解释结果。','第五句收尾。']);
    assert.equal(f.played.length,1);assert.equal(f.$('preview').textContent,'第二句记住信息。');
    assert.match(f.$('status').textContent,/第 2 \/ 5 句/);
    assert.equal(f.$('sentences').options.length,5);
    assert.ok(f.requests.every(r=>r.url.startsWith('/_assist/speech/')));
    assert.equal(prepare.options.headers['X-Book-Assistant'],'1');
    assert.match(f.$('cache').textContent,/后续 3 \/ 3/);
  }finally{f.close();}
});
test('sentence navigation, paragraph restart, rate changes and pause preserve complete-sentence positions',async()=>{
  const f=fixture();try{
    f.$('play').click();await settle();
    f.$('sentence-next').click();await settle();assert.equal(f.$('preview').textContent,'第二句记住信息。');
    f.$('sentences').value=f.$('sentences').options[4].value;f.$('sentences').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('preview').textContent,'第五句收尾。');
    const count=f.played.length;
    f.$('rate').value='1.5';f.$('rate').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.played.length,count);assert.equal(f.audio.playbackRate,1.5);
    f.$('play').click();assert.match(f.$('status').textContent,/当前句的开头/);
    assert.ok(f.requests.some(r=>r.url.endsWith('/release')));
    f.$('play').click();await settle();assert.equal(f.$('preview').textContent,'第五句收尾。');
    f.$('paragraph-start').click();await settle();assert.equal(f.$('preview').textContent,'第一句读完整。');
    const stale=f.audio.onended;f.$('stop').click();stale();await settle();assert.equal(f.$('status').textContent,'已停止，阅读位置已记住。');
  }finally{f.close();}
});
test('natural completion advances to the next exact sentence without browser speech',async()=>{
  const f=fixture();try{
    f.$('play').click();await settle();f.audio.onended();await settle();
    assert.equal(f.$('preview').textContent,'第二句记住信息。');assert.equal(f.played.length,2);
    assert.deepEqual(f.requests.filter(r=>r.url.endsWith('/prepare')).map(r=>r.body.texts[0]),['第一句读完整。','第二句记住信息。']);
  }finally{f.close();}
});
test('canceling while waiting never starts delayed audio or stale prefetch',async()=>{
  const f=fixture({pending:true});try{
    f.$('play').click();await settle();f.$('stop').click();await settle();
    assert.equal(f.played.length,0);assert.equal(f.$('badge').hidden,true);
    const requests=f.requests.filter(r=>r.body?.sequence!==undefined);
    assert.ok(requests.at(-1).body.sequence>requests[0].body.sequence);
  }finally{f.close();}
});
test('old character-based bookmarks snap back to the containing sentence',()=>{
  const f=fixture({stored:{'mathbook-read-aloud:v1:/b/demo/ch.html':JSON.stringify({index:0,offset:12,signature:'第一句读完整。第二句记住信息。第三句继续推导。第四句解释结果。第五句收尾。'})}});
  try {assert.equal(f.$('preview').textContent,'第二句记住信息。');assert.equal(f.played.length,0);}finally{f.close();}
});
