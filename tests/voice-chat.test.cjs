const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const {wakeQuestion,WakeGate,Segmenter,wav}=require('../app/voice-chat.js');
const root=path.join(__dirname,'..'),settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
test('wake aliases require a deliberate prefix; common words do not trigger',()=>{
  for(const name of ['祥子','祥祥','小祥','祥'])assert.equal(wakeQuestion(name+'，解释这道题。'),'解释这道题。');
  assert.equal(wakeQuestion('你好，小祥，为什么？'),'为什么？');assert.equal(wakeQuestion('小祥解释一下'),'解释一下');
  for(const text of ['吉祥如意','小祥云很好看','这是祥子的事情','我想想再说','祥和的天气','祥子孙'])assert.equal(wakeQuestion(text),null,text);
  assert.equal(wakeQuestion('想想这一段是什么意思。'),'这一段是什么意思。');assert.equal(wakeQuestion('想想，请解释递归。'),'请解释递归。');
  for(const text of ['想想','想想。','想想再说','想想明天吃什么','先想想这一段是什么意思'])assert.equal(wakeQuestion(text),null,text);
  const gate=new WakeGate();assert.deepEqual(gate.accept('祥祥。',1000),{wake:true,question:''});
  assert.equal(gate.accept('第一句话是什么意思',2000).question,'第一句话是什么意思');assert.equal(gate.accept('普通聊天',2500).wake,false);
  gate.accept('小祥',3000);assert.equal(gate.accept('过时问题',14000).wake,false);gate.reset();
});
test('speech segmentation includes pre-roll, rejects pops, and never submits truncated long questions',()=>{
  const segment=new Segmenter(16000),quiet=()=>new Float32Array(320),talk=()=>new Float32Array(320).fill(.1);let result;
  for(let i=0;i<20;i++)segment.push(quiet());for(let i=0;i<20;i++)segment.push(talk());
  for(let i=0;i<46;i++)result=segment.push(quiet())||result;
  assert.ok(result.frames.length>60);assert.equal(result.frames[0][0],0);
  const header=new DataView(wav(result.frames,16000));assert.equal(header.getUint32(24,true),16000);assert.equal(header.getUint32(40,true),result.frames.length*640);
  segment.reset();segment.push(talk());result=null;for(let i=0;i<50;i++)result=segment.push(quiet())||result;assert.equal(result,null);
  segment.reset();for(let i=0;i<1300;i++){result=segment.push(talk());if(result)break;}assert.deepEqual(result,{tooLong:true});
});
test('48 kHz capture is downsampled to bounded 16 kHz mono PCM',()=>{
  const buffer=wav([new Float32Array(48000).fill(.5)],48000),view=new DataView(buffer);
  assert.equal(buffer.byteLength,32044);assert.equal(view.getUint16(22,true),1);assert.ok(Math.abs(view.getInt16(44,true)-16383)<=1);
});
function fixture({secure=true,permission}={}){
  const html=fs.readFileSync(path.join(root,'app/panel.html'),'utf8'),dom=new JSDOM(html,{url:'http://localhost:19540/b/sample/index.html',runScripts:'outside-only'}),w=dom.window;
  Object.defineProperty(w,'isSecureContext',{value:secure});Object.defineProperty(w.document,'hidden',{value:false,configurable:true});
  const state={permissions:0,stopped:0,frames:null,transcript:'小祥，解释这道题。',asr:0,questions:[],spoken:[],blockASR:null,blockAI:null,blockSpeech:null};
  const track={enabled:true,stop(){state.stopped++;},addEventListener(){}};const stream={getTracks:()=>[track],getAudioTracks:()=>[track]};
  w.navigator.mediaDevices={getUserMedia:async()=>{state.permissions++;return permission?await permission(stream):stream;}};
  const node=()=>({connect(){},disconnect(){}});
  w.AudioContext=class{constructor(){this.sampleRate=16000;this.state='running';this.destination={};this.audioWorklet={addModule:async()=>{}};}resume(){return Promise.resolve();}close(){this.state='closed';return Promise.resolve();}createMediaStreamSource(){return node();}createGain(){return {...node(),gain:{value:1}};}};
  w.AudioWorkletNode=class{constructor(){this.port={};state.port=this.port;}connect(){}disconnect(){}};
  w.fetch=async(url,options={})=>{if(url.endsWith('/status'))return{ok:true,json:async()=>({ready:true})};assert.ok(url.endsWith('/transcribe'));state.asr++;if(state.blockASR)await state.blockASR;return{ok:true,json:async()=>({text:state.transcript,complete:true})};};
  w.BookAssistantAI={askVoice:async(question,{signal})=>{state.questions.push({question,signal});if(state.blockAI)await state.blockAI;return '这是一段解释。';}};
  w.BookVoiceReply={play:async(text,signal)=>{state.spoken.push({text,signal});if(state.blockSpeech)await state.blockSpeech;}};
  w.eval(fs.readFileSync(path.join(root,'app/voice-chat.js'),'utf8'));
  const $=id=>w.document.getElementById('ba-voice-'+id);
  function say(){for(let i=0;i<20;i++)state.port?.onmessage?.({data:new Float32Array(320).fill(.1)});for(let i=0;i<46;i++)state.port?.onmessage?.({data:new Float32Array(320)});}
  return {w,state,track,$,say,async start(){$('toggle').click();await settle();},close(){w.BookVoiceChat.stop();w.close();}};
}
test('load does not ask permission and insecure LAN pages cannot record',async()=>{
  const f=fixture({secure:false});try{assert.equal(f.state.permissions,0);await f.start();assert.equal(f.state.permissions,0);assert.match(f.$('status').textContent,/localhost/);}finally{f.close();}
});
test('late microphone permission after stop releases its tracks instead of starting capture',async()=>{
  let grant;const f=fixture({permission:stream=>new Promise(r=>{grant=()=>r(stream);})});try{await f.start();f.$('toggle').click();grant();await settle();assert.ok(f.state.stopped);assert.equal(f.w.BookVoiceChat.active,false);assert.equal(f.state.port,undefined);}finally{f.close();}
});
test('non-wake speech is local ASR only; wake question goes to AI then voice without echo capture',async()=>{
  let release;const f=fixture();try{
    await f.start();f.state.transcript='普通的旁白';f.say();await settle();assert.equal(f.state.asr,1);assert.equal(f.state.questions.length,0);
    f.state.transcript='祥祥，这是什么？';f.state.blockSpeech=new Promise(r=>release=r);f.say();await settle();
    assert.equal(f.state.questions[0].question,'这是什么？');assert.equal(f.state.spoken[0].text,'这是一段解释。');assert.equal(f.track.enabled,false);
    f.say();await settle();assert.equal(f.state.asr,2);assert.equal(f.$('indicator').hidden,false);
    f.$('indicator').click();assert.equal(f.state.spoken[0].signal.aborted,true);release();await settle();assert.equal(f.w.BookVoiceChat.active,false);
  }finally{f.close();}
});
test('standalone name arms only the next utterance',async()=>{
  const f=fixture();try{await f.start();f.state.transcript='小祥。';f.say();await settle();assert.equal(f.state.questions.length,0);assert.match(f.$('status').textContent,/10 秒/);f.state.transcript='为什么使用递归？';f.say();await settle();assert.equal(f.state.questions[0].question,'为什么使用递归？');}finally{f.close();}
});
test('blur cancels delayed ASR and prevents an AI request after the page loses focus',async()=>{
  let release;const f=fixture();try{await f.start();f.state.blockASR=new Promise(r=>release=r);f.say();await settle();f.w.dispatchEvent(new f.w.Event('blur'));assert.equal(f.w.BookVoiceChat.active,false);assert.ok(f.state.stopped);release();await settle();assert.equal(f.state.questions.length,0);}finally{f.close();}
});
test('another narration owner closes the microphone and cancels only the voice session',async()=>{
  let release;const f=fixture();try{await f.start();f.state.blockAI=new Promise(r=>release=r);f.say();await settle();f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:speech-owner',{detail:'article'}));assert.equal(f.state.questions[0].signal.aborted,true);release();await settle();assert.equal(f.state.spoken.length,0);}finally{f.close();}
});
