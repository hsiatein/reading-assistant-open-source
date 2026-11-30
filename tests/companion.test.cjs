const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
const kinds=['reading','section','note','exercise_submit','exercise_correct','code','ai','read_end','lecture_end','achievement'];
async function settle(){for(let i=0;i<16;i++)await new Promise(r=>setImmediate(r));}

test('book companion still plays without any settings controls',async()=>{
 const f=fixture({noControls:true});try{await settle();assert.equal(f.$('settings'),null);f.click();f.tick(180);await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,1);assert.equal(f.played,1);assert.equal(f.d.querySelector('.ba-companion-toast'),null);}finally{f.close();}
});
test('standalone settings accrue no reading events and allow a book-independent preview',async()=>{
 const f=fixture({settingsOnly:true});try{await settle();f.click();f.tick(600);f.w.BookCompanion.trigger('note','example','1');await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
  f.$('preview').click();await settle();assert.equal(f.requests.find(r=>r.url.endsWith('/preview')).body.book,'');assert.equal(f.played,1);
 }finally{f.close();}
});
function fixture(options={}){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const preferences=options.noControls?'':fs.readFileSync(path.join(root,'app/settings.html'),'utf8').match(/<section id="ba-companion-settings"[\s\S]*?<\/section>/)[0];
  const context=options.settingsOnly?'':'<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"书籍","chapter":"ch.html"}</script>';
  const dom=new JSDOM(`<main><h1>测试章节</h1><p>正文内容。</p></main>${panel}${preferences}${context}`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only'});
  const w=dom.window,d=w.document,requests=[],intervals=[],spoken=[];let clock=1000000,focus=true,paused=true,played=0;
  Object.defineProperty(w.performance,'now',{value:()=>clock});w.Date.now=()=>clock;
  Object.defineProperty(d,'visibilityState',{get:()=>focus?'visible':'hidden'});d.hasFocus=()=>focus;
  w.setInterval=fn=>{intervals.push(fn);return intervals.length;};
  Object.defineProperty(w.HTMLMediaElement.prototype,'paused',{get:()=>paused});
  w.HTMLMediaElement.prototype.play=function(){if(options.blocked)return Promise.reject(new w.DOMException('Blocked','NotAllowedError'));paused=false;played++;return Promise.resolve();};
  w.HTMLMediaElement.prototype.pause=function(){paused=true;};w.HTMLMediaElement.prototype.load=function(){};
  const voice={lang:'zh-CN',localService:true,name:'Test voice'};
  w.speechSynthesis={get speaking(){return false;},getVoices:()=>[voice],speak:u=>spoken.push(u),cancel:()=>{}};
  w.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
  let prefs={enabled:true,sound:true,volume:65,frequency:'normal',style:'composed',triggers:Object.fromEntries(kinds.map(k=>[k,true])),...options.settings};
  const labels=Object.fromEntries(kinds.map(k=>[k,k]));
  w.fetch=async(url,request={})=>{
    const body=request.body?JSON.parse(request.body):null;requests.push({url,body});let data,status=200;
    if(url.endsWith('/settings')){if(body)prefs=body;data=body?prefs:{settings:prefs,triggers:labels,model:'gpt-5.6-luna'};}
    else if(url.endsWith('/event')||url.endsWith('/preview')){
      if(options.eventGate)await options.eventGate;
      data={id:'notice-1',kind:body.kind,state:'ready',text:options.text||'这次认真记录了自己的思路，很好呢。',source:'luna',preview:url.endsWith('/preview'),expires_at:clock/1000+180};
    }else if(url.endsWith('/audio')){status=options.offline?503:200;data=status===200?{items:[{state:'ready',url:'/_assist/speech/audio/sample.wav',cache_hit:true}]}:{detail:'offline'};}
    else if(url.endsWith('/cancel'))data={ok:true};
    else throw Error('Unexpected request '+url);
    return {ok:status===200,status,json:async()=>JSON.parse(JSON.stringify(data))};
  };
  w.eval(fs.readFileSync(path.join(root,'app/companion.js'),'utf8'));
  return {w,d,requests,spoken,get played(){return played;},get paused(){return paused;},
    focus(value){focus=value;w.dispatchEvent(new w.Event(value?'focus':'blur'));},
    tick(n=1){for(let i=0;i<n;i++){clock+=1000;for(const fn of intervals)fn();}},
    click(){d.body.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));},
    $(name){return d.getElementById('ba-companion-'+name);},close:()=>w.close()};
}

test('ten switches independently suppress events; master switch prevents all requests',async()=>{
  const f=fixture();try{await settle();assert.equal(f.$('triggers').querySelectorAll('input').length,10);
    for(const kind of kinds){const box=f.$('triggers').querySelector(`[data-trigger="${kind}"]`);box.checked=false;box.dispatchEvent(new f.w.Event('change'));f.w.BookCompanion.trigger(kind,'done',kind);}
    assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    f.$('enabled').checked=false;f.$('enabled').dispatchEvent(new f.w.Event('change'));f.tick(200);await settle();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
  }finally{f.close();}
});

test('reading accrues only foreground non-editing time and can trigger without completing a section',async()=>{
  const f=fixture();try{await settle();f.click();f.focus(false);f.tick(200);await settle();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    f.focus(true);const editor=f.d.getElementById('ba-question');editor.focus();f.tick(200);await settle();editor.blur();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    f.tick(179);await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    f.tick();await settle();assert.equal(f.requests.find(r=>r.url.endsWith('/event')).body.kind,'reading');
    assert.equal(f.d.querySelector('.ba-companion-toast'),null);assert.equal(f.played,1);
  }finally{f.close();}
});

test('narration defers encouragement, and newly started narration stops only companion playback',async()=>{
  const f=fixture();try{await settle();f.click();const read=f.d.getElementById('ba-feature-read');read.dataset.state='playing';
    f.w.BookCompanion.trigger('note','saved','note-1');await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    read.dataset.state='paused';f.tick(3);await settle();assert.equal(f.played,1);assert.ok(!f.paused);
    f.d.dispatchEvent(new f.w.CustomEvent('book-assistant:speech-owner',{detail:'read'}));assert.ok(f.paused);assert.equal(f.d.querySelector('.ba-companion-toast'),null);
    assert.ok(f.requests.some(r=>r.url.endsWith('/cancel')));
  }finally{f.close();}
});

test('voice failure falls back to native Chinese speech and model text stays inert',async()=>{
  const f=fixture({offline:true,text:'<img src=x onerror=alert(1)> 用心记录的这一步，值得肯定。'});try{await settle();f.click();
    f.w.BookCompanion.trigger('note','saved','note-1');await settle();
    assert.equal(f.spoken.length,1);assert.equal(f.spoken[0].voice.lang,'zh-CN');
    assert.equal(f.d.querySelector('.ba-companion-toast'),null);assert.ok(!f.d.body.textContent.includes('<img src=x'));
    assert.match(f.spoken[0].text,/<img/);f.spoken[0].onend();assert.equal(f.$('preview').disabled,false);
  }finally{f.close();}
});

test('turning an individual trigger off cancels an active notice immediately',async()=>{
  const f=fixture();try{await settle();f.click();f.w.BookCompanion.trigger('code','finished','run-1');await settle();assert.equal(f.played,1);
    const box=f.$('triggers').querySelector('[data-trigger="code"]');box.checked=false;box.dispatchEvent(new f.w.Event('change'));
    assert.ok(f.paused);assert.equal(f.d.querySelector('.ba-companion-toast'),null);assert.ok(f.requests.some(r=>r.url.endsWith('/cancel')));
  }finally{f.close();}
});

test('late event responses after leaving the page never create a toast or play sound',async()=>{
  let resolve;const gate=new Promise(r=>resolve=r);const f=fixture({eventGate:gate});try{await settle();f.click();f.w.BookCompanion.trigger('note','saved','note-1');
    f.focus(false);resolve();await settle();assert.equal(f.played,0);assert.equal(f.d.querySelector('.ba-companion-toast'),null);
    assert.ok(f.requests.some(r=>r.url.endsWith('/cancel')));
  }finally{f.close();}
});

test('muting voice or setting zero volume suppresses automatic generation and silent previews',async()=>{
  for(const settings of [{sound:false},{volume:0}]){
    const f=fixture({settings});try{await settle();f.click();f.w.BookCompanion.trigger('note','saved','muted');f.tick(200);await settle();
      f.$('preview').click();await settle();
      assert.equal(f.requests.filter(r=>r.url.endsWith('/event')||r.url.endsWith('/preview')).length,0);
      assert.equal(f.played,0);assert.equal(f.d.querySelector('.ba-companion-toast'),null);
      assert.match(f.$('status').textContent,/开启语音/);
    }finally{f.close();}
  }
});

test('audio-only events wait for page interaction and release playback state when finished',async()=>{
  const f=fixture();try{await settle();f.w.BookCompanion.trigger('note','saved','first');await settle();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/event')).length,0);
    f.click();f.tick(3);await settle();assert.equal(f.played,1);assert.equal(f.d.querySelector('.ba-companion-toast'),null);
    f.$('audio').onended();await settle();assert.equal(f.$('preview').disabled,false);assert.equal(f.$('audio').getAttribute('src'),null);
    f.tick(16);f.w.BookCompanion.trigger('code','done','second');await settle();assert.equal(f.played,2);
  }finally{f.close();}
});

test('autoplay rejection finishes quietly without leaving an invisible active notice',async()=>{
  const f=fixture({blocked:true});try{await settle();f.click();f.w.BookCompanion.trigger('note','saved','blocked');await settle();
    assert.equal(f.d.querySelector('.ba-companion-toast'),null);assert.equal(f.played,0);
    assert.equal(f.$('preview').disabled,false);assert.ok(f.requests.some(r=>r.url.endsWith('/cancel')));
  }finally{f.close();}
});
