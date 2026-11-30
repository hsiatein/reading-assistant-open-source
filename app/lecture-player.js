/* Saved scripts use the same 服务器 sentence cache as article narration. */
(()=>{'use strict';
function sentences(text){
  const helper=window.BookAssistantSpeechText,result=[];
  for(const [paragraph,raw] of text.split(/\n\s*\n/).entries()){
    const clean=raw.replace(/^\s{0,3}#{1,6}\s+/gm,'').replace(/\*\*/g,'').trim();
    for(const range of helper.sentenceRanges(clean)){const display=clean.slice(range.start,range.end).trim(),speech=helper.speechText(display);if(speech)result.push({text:display,speech,paragraph});}
  }
  return result;
}
function create({container,onState,onSentence,onCache,onFallback=()=>{}}){
  const audio=document.createElement('audio');audio.id='ba-lecture-audio';audio.hidden=true;audio.preload='auto';container.append(audio);
  const synth=window.speechSynthesis,session='lecture-'+(crypto.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2));
  let id='',chunks=[],index=0,phase='idle',engine='sovits',rate=1,generation=0,sequence=0,controller=null,utterance=null,readyIndex=-1,seek=0,remote=false,lastSaved=0;
  const storageKey=()=> 'book-assistant:lecture:position:'+id;
  function save(){if(!id)return;try{localStorage.setItem(storageKey(),JSON.stringify({index,seconds:seek>0?seek:readyIndex===index?audio.currentTime:0}));}catch{}}
  let fallbackNotice='';
  function state(message){onState({phase,index,total:chunks.length,message:fallbackNotice+message});}
  function release(){controller?.abort();controller=null;if(remote){remote=false;fetch('/_assist/speech/release',{method:'POST',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify({session,sequence:++sequence}),keepalive:true}).catch(()=>{});}}
  function clearMedia(){audio.pause();audio.onended=audio.onerror=audio.onloadedmetadata=null;audio.removeAttribute('src');audio.load();readyIndex=-1;seek=0;if(utterance){utterance=null;synth?.cancel();}}
  function pause(){if(phase!=='playing')return;generation++;release();audio.pause();if(utterance){utterance=null;synth?.cancel();}phase='paused';save();state(engine==='sovits'?'已暂停，继续时从暂停处播放。':'已暂停，继续时从当前句开头播放。');}
  function fail(error){if(phase!=='playing')return;pause();state(error.name==='NotAllowedError'?'浏览器暂未允许播放，请点击继续讲课。':error.message||'播放暂时不可用，请重试。');}
  function fallback(error){if(error.name==='NotAllowedError'){fail(error);return;}generation++;release();clearMedia();engine='browser';fallbackNotice='GPT-SoVITS 不可用，已切换系统配音。';onFallback();playSentence();}
  const valid=token=>token===generation&&phase==='playing';
  async function request(path,signal,body){const r=await fetch('/_assist/speech/'+path,{signal,method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw Error(data.detail||'语音服务暂时不可用。');return data;}
  function wait(ms,signal){return new Promise(resolve=>{const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);resolve();};const timer=setTimeout(finish,ms);signal.addEventListener('abort',finish,{once:true});if(signal.aborted)finish();});}
  function next(token){if(!valid(token))return;save();index++;clearMedia();if(index>=chunks.length){generation++;release();phase='ended';save();onSentence(index);state('本节讲完了，可以重听或换一个小节。');window.BookCompanion?.trigger('lecture_end','本节讲稿已播放完毕',id);}else playSentence();}
  function bindAudio(token){audio.onended=()=>next(token);audio.onerror=()=>{if(valid(token))fallback(Error('音频加载失败'));};audio.onloadedmetadata=()=>{if(valid(token)&&seek>0){audio.currentTime=Math.min(seek,Math.max(0,audio.duration-.05));seek=0;}};if(audio.readyState>=1)audio.onloadedmetadata();audio.onplaying=()=>{if(valid(token))state('正在讲课');};audio.playbackRate=rate;}
  async function prepare(token){
    controller?.abort();controller=new AbortController();const signal=controller.signal;
    let texts=chunks.slice(index,index+4).map(s=>s.speech);const tooLong=texts.findIndex(t=>t.length>500);
    if(tooLong===0)throw Error('这一句超过语音服务长度限制，可切换浏览器音色后播放。');if(tooLong>0)texts=texts.slice(0,tooLong);
    remote=true;const result=await request('prepare',signal,{session,sequence:++sequence,texts});if(!valid(token))return;
    let item=result.items[0];const hit=item.state==='ready',deadline=Date.now()+360000;
    while(item.state!=='ready'){
      if(item.state==='error')throw Error(item.error);if(Date.now()>deadline)throw Error('语音生成等待超时，请检查电脑配音服务。');
      onCache('正在生成本句，后续句子已加入预取');await wait(450,signal);if(!valid(token)||signal.aborted)return;item=await request('jobs/'+item.key,signal);
    }
    if(!valid(token))return;
    if(readyIndex!==index){
      audio.src=item.url;readyIndex=index;bindAudio(token);await audio.play();
    }
    if(!valid(token))return;
    const prefetched=result.items.slice(1);onCache((hit?'本句命中缓存':'本句已缓存')+' · 正在准备后续 '+prefetched.length+' 句');
    while(prefetched.length&&valid(token)&&!signal.aborted){
      const items=await Promise.all(prefetched.map(p=>request('jobs/'+p.key,signal)));if(!valid(token))return;
      onCache((hit?'本句命中缓存':'本句已缓存')+' · 后续 '+items.filter(p=>p.state==='ready').length+' / '+items.length+' 句已缓存');
      if(items.every(p=>['ready','error'].includes(p.state)))return;await wait(1500,signal);
    }
  }
  function playSentence(){
    if(!chunks[index])return;const token=++generation;onSentence(index);save();
    if(engine==='browser'){
      const voice=window.BookAssistantSpeech?.options().voice;
      if(!synth||!window.SpeechSynthesisUtterance||!voice){fail(Error('请在朗读页签选择可用的中文浏览器音色，或使用 GPT-SoVITS。'));return;}
      const u=new SpeechSynthesisUtterance(chunks[index].speech);utterance=u;u.voice=voice;u.lang=voice.lang||'zh-CN';u.rate=rate;
      u.onstart=()=>{if(valid(token))state('正在讲课');};u.onend=()=>{if(valid(token)){utterance=null;next(token);}};u.onerror=e=>{if(valid(token))fail(Error('浏览器音色播放失败：'+(e.error||'请重试')));};
      onCache('浏览器音色');try{synth.speak(u);}catch(e){fail(e);}return;
    }
    state(readyIndex===index?'正在讲课':'正在准备本句配音…');
    if(readyIndex===index){bindAudio(token);audio.play().catch(e=>{if(valid(token))fallback(e);});}
    prepare(token).catch(e=>{if(valid(token)&&e.name!=='AbortError')fallback(e);});
  }
  function play(){if(!chunks.length||phase==='playing')return;document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:'lecture'}));if(index>=chunks.length){index=0;clearMedia();}phase='playing';playSentence();}
  function jump(to){const playing=phase==='playing';pause();generation++;release();clearMedia();index=Math.max(0,Math.min(to,chunks.length-1));phase='paused';onSentence(index);save();state('已定位到第 '+(index+1)+' 句');if(playing)play();}
  function load(key,text){pause();generation++;release();clearMedia();id=key;chunks=sentences(text);index=0;phase='idle';try{const saved=JSON.parse(localStorage.getItem(storageKey()));if(saved&&Number.isInteger(saved.index)){index=Math.max(0,Math.min(saved.index,chunks.length));seek=Math.max(0,Number(saved.seconds)||0);}}catch{}onSentence(index);state(chunks.length?'讲稿已就绪，点击开始讲课。':'生成讲稿后，点击开始讲课。');return chunks;}
  function configure(values){const resume=phase==='playing',changed=engine!==values.engine;if(changed){pause();clearMedia();fallbackNotice='';}engine=values.engine;rate=values.rate;audio.playbackRate=rate;if(changed&&resume)play();else if(engine==='browser'&&resume){pause();play();}}
  audio.ontimeupdate=()=>{if(Date.now()-lastSaved>1000){save();lastSaved=Date.now();}};
  document.addEventListener('book-assistant:speech-owner',e=>{if(e.detail!=='lecture')pause();});window.addEventListener('pagehide',()=>{pause();save();generation++;release();clearMedia();});
  return {load,play,pause,jump,configure,get current(){return index;},get phase(){return phase;}};
}
window.BookAssistantLecturePlayer={create,sentences};
})();
