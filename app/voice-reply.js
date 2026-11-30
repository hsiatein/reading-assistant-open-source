/* Voice answers share the existing sentence cache and next-three prefetch queue. */
(()=>{'use strict';
const abort=()=>new DOMException('已停止','AbortError');
const check=signal=>{if(signal.aborted)throw abort();};
function delay(ms,signal){return new Promise((resolve,reject)=>{check(signal);const stop=()=>{clearTimeout(timer);reject(abort());};const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);signal.addEventListener('abort',stop,{once:true});});}
function chunks(text){
  const plain=text.replace(/```[\s\S]*?```/g,'。代码请看讲解面板。').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/^[\s#>*-]+/gm,'').replace(/[*`]/g,'');
  const helper=window.BookAssistantSpeechText,clean=helper?.speechText(plain)||plain;
  const ranges=helper?.sentenceRanges(clean)||[{start:0,end:clean.length}];
  return ranges.flatMap(r=>{const s=clean.slice(r.start,r.end).trim();return s.length>500?['较长的公式或内容请看讲解面板。']:s?[s]:[];});
}
async function request(path,signal,body){
  check(signal);const response=await fetch('/_assist/speech/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},credentials:'same-origin',signal,body:body?JSON.stringify(body):undefined});
  const data=await response.json();if(!response.ok)throw Error(data.detail||'配音服务不可用');return data;
}
function playAudio(audio,url,signal){return new Promise((resolve,reject)=>{
  check(signal);let timer;
  const finish=error=>{clearTimeout(timer);signal.removeEventListener('abort',stop);audio.onended=audio.onerror=null;audio.pause();audio.removeAttribute('src');audio.load();error?reject(error):resolve();};
  const stop=()=>finish(abort());signal.addEventListener('abort',stop,{once:true});
  audio.onended=()=>finish();audio.onerror=()=>finish(Error('语音播放失败，可点击“重播回复”。'));
  timer=setTimeout(()=>finish(Error('语音播放超时，可点击“重播回复”。')),180000);
  audio.src=url;audio.play().catch(error=>finish(error.name==='NotAllowedError'?Error('浏览器阻止了自动播放，请点击“重播回复”。'):error));
});}
function speak(text,signal){return new Promise((resolve,reject)=>{
  check(signal);if(!window.speechSynthesis||!window.SpeechSynthesisUtterance){reject(Error('浏览器没有可用配音，请检查 GPT-SoVITS。'));return;}
  const speech=window.speechSynthesis,u=new SpeechSynthesisUtterance(text),options=window.BookAssistantSpeech?.options()||{};let timer;
  const finish=error=>{clearTimeout(timer);signal.removeEventListener('abort',stop);u.onend=u.onerror=null;error?reject(error):resolve();};
  const stop=()=>{finish(abort());speech.cancel();};signal.addEventListener('abort',stop,{once:true});
  u.voice=options.voice||speech.getVoices().find(v=>/^zh/.test(v.lang))||null;u.lang=u.voice?.lang||'zh-CN';u.rate=options.rate||1;
  u.onend=()=>finish();u.onerror=()=>finish(Error('浏览器配音失败，请点击“重播回复”重试。'));
  timer=setTimeout(()=>{finish(Error('浏览器配音超时。'));speech.cancel();},180000);
  try{speech.speak(u);}catch(error){finish(error);}
});}
async function play(text,signal,onState=()=>{}){
  const sentences=chunks(text);if(!sentences.length)return;
  const session='voice-'+(crypto.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2));let sequence=0,browser=false,remote=false;
  const audio=document.createElement('audio');audio.hidden=true;audio.id='ba-voice-reply-audio';document.body.append(audio);
  document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:'voice-chat'}));
  try{
    try{const status=await request('status',signal);browser=!status.ready&&!status.cache_available;}catch(error){check(signal);browser=true;}
    for(let i=0;i<sentences.length;i++){
      check(signal);let item;
      if(!browser){
        onState('准备祥子配音…');
        try{
          remote=true;const value=await request('prepare',signal,{session,sequence:++sequence,texts:sentences.slice(i,i+4)});item=value.items[0];const deadline=Date.now()+120000;
          while(item.state!=='ready'){
            if(item.state==='error')throw Error(item.error||'配音失败');if(Date.now()>deadline)throw Error('配音等待超时');
            await delay(450,signal);item=await request('jobs/'+item.key,signal);
          }
          if(!/^\/_assist\/speech\/audio\/[a-f0-9]{64}\.wav$/.test(item.url))throw Error('配音地址无效');
        }catch(error){check(signal);browser=true;}
      }
      onState((browser?'浏览器配音':'祥子正在回复')+' · '+(i+1)+' / '+sentences.length);
      if(browser)await speak(sentences[i],signal);else await playAudio(audio,item.url,signal);
    }
  }finally{
    audio.pause();audio.removeAttribute('src');audio.load();audio.remove();
    if(remote)void fetch('/_assist/speech/release',{method:'POST',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},credentials:'same-origin',keepalive:true,body:JSON.stringify({session,sequence})}).catch(()=>{});
  }
}
window.BookVoiceReply={play,chunks};
})();
