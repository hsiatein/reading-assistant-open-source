/* Explicit opt-in, foreground-only, half-duplex voice conversation. No recorded history. */
(()=>{'use strict';
function wakeQuestion(text){
  const clean=String(text||'').trim().replace(/^[“"「『]+/,'').replace(/^(?:你好|嘿|喂)[，,！!\s]*/, '');
  const match=clean.match(/^(祥祥|祥子|小祥)(?=$|[，,。！!？?：:、\s]|请|帮|讲|说|这|那|为|怎|什|能|可|给|我|解|再|你|把|用|第|继续|你好)([\s\S]*)$/)||clean.match(/^(祥)(?=$|[，,。！!？?：:、\s])([\s\S]*)$/);
  if(match)return match[2].replace(/^[，,。！!？?：:、\s]+|[”"」』]+$/g,'').trim();
  // Qwen can spell the nickname 祥祥 as 想想. Only accept a following explicit
  // question/request, never standalone 想想 or ordinary “我想想 / 想想再说”.
  const homophone=clean.match(/^想想[，,。！!？?：:、\s]*([\s\S]+)$/),question=homophone?.[1]||'';
  if(homophone&&(/^(?:请|帮我|给我|讲讲|解释|说说)/.test(question)||/^(?:这|那|为什么|怎么|如何|什么|能不能|可不可以)[\s\S]*(?:什么|为什么|怎么|如何|吗|呢|[？?])/.test(question)))return question;
  return null;
}
class WakeGate{
  constructor(){this.until=0;}
  reset(){this.until=0;}
  accept(text,now=Date.now()){
    const question=wakeQuestion(text);
    if(question!==null){this.until=question?0:now+10000;return {wake:true,question};}
    if(text.trim()&&now<this.until){this.until=0;return {wake:true,question:text.trim()};}
    return {wake:false,question:''};
  }
}
class Segmenter{
  constructor(rate){this.rate=rate;this.noise=.002;this.reset();}
  reset(){this.lead=[];this.parts=null;this.total=0;this.voiced=0;this.quiet=0;}
  push(frame){
    const seconds=frame.length/this.rate,rms=Math.sqrt(frame.reduce((sum,v)=>sum+v*v,0)/frame.length),voice=rms>Math.max(.009,this.noise*3);
    if(!this.parts){
      if(!voice){this.noise=.98*this.noise+.02*Math.min(rms,.006);this.lead.push(frame);if(this.lead.length>Math.ceil(.3/seconds))this.lead.shift();return null;}
      this.parts=this.lead;this.lead=[];this.total=this.parts.reduce((n,p)=>n+p.length,0)/this.rate;
    }
    this.parts.push(frame);this.total+=seconds;this.voiced+=voice?seconds:0;this.quiet=voice?0:this.quiet+seconds;
    if(this.quiet<.9&&this.total<25)return null;
    // A long utterance is rejected rather than sending an incomplete instruction.
    const result=this.total>=25?{tooLong:true}:this.voiced>=.24?{frames:this.parts}:null;this.reset();return result;
  }
}
function wav(frames,rate){
  const raw=new Float32Array(frames.reduce((n,p)=>n+p.length,0));let at=0;for(const p of frames){raw.set(p,at);at+=p.length;}
  const count=Math.floor(raw.length*16000/rate),buffer=new ArrayBuffer(44+count*2),view=new DataView(buffer);
  const ascii=(offset,s)=>{for(let i=0;i<s.length;i++)view.setUint8(offset+i,s.charCodeAt(i));};
  ascii(0,'RIFF');view.setUint32(4,36+count*2,true);ascii(8,'WAVEfmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,16000,true);view.setUint32(28,32000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);ascii(36,'data');view.setUint32(40,count*2,true);
  for(let i=0;i<count;i++){let sum=0,n=0;const end=Math.min(raw.length,Math.floor((i+1)*rate/16000));for(let j=Math.floor(i*rate/16000);j<end;j++){sum+=raw[j];n++;}const value=Math.max(-1,Math.min(1,sum/(n||1)));view.setInt16(44+i*2,value*(value<0?32768:32767),true);}
  return buffer;
}
if(typeof module==='object'&&module.exports){module.exports={wakeQuestion,WakeGate,Segmenter,wav};return;}
const $=name=>document.getElementById('ba-voice-'+name),button=$('toggle');if(!button)return;
let enabled=false,starting=false,busy=false,generation=0,stream=null,context=null,processor=null,mic=null,silent=null,segmenter=null,controller=null,lastReply='',followTimer=0;
const gate=new WakeGate(),indicator=$('indicator');
const state=text=>{$('status').textContent=text;indicator.textContent=text+' · 点击停止';};
const active=token=>enabled&&token===generation;
function render(){button.textContent=enabled||starting?'关闭语音对话':'开启语音对话';button.dataset.active=String(enabled||starting);button.setAttribute('aria-pressed',String(enabled||starting));indicator.hidden=!(enabled||starting);$('replay').hidden=!lastReply;}
function releaseMic(){
  if(processor){processor.port.onmessage=null;processor.disconnect();processor=null;}mic?.disconnect();mic=null;silent?.disconnect();silent=null;
  stream?.getTracks().forEach(track=>track.stop());stream=null;const old=context;context=null;if(old)void old.close().catch(()=>{});segmenter=null;
}
function stop(message='语音对话已关闭。'){
  enabled=starting=busy=false;generation++;controller?.abort();controller=null;clearTimeout(followTimer);gate.reset();releaseMic();render();state(message);
}
function listen(token){
  if(!active(token))return;busy=false;segmenter?.reset();stream?.getAudioTracks().forEach(track=>track.enabled=true);state('正在聆听 · 说“祥子，…”提问');
}
async function utterance(frames,token){
  if(!active(token)||busy)return;
  busy=true;stream?.getAudioTracks().forEach(track=>track.enabled=false);segmenter?.reset();clearTimeout(followTimer);
  const task=new AbortController();controller=task;const signal=task.signal;
  try{
    state('正在识别…');const response=await fetch('/_assist/voice/transcribe',{method:'POST',headers:{'Content-Type':'audio/wav','X-Book-Assistant':'1'},credentials:'same-origin',signal,body:wav(frames,context.sampleRate)});
    const data=await response.json();if(!response.ok)throw Error(data.detail||'语音识别失败');if(!active(token))return;
    const result=gate.accept(data.text||'');
    if(!result.wake){listen(token);return;}
    if(!result.question){listen(token);state('我在，请在 10 秒内说出问题。');followTimer=setTimeout(()=>{gate.reset();if(active(token)&&!busy)listen(token);},10000);return;}
    $('last').textContent='你说：'+result.question;state('AI 正在思考…');
    lastReply=await window.BookAssistantAI.askVoice(result.question,{signal});if(!active(token))return;render();
    await window.BookVoiceReply.play(lastReply,signal,state);if(!active(token))return;
    // Let speaker reverberation die away before receiving new microphone frames.
    await new Promise(resolve=>setTimeout(resolve,450));listen(token);
  }catch(error){if(active(token)&&error.name!=='AbortError'){stop(error.message+' 点击开启后可重试。');}}
  finally{if(controller===task)controller=null;}
}
async function start(){
  if(enabled||starting){stop();return;}
  if(busy)stop();
  if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia){state('麦克风需要 localhost 或 HTTPS 入口。请从本机入口打开这本书。');return;}
  if(!window.AudioContext||!window.AudioWorkletNode){state('当前浏览器不支持语音收音，请使用新版 Chrome 或 Edge。');return;}
  starting=true;const token=++generation;render();state('正在申请麦克风权限…');
  document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:'voice-chat'}));
  // Request only after the explicit click; late permission grants cannot revive a stopped session.
  let captured=null,ctx=null;
  try{
    ctx=new AudioContext();context=ctx;await ctx.resume();
    captured=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
    if(token!==generation){captured.getTracks().forEach(t=>t.stop());return;}
    stream=captured;const task=new AbortController();controller=task;
    state('正在连接本机 Qwen ASR…');
    const response=await fetch('/_assist/voice/status',{credentials:'same-origin',signal:task.signal}),data=await response.json();
    if(!response.ok||!data.ready)throw Error(data.detail||'语音识别尚未就绪');
    await ctx.audioWorklet.addModule('/_assist/assets/voice-capture-v1.js');if(token!==generation)return;
    segmenter=new Segmenter(ctx.sampleRate);mic=ctx.createMediaStreamSource(stream);processor=new AudioWorkletNode(ctx,'book-voice-capture');silent=ctx.createGain();silent.gain.value=0;mic.connect(processor);processor.connect(silent);silent.connect(ctx.destination);
    processor.port.onmessage=event=>{if(!active(token)||busy)return;const result=segmenter.push(event.data);if(result?.tooLong){stop('一次问题请控制在 25 秒内。点击开启后重试。');}else if(result?.frames)void utterance(result.frames,token);};
    stream.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{if(active(token))stop('麦克风已断开。');},{once:true}));
    controller=null;enabled=true;starting=false;render();listen(token);
  }catch(error){if(token===generation)stop(error.name==='NotAllowedError'?'麦克风权限未开启，请在浏览器地址栏允许使用麦克风。':error.message||'麦克风启动失败。');}
  finally{if(token!==generation){captured?.getTracks().forEach(t=>t.stop());if(ctx&&ctx.state!=='closed')void ctx.close().catch(()=>{});}}
}
button.onclick=start;indicator.onclick=()=>stop();
$('replay').onclick=async()=>{const text=lastReply;if(!text)return;stop();const token=generation,task=new AbortController();controller=task;busy=true;render();try{await window.BookVoiceReply.play(text,task.signal,state);if(token===generation)state('回复已播完。');}catch(error){if(token===generation&&error.name!=='AbortError')state(error.message);}finally{if(token===generation){busy=false;controller=null;}}};
document.addEventListener('book-assistant:speech-owner',event=>{if(event.detail!=='voice-chat'&&(enabled||starting||busy))stop('语音对话已暂停；正在播放其他音频。');});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(enabled||starting||busy))stop('已离开当前页面，麦克风已关闭。');});
window.addEventListener('blur',()=>{if(enabled||starting||busy)stop('窗口已失去焦点，麦克风已关闭。');});
window.addEventListener('pagehide',()=>stop());
window.BookVoiceChat={get active(){return enabled||starting||busy;},stop};
if(location.hash==='#ba-voice'){
 document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'ai'}}));
 button.focus({preventScroll:true});button.scrollIntoView({block:'nearest'});
}
if(!window.isSecureContext)state('使用本机 localhost 或 HTTPS 入口后可开启麦克风。');render();
})();
