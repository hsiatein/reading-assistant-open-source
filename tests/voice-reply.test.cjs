const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const helper=require('../app/read-aloud.js'),root=path.join(__dirname,'..');
function fixture(offline=false){
  const dom=new JSDOM('<body></body>',{url:'http://localhost:19540',runScripts:'outside-only'}),w=dom.window,state={requests:[],played:[],browser:[],hold:false};
  w.BookAssistantSpeechText=helper;w.BookAssistantSpeech={options:()=>({rate:1})};
  w.HTMLMediaElement.prototype.play=function(){state.played.push(this.src);if(!state.hold)setImmediate(()=>this.onended?.());return Promise.resolve();};
  w.HTMLMediaElement.prototype.pause=function(){};w.HTMLMediaElement.prototype.load=function(){};
  w.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};w.speechSynthesis={getVoices:()=>[],cancel(){state.canceled=true;},speak(u){state.browser.push(u.text);if(!state.hold)setImmediate(()=>u.onend?.());}};
  w.fetch=async(url,options={})=>{const body=options.body?JSON.parse(options.body):undefined;state.requests.push({url,body});let data;
    if(url.endsWith('/status'))data={ready:!offline,cache_available:false};
    else if(url.endsWith('/prepare'))data={items:body.texts.map((text,i)=>({state:'ready',key:String(i).repeat(64),url:'/_assist/speech/audio/'+String(i).repeat(64)+'.wav'}))};
    else if(url.endsWith('/release'))data={ok:true};else throw Error(url);
    return {ok:true,json:async()=>data};};
  w.eval(fs.readFileSync(path.join(root,'app/voice-reply.js'),'utf8'));return{w,state,close:()=>w.close()};
}
test('answers share per-sentence cache, prefetch three, and release session after playback',async()=>{
  const f=fixture();try{const controller=new f.w.AbortController();await f.w.BookVoiceReply.play('一句。二句。三句。四句。五句。',controller.signal);
    const prepares=f.state.requests.filter(r=>r.url.endsWith('/prepare'));assert.equal(prepares[0].body.texts.length,4);assert.equal(prepares.length,5);assert.equal(f.state.played.length,5);
    assert.equal(new Set(prepares.map(r=>r.body.session)).size,1);assert.equal(prepares.at(-1).body.sequence,5);assert.equal(f.state.requests.at(-1).body.sequence,5);assert.equal(f.w.document.querySelector('audio'),null);
  }finally{f.close();}
});
test('offline SoVITS falls back to browser voice with readable Markdown and formulas',async()=>{
  const f=fixture(true);try{await f.w.BookVoiceReply.play('**重点**：公式 $x^2$。\n```python\nprint(1)\n```',new f.w.AbortController().signal);assert.match(f.state.browser.join(''),/重点.*公式/);assert.doesNotMatch(f.state.browser.join(''),/print|```|\*\*/);assert.equal(f.state.played.length,0);}finally{f.close();}
});
test('stop cancels active audio and releases pending prefetch',async()=>{
  const f=fixture();try{f.state.hold=true;const controller=new f.w.AbortController(),result=f.w.BookVoiceReply.play('一句。',controller.signal),rejection=assert.rejects(result,{name:'AbortError'});
    for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));controller.abort();await rejection;assert.equal(f.w.document.querySelector('audio'),null);assert.ok(f.state.requests.some(r=>r.url.endsWith('/release')));
  }finally{f.close();}
});
