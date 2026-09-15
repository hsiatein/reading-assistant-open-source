const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom'),helpers=require('../app/read-aloud.js');
const code=name=>fs.readFileSync(path.join(__dirname,'..','app',name),'utf8');
const text='先想一个日常问题。我们为什么要学习这个概念？它能帮助我们理解事情发生的原因。\n\n接着看一个简单例子。改变一个条件，观察结果怎样变化。最后检查原来的假设是否仍然成立。';
const settle=async()=>{for(let i=0;i<18;i++)await new Promise(r=>setImmediate(r));};
function fixture({ui=false,saved=false,delayFirst=false,delayMetadata=false,hash='',secondTop=900}={}){
  const dom=new JSDOM(`<main><h1>章节</h1><h2 id="s1">第一节</h2><p>这是原书正文，不应直接朗读。</p><h2 id="s2">第二节</h2></main>${code('panel.html')}<script id="book-assistant-context" type="application/json">{"book":"sample","chapter":"ch.html","bookTitle":"书"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,$=name=>w.document.getElementById('ba-lecture-'+name),requests=[],spoken=[],states=[],sources=[];w.location.hash=hash;let row=saved?{id:'lecture-1',status:'completed',text,section:'s1',focus:'',source_sha256:'sha',created:1,active_job:null}:null,deferred;
  w.BookAssistantSpeechText=helpers;w.BookAssistantSpeech={options:()=>({voice:{voiceURI:'local',lang:'zh-CN'},rate:1})};
  w.HTMLElement.prototype.getClientRects=()=>[{}];w.HTMLElement.prototype.getBoundingClientRect=function(){return {top:this.id==='s2'?secondTop:100};};w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLMediaElement.prototype.play=function(){if(!delayMetadata)this.onloadedmetadata?.();this.onplaying?.();spoken.push(this.src);return Promise.resolve();};w.HTMLMediaElement.prototype.pause=function(){};w.HTMLMediaElement.prototype.load=function(){};Object.defineProperty(w.HTMLMediaElement.prototype,'duration',{get:()=>100});
  w.EventSource=class{static CLOSED=2;constructor(){this.handlers={};sources.push(this);}addEventListener(k,f){this.handlers[k]=f;}emit(k,data){this.handlers[k]?.({data:JSON.stringify(data)});}close(){this.closed=true;}};
  w.fetch=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});let data;
    if(url.endsWith('/speech/prepare')){data={items:body.texts.map((t,i)=>({key:'key-'+i,state:'ready',url:'/_assist/speech/audio/'+encodeURIComponent(t)+'.wav'}))};if(delayFirst&&!deferred){await new Promise(resolve=>{deferred=resolve;});}}
    else if(url.includes('/speech/jobs/'))data={state:'ready'};
    else if(url.endsWith('/speech/release'))data={};
    else if(url.includes('/lectures/sections?'))data={title:'章节',source_sha256:'sha',sections:[{id:'s1',title:'第一节',level:2},{id:'s2',title:'第二节',level:2}]};
    else if(url.includes('/lectures?'))data=row?[row]:[];
    else if(url==='/_assist/lectures'){row={id:'lecture-1',status:'running',text:'',created:1,source_sha256:'sha',active_job:'job',...body};data=row;}
    else if(url==='/_assist/lectures/lecture-1')data=row;
    else if(url.endsWith('/cancel'))data={ok:true};else throw Error('Unexpected '+url);
    return {ok:true,json:async()=>structuredClone(data)};
  };
  w.eval(code('lecture-player.js'));let player;
  if(ui){w.eval(code('lecture.js'));w.document.dispatchEvent(new w.CustomEvent('book-assistant:feature',{detail:{feature:'lecture',open:true}}));}
  else player=w.BookAssistantLecturePlayer.create({container:$('script'),onState:s=>states.push(s),onSentence:()=>{},onCache:()=>{}});
  return {w,$,player,requests,spoken,states,sources,audio:()=>w.document.getElementById('ba-lecture-audio'),resolveFirst:()=>deferred(),complete(){row={...row,status:'completed',text,active_job:null};sources.at(-1).emit('done',{status:'completed'});},close(){w.dispatchEvent(new w.Event('pagehide'));w.close();}};
}
test('lecture audio uses sentence cache, prefetches three, and resumes the same audio time',async()=>{
  const f=fixture();try{const chunks=f.player.load('script-1',text);assert.equal(f.spoken.length,0);f.player.play();await settle();assert.equal(f.requests.find(r=>r.url.endsWith('/prepare')).body.texts.length,4);assert.equal(f.spoken.length,1);f.audio().currentTime=3.4;const src=f.audio().src;f.player.pause();assert.equal(f.player.phase,'paused');f.player.play();await settle();assert.equal(f.audio().src,src);assert.equal(f.audio().currentTime,3.4);f.player.configure({engine:'sovits',rate:1.3});assert.equal(f.audio().playbackRate,1.3);assert.equal(f.audio().currentTime,3.4);f.audio().onended();await settle();assert.equal(f.player.current,1);assert.ok(decodeURIComponent(f.audio().src).includes(chunks[1].text));}finally{f.close();}
});
test('jump invalidates late audio and speech ownership pauses the lecture',async()=>{
  const f=fixture({delayFirst:true});try{f.player.load('script-2',text);f.player.play();await settle();f.player.jump(2);await settle();f.resolveFirst();await settle();assert.equal(f.spoken.length,1);assert.ok(decodeURIComponent(f.spoken[0]).includes('它能帮助'));f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:speech-owner',{detail:'read'}));assert.equal(f.player.phase,'paused');assert.ok(f.requests.some(r=>r.url.endsWith('/release')));}finally{f.close();}
});
test('saved progress reloads without autoplay, and switching scripts keeps independent bookmarks',async()=>{
  const f=fixture();try{f.player.load('a',text);f.player.play();await settle();f.audio().currentTime=4.2;f.player.pause();f.player.load('b',text);assert.equal(f.spoken.length,1);f.player.load('a',text);f.player.play();await settle();assert.equal(f.audio().currentTime,4.2);}finally{f.close();}
});
test('lecture panel defaults to current section, generates a saved script, and reads script instead of article',async()=>{
  const f=fixture({ui:true});try{await settle();assert.equal(f.$('section').value,'s1');assert.equal(f.spoken.length,0);f.$('focus').value='把例子讲清楚';f.$('generate').click();await settle();const request=f.requests.find(r=>r.url==='/_assist/lectures');assert.equal(request.body.section,'s1');assert.equal(request.body.focus,'把例子讲清楚');assert.equal(f.$('play').disabled,true);f.complete();await settle();assert.equal(f.$('play').disabled,false);assert.equal(f.spoken.length,0);assert.ok(f.$('script').querySelectorAll('button').length>=6);f.$('play').click();await settle();assert.ok(decodeURIComponent(f.spoken[0]).includes('先想一个日常问题'));assert.ok(!decodeURIComponent(f.spoken[0]).includes('原书正文'));assert.match(f.$('status').textContent,/保存在 服务器/);}finally{f.close();}
});
test('opening an existing lecture reuses its script without a model request',async()=>{
  const f=fixture({ui:true,saved:true});try{await settle();assert.equal(f.requests.filter(r=>r.url==='/_assist/lectures').length,0);assert.match(f.$('script').textContent,/改变一个条件/);assert.equal(f.spoken.length,0);f.$('script').querySelectorAll('button')[3].click();await settle();assert.ok(decodeURIComponent(f.spoken[0]).includes('接着看一个简单例子'));}finally{f.close();}
});
test('a visible hash heading survives panel reflow, but an offscreen hash is ignored',async()=>{
  for(const [secondTop,expected] of [[500,'s2'],[900,'s1']]){const f=fixture({ui:true,hash:'s2',secondTop});try{await settle();assert.equal(f.$('section').value,expected);assert.match(f.$('play-status').textContent,/生成讲稿后/);assert.equal(f.$('play').disabled,true);}finally{f.close();}}
});
test('pausing before audio metadata arrives keeps the saved seek position',async()=>{
  const f=fixture({delayMetadata:true});try{f.w.localStorage.setItem('book-assistant:lecture:position:slow',JSON.stringify({index:0,seconds:4.2}));f.player.load('slow',text);f.player.play();await settle();f.player.pause();assert.equal(JSON.parse(f.w.localStorage.getItem('book-assistant:lecture:position:slow')).seconds,4.2);Object.defineProperty(f.audio(),'readyState',{get:()=>1});f.audio().onloadedmetadata();assert.equal(f.audio().currentTime,0);f.player.play();await settle();assert.equal(f.audio().currentTime,4.2);f.audio().currentTime=5.1;f.player.pause();f.player.play();await settle();assert.equal(f.audio().currentTime,5.1);}finally{f.close();}
});
