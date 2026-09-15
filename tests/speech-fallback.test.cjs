const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const read=name=>fs.readFileSync(new URL('../app/'+name,'file:///'+__filename.replaceAll('\\','/')),'utf8');
const settle=async()=>{for(let i=0;i<15;i++)await new Promise(r=>setImmediate(r));};
function fixture({configured=true,voices=true,pending=false}={}){
  const dom=new JSDOM(`<main><p>第一句说明背景。第二句说明原因。</p></main>${read('panel.html')}<script id="book-assistant-context" type="application/json">${JSON.stringify({book:'demo',chapter:'index.html',speechConfigured:configured})}</script>`,{url:'http://reader.test/b/demo/',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,spoken=[],requests=[];let resolve;
  w.HTMLElement.prototype.getClientRects=()=>[{}];w.HTMLElement.prototype.getBoundingClientRect=()=>({top:100,bottom:150});w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLMediaElement.prototype.pause=function(){};w.HTMLMediaElement.prototype.load=function(){};
  w.localStorage.setItem('mathbook-read-aloud:prefs:v1',JSON.stringify({engine:'sovits'}));
  w.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
  w.speechSynthesis={getVoices:()=>voices?[{voiceURI:'local',name:'System',lang:'zh-CN',localService:true}]:[],addEventListener(){},cancel(){},speak(u){spoken.push(u);u.onstart?.();}};
  w.fetch=async(url,options={})=>{requests.push({url,options});if(url.endsWith('/prepare')){if(pending)await new Promise(r=>resolve=r);return {ok:false,json:async()=>({detail:'Unavailable'})};}return {ok:true,json:async()=>({})};};
  w.eval(read('read-aloud.js'));w.document.dispatchEvent(new w.Event('DOMContentLoaded'));w.eval(read('lecture-player.js'));
  return {w,spoken,requests,$:id=>w.document.getElementById('ba-read-'+id),release:()=>resolve(),close(){w.dispatchEvent(new w.Event('pagehide'));w.close();}};
}
test('unconfigured voice overrides an old remote preference and reads with system voice without any requests',()=>{
  const f=fixture({configured:false});try{assert.equal(f.$('engine').value,'browser');f.$('play').click();assert.equal(f.spoken.length,1);assert.equal(f.spoken[0].text,'第一句说明背景。');assert.equal(f.requests.length,0);}finally{f.close();}
});
test('unavailable remote narration falls back once at the full current sentence and continues naturally',async()=>{
  const f=fixture();try{f.$('play').click();await settle();assert.equal(f.$('engine').value,'browser');assert.equal(f.spoken[0].text,'第一句说明背景。');assert.match(f.$('status').textContent,/已切换系统配音/);f.spoken[0].onend();assert.equal(f.spoken[1].text,'第二句说明原因。');assert.equal(f.requests.filter(r=>r.url.endsWith('/prepare')).length,1);}finally{f.close();}
});
test('canceling a pending failure cannot restart speech through fallback',async()=>{
  const f=fixture({pending:true});try{f.$('play').click();await settle();f.$('stop').click();f.release();await settle();assert.equal(f.spoken.length,0);assert.equal(f.$('status').textContent,'已停止，阅读位置已记住。');}finally{f.close();}
});
test('missing system voices produces an actionable paused state',async()=>{
  const f=fixture({voices:false});try{f.$('play').click();await settle();assert.equal(f.spoken.length,0);assert.equal(f.w.document.querySelector('#ba-feature-read').dataset.state,'paused');assert.match(f.$('status').textContent,/安装中文语音包/);}finally{f.close();}
});
test('lecture fallback releases remote work and uses the script, preserving sentence navigation',async()=>{
  const f=fixture(),states=[];let switched=0;try{const player=f.w.BookAssistantLecturePlayer.create({container:f.w.document.querySelector('#ba-feature-lecture'),onState:s=>states.push(s),onSentence(){},onCache(){},onFallback(){switched++;}});player.load('example','讲稿第一句。讲稿第二句。');player.play();await settle();assert.equal(switched,1);assert.equal(f.spoken[0].text,'讲稿第一句。');assert.match(states.at(-1).message,/已切换系统配音/);f.spoken[0].onend();assert.equal(f.spoken[1].text,'讲稿第二句。');player.pause();const n=f.spoken.length;f.spoken.at(-1).onend();assert.equal(f.spoken.length,n);assert.equal(player.current,1);}finally{f.close();}
});
