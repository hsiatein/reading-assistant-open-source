const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('jsdom');
const root = path.join(__dirname, '..');
const code = name => fs.readFileSync(path.join(root, 'app', name), 'utf8');
function fixture({voice = true, embedded = false} = {}) {
  const cues = [{start:0,end:10,title:'第一节',text:'第一段动画讲解。'},{start:10,end:20,title:'第二节',text:'第二段动画讲解。'}];
  const ids = ['play','replay','fullscreen','settings'];
  const html = `<main><h1>正文标题</h1><p>这是正文的第一句话，可以从头开始朗读。</p><section id="ba-lesson" data-read-aloud="ignore" data-narration="${embedded ? 'embedded':'browser'}">
  <video id="ba-lesson-video"></video><div class="ba-lesson-controls" hidden>${ids.map(id=>`<button id="ba-lesson-${id}"></button>`).join('')}
  <input id="ba-lesson-voice" type="checkbox" checked><select id="ba-lesson-rate"><option value="1">1</option><option value="1.25">1.25</option></select><select id="ba-lesson-select"><option value="0">一</option><option value="1">二</option></select></div>
  <p id="ba-lesson-status"></p><strong id="ba-lesson-cue-title"></strong><p id="ba-lesson-caption"></p>
  <script type="application/json" id="ba-lesson-cues">${JSON.stringify(cues)}</script></section></main>${code('panel.html')}`;
  const dom = new JSDOM(html, {url:'http://reader.test/b/d2l/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w = dom.window, spoken = [];
  w.localStorage.setItem('mathbook-read-aloud:prefs:v1',JSON.stringify({engine:'browser',voice:'chosen',rate:1.3,online:false}));
  w.HTMLElement.prototype.getClientRects = () => [{top:100}];
  w.HTMLElement.prototype.getBoundingClientRect = () => ({top:100,bottom:180});
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.SpeechSynthesisUtterance = class {constructor(text){this.text=text;}};
  w.speechSynthesis = {cancel(){},addEventListener(){},getVoices:()=>voice ? [{voiceURI:'chosen',name:'选择的音色',lang:'zh-CN',localService:true}] : [],speak(u){spoken.push(u);u.onstart?.();}};
  const $ = id => w.document.getElementById('ba-lesson-'+id), v = $('video');
  let mediaPlaying = false;
  v.play = () => {mediaPlaying=true;return Promise.resolve();}; v.pause = () => {mediaPlaying=false;};
  w.eval(code('context-menu.js')); w.eval(code('read-aloud.js')); w.eval(code('lesson-player.js'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return {w,$,v,spoken,get mediaPlaying(){return mediaPlaying;},
    tick(t){v.currentTime=t;v.dispatchEvent(new w.Event('timeupdate'));},
    select(i){$('select').value=String(i);$('select').dispatchEvent(new w.Event('change'));},
    close(){w.dispatchEvent(new w.Event('pagehide'));dom.window.close();}};
}
test('opt-in playback uses the actual reader voice and rate',()=>{
  const f=fixture();try{
    assert.equal(f.spoken.length,0);assert.equal(f.mediaPlaying,false);
    f.$('play').click();assert.equal(f.mediaPlaying,true);
    assert.equal(f.spoken[0].voice.voiceURI,'chosen');assert.equal(f.spoken[0].rate,1.3);
    assert.equal(f.spoken[0].text,'第一段动画讲解。');
  }finally{f.close();}
});

test('embedded narration needs no browser voice and continues across cue boundaries',()=>{
  const f=fixture({voice:false,embedded:true});try{
    assert.equal(f.mediaPlaying,false);assert.equal(f.$('settings').hidden,true);
    f.$('play').click();assert.equal(f.spoken.length,0);assert.equal(f.v.muted,false);
    f.tick(10.2);assert.equal(f.$('select').value,'1');assert.equal(f.v.currentTime,10.2);assert.equal(f.mediaPlaying,true);
    Object.defineProperty(f.v,'ended',{value:true});f.tick(20);
    assert.equal(f.mediaPlaying,false);assert.match(f.$('status').textContent,/已结束/);
    f.$('play').click();assert.equal(f.v.currentTime,0);assert.equal(f.$('select').value,'0');
    assert.equal(f.mediaPlaying,true);
  }finally{f.close();}
});

test('embedded mute and speed controls preserve position and keep audio/video together',()=>{
  const f=fixture({embedded:true});try{
    f.$('play').click();f.tick(4);
    f.$('voice').checked=false;f.$('voice').dispatchEvent(new f.w.Event('change'));
    assert.equal(f.v.muted,true);assert.equal(f.v.currentTime,4);assert.equal(f.mediaPlaying,true);
    f.$('voice').checked=true;f.$('voice').dispatchEvent(new f.w.Event('change'));
    f.$('rate').value='1.25';f.$('rate').dispatchEvent(new f.w.Event('change'));
    assert.equal(f.v.playbackRate,1.25);assert.equal(f.v.muted,false);assert.equal(f.spoken.length,0);
  }finally{f.close();}
});

test('embedded pause resumes the exact timestamp; only explicit replay restarts the cue',()=>{
  const f=fixture({embedded:true});try{
    f.$('play').click();f.tick(4.25);
    f.$('play').click();assert.equal(f.mediaPlaying,false);assert.equal(f.v.currentTime,4.25);
    assert.match(f.$('status').textContent,/从暂停处继续/);
    f.$('play').click();assert.equal(f.mediaPlaying,true);assert.equal(f.v.currentTime,4.25);
    f.tick(13.75);f.$('play').click();f.$('play').click();
    assert.equal(f.v.currentTime,13.75);assert.equal(f.$('select').value,'1');
    assert.equal(f.spoken.length,0);
    f.$('replay').click();assert.equal(f.v.currentTime,10);assert.equal(f.mediaPlaying,true);
    f.tick(15);f.$('play').click();f.$('replay').click();
    assert.equal(f.v.currentTime,10);assert.equal(f.mediaPlaying,true);
  }finally{f.close();}
});

test('embedded resume respects a new cue selected while paused',()=>{
  const f=fixture({embedded:true});try{
    f.$('play').click();f.tick(4.25);f.$('play').click();
    f.select(1);assert.equal(f.mediaPlaying,false);assert.equal(f.v.currentTime,10);
    f.$('play').click();assert.equal(f.v.currentTime,10);assert.equal(f.$('select').value,'1');
    assert.equal(f.mediaPlaying,true);
  }finally{f.close();}
});

test('embedded automatic pauses retain the timestamp for returning to the animation',()=>{
  const f=fixture({embedded:true});try{
    f.$('play').click();f.tick(6.125);
    Object.defineProperty(f.w.document,'hidden',{configurable:true,value:true});
    f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
    assert.equal(f.mediaPlaying,false);assert.equal(f.v.currentTime,6.125);
    Object.defineProperty(f.w.document,'hidden',{configurable:true,value:false});
    f.$('play').click();assert.equal(f.mediaPlaying,true);assert.equal(f.v.currentTime,6.125);
    f.tick(8.25);f.w.document.getElementById('ba-read-play').click();
    assert.equal(f.mediaPlaying,false);
    f.$('play').click();assert.equal(f.v.currentTime,8.25);assert.equal(f.mediaPlaying,true);
    assert.equal(f.w.document.getElementById('ba-feature-read').dataset.state,'paused');
  }finally{f.close();}
});

test('embedded narration and the real reader remain mutually exclusive',()=>{
  const f=fixture({embedded:true});try{
    f.$('play').click();f.w.document.getElementById('ba-read-play').click();
    assert.equal(f.mediaPlaying,false);
    f.$('play').click();assert.equal(f.w.document.getElementById('ba-feature-read').dataset.state,'paused');
    f.select(1);assert.equal(f.v.currentTime,10);
    f.w.dispatchEvent(new f.w.Event('pagehide'));assert.equal(f.mediaPlaying,false);
  }finally{f.close();}
});
test('video waits at a cue end until narration ends, then advances once',()=>{
  const f=fixture();try{
    f.$('play').click();const first=f.spoken[0];f.tick(10);
    assert.equal(f.mediaPlaying,false);assert.match(f.$('status').textContent,/等待/);
    first.onend();assert.equal(f.v.currentTime,10);assert.equal(f.mediaPlaying,true);
    assert.equal(f.$('select').value,'1');assert.equal(f.spoken.length,2);
    first.onend();assert.equal(f.spoken.length,2);
  }finally{f.close();}
});
test('early voice completion lets the current animation finish',()=>{
  const f=fixture();try{
    f.$('play').click();f.spoken[0].onend();assert.equal(f.$('select').value,'0');
    f.tick(10);assert.equal(f.$('select').value,'1');
    f.spoken[1].onend();f.tick(20);assert.equal(f.mediaPlaying,false);
    assert.match(f.$('status').textContent,/已结束/);
  }finally{f.close();}
});
test('seeking while paused preserves the selected cue; resume replays that cue',()=>{
  const f=fixture();try{
    f.select(1);assert.equal(f.v.currentTime,10);assert.equal(f.$('select').value,'1');
    assert.equal(f.spoken.length,0);f.$('play').click();assert.equal(f.spoken[0].text,'第二段动画讲解。');
    f.$('play').click();f.$('play').click();assert.equal(f.v.currentTime,10);
  }finally{f.close();}
});
test('stale voice callbacks after pause or seek cannot advance playback',()=>{
  const f=fixture();try{
    f.$('play').click();const old=f.spoken[0];f.select(1);old.onend();old.onerror({error:'canceled'});
    assert.equal(f.$('select').value,'1');assert.equal(f.spoken.length,2);
    f.$('play').click();f.spoken[1].onend();assert.equal(f.mediaPlaying,false);
  }finally{f.close();}
});
test('missing voices still allow silent animation with visible explanation',()=>{
  const f=fixture({voice:false});try{
    f.$('play').click();assert.equal(f.spoken.length,0);assert.equal(f.mediaPlaying,true);
    assert.match(f.$('status').textContent,/未发现可用音色/);
    f.tick(10);assert.equal(f.$('select').value,'1');
  }finally{f.close();}
});
test('speech errors or turning voice off release a waiting boundary',()=>{
  const f=fixture();try{
    f.$('play').click();f.tick(10);f.spoken[0].onerror({error:'synthesis-failed'});
    assert.equal(f.$('select').value,'1');assert.equal(f.mediaPlaying,true);
    f.tick(20);f.$('voice').checked=false;f.$('voice').dispatchEvent(new f.w.Event('change'));
    assert.match(f.$('status').textContent,/已结束/);
  }finally{f.close();}
});
test('real reader and animation claim speech exclusively and ignore supplement text',()=>{
  const f=fixture();try{
    f.$('play').click();f.w.document.getElementById('ba-read-play').click();
    assert.equal(f.mediaPlaying,false);assert.equal(f.w.document.getElementById('ba-feature-read').dataset.state,'playing');
    f.$('play').click();assert.equal(f.w.document.getElementById('ba-feature-read').dataset.state,'paused');
    assert.equal(f.mediaPlaying,true);
  }finally{f.close();}
});
test('voice settings leave fullscreen before opening the external assistant panel',async()=>{
  const f=fixture();try{
    let fullscreen=f.w.document.getElementById('ba-lesson'),opened=false;
    Object.defineProperty(f.w.document,'fullscreenElement',{get:()=>fullscreen});
    f.w.document.exitFullscreen=async()=>{fullscreen=null;f.w.document.dispatchEvent(new f.w.Event('fullscreenchange'));};
    f.w.document.addEventListener('book-assistant:open',()=>{assert.equal(fullscreen,null);opened=true;});
    f.$('settings').click();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(opened,true);assert.equal(f.$('fullscreen').textContent,'全屏');
  }finally{f.close();}
});
