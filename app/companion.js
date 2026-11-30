/* Event-driven encouragement: one foreground page, editable-safe, lower priority than narration. */
(()=>{'use strict';
const config=document.getElementById('book-assistant-context'),settingsRoot=document.getElementById('ba-companion-settings');
if((!config&&!settingsRoot)||window.BookCompanion)return;
const settingsOnly=!config,cfg=config?JSON.parse(config.textContent):{book:'',chapter:'index.html'},$=name=>document.getElementById('ba-companion-'+name);
const uid=()=>crypto.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2);
const headers={'Content-Type':'application/json','X-Book-Assistant':'1'};
const priorities={reading:0,note:1,ai:1,code:1,read_end:2,lecture_end:2,section:3,exercise_submit:3,exercise_correct:4,achievement:5};
const storageKey='book-assistant:companion:settings-changed';
const audio=document.createElement('audio');audio.hidden=true;audio.preload='auto';audio.id='ba-companion-audio';document.body.append(audio);
let prefs=null,labels={},pending=null,current=null,requesting=false,generation=0,utterance=null,voiceTimer=0;
let suspended=false,lastTick=performance.now(),readingSeconds=0,readingSerial=0,lastActivity=0,interacted=false,nextAttempt=0;
let version=0,saved=0,saving=false,fetching=null,saveTimer=0,refreshTime=0;
const seen=new Set();
const focused=()=>!suspended&&window.BookAssistantHost?.active!==false&&document.visibilityState==='visible'&&document.hasFocus();
const editing=()=>!!document.activeElement?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),.cm-editor,.monaco-editor,[role="textbox"]');
const narration=()=>document.getElementById('ba-feature-read')?.dataset.state==='playing'||document.getElementById('ba-feature-lecture')?.dataset.state==='playing'||!!document.querySelector('video:not([hidden])')&&[...document.querySelectorAll('video')].some(v=>!v.paused&&!v.ended);
const eligible=(preview=false)=>focused()&&!window.BookVoiceChat?.active&&!window.BookWelcome?.active&&!narration()&&(!editing()||preview)&&!window.speechSynthesis?.speaking;
const status=text=>{if($('status'))$('status').textContent=text;};
const previewDisabled=value=>{if($('preview'))$('preview').disabled=value;};
const api=async(path,body,keepalive=false)=>{
  const r=await fetch('/_assist/companion/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:headers,
    credentials:'same-origin',cache:'no-store',keepalive,body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json();if(!r.ok)throw Error(typeof data.detail==='string'?data.detail:'陪读服务暂时不可用');return data;
};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const allowed=kind=>prefs?.enabled&&prefs.sound&&prefs.volume>0&&prefs.triggers[kind];
function section(){
  const headings=[...document.querySelectorAll('main h1,main h2,main h3,main h4')].filter(n=>!n.closest('[data-read-aloud="ignore"],.ba-discussion,.ba-notebook'));
  return (headings.filter(n=>n.getBoundingClientRect().top<innerHeight*.45).at(-1)?.textContent||document.title).trim().slice(0,180);
}
function body(kind,detail,eventId){return {kind,event_id:String(eventId||uid()).slice(0,180),book:cfg.book,chapter:cfg.chapter,section:section(),detail:String(detail||'').slice(0,180)};}
function trigger(kind,detail='',eventId=''){
  if(settingsOnly||!(kind in priorities)||!allowed(kind)||!focused())return;
  const identity=kind+':'+eventId;if(eventId&&seen.has(identity))return;
  if(eventId){seen.add(identity);if(seen.size>160)seen.delete(seen.values().next().value);}
  if(current||requesting||Date.now()<nextAttempt)return;
  if(!pending||priorities[kind]>=priorities[pending.body.kind])pending={body:body(kind,detail,eventId),expires:Date.now()+90000};
  void pump();
}
function stopVoice(){
  audio.pause();audio.onended=audio.onerror=null;audio.removeAttribute('src');audio.load();
  if(utterance){const previous=utterance;utterance=null;previous.onend=previous.onerror=null;window.speechSynthesis?.cancel();}
}
function finish(){
  generation++;stopVoice();clearTimeout(voiceTimer);
  if(current?.id)void api('notices/'+current.id+'/cancel',{},true).catch(()=>{});
  current=null;previewDisabled(saving||!prefs);
}
function renderSettings(){
  if(!prefs||!settingsRoot)return;
  $('enabled').checked=prefs.enabled;$('sound').checked=prefs.sound;$('volume').value=prefs.volume;$('volume-value').textContent=prefs.volume+'%';
  $('frequency').value=prefs.frequency;$('style').value=prefs.style;
  $('triggers').replaceChildren();
  for(const [kind,label] of Object.entries(labels)){
    const item=document.createElement('label'),box=document.createElement('input'),text=document.createElement('span');
    box.type='checkbox';box.checked=prefs.triggers[kind];box.dataset.trigger=kind;box.addEventListener('change',()=>change(()=>{prefs.triggers[kind]=box.checked;}));
    text.textContent=label;item.append(box,text);$('triggers').append(item);
  }
  $('fields').disabled=false;previewDisabled(!!current||saving);
  settingsRoot?.classList.toggle('is-disabled',!prefs.enabled);
}
function applyRestrictions(){
  if(pending&&!allowed(pending.body.kind))pending=null;
  if(current&&!current.preview&&!allowed(current.kind))finish();
  if(!prefs.sound||!prefs.volume){if(current||requesting)finish();}else audio.volume=prefs.volume/100;
  settingsRoot?.classList.toggle('is-disabled',!prefs.enabled);
}
function change(edit){
  edit();version++;applyRestrictions();clearTimeout(saveTimer);status('正在保存陪读设置…');
  saveTimer=setTimeout(()=>void saveSettings(),200);
}
async function saveSettings(keepalive=false){
  if(saving)return;saving=true;previewDisabled(true);
  try{
    while(saved<version){const at=version,copy=JSON.parse(JSON.stringify(prefs));await api('settings',copy,keepalive);saved=at;}
    status('已保存，所有书籍共用。');try{localStorage.setItem(storageKey,String(Date.now()));}catch{}
  }catch{status('设置暂未同步；当前页面已生效，连接恢复后重试。');}
  finally{saving=false;previewDisabled(!!current);}
}
async function loadSettings(){
  if(fetching||saving||saved<version)return;
  fetching=(async()=>{
    const at=version;
    refreshTime=Date.now();
    try{const data=await api('settings');if(at!==version)return;prefs=data.settings;labels=data.triggers;renderSettings();applyRestrictions();status('已连接 · '+data.model+' · 语音优先使用 GPT-SoVITS');}
    catch{if(!prefs)status('陪读设置暂时无法读取，稍后自动重试。');}
  })();try{await fetching;}finally{fetching=null;}
}
function voiceStatus(item,text){if(item.preview)status(text);}
function browserVoice(item,token){
  if(token!==generation||!eligible(item.preview)||!prefs.sound||!prefs.volume)return;
  const synth=window.speechSynthesis;if(!synth||!window.SpeechSynthesisUtterance){voiceStatus(item,'此浏览器没有可用的语音。');finish();return;}
  const selected=window.BookAssistantSpeech?.options().voice;
  const voice=selected||synth.getVoices().find(v=>/^zh(?:-|_)/i.test(v.lang)&&v.localService)||synth.getVoices().find(v=>/^zh(?:-|_)/i.test(v.lang));
  if(!voice){voiceStatus(item,'未发现中文浏览器音色。');finish();return;}
  const u=new SpeechSynthesisUtterance(item.text);utterance=u;u.voice=voice;u.lang=voice.lang;u.volume=prefs.volume/100;u.rate=1;
  u.onend=()=>{if(token===generation){utterance=null;voiceStatus(item,'浏览器音色 · 已播完');finish();}};
  u.onerror=()=>{if(token===generation){utterance=null;voiceStatus(item,'浏览器未能播放语音，请重新试听。');finish();}};
  voiceStatus(item,'浏览器音色');try{synth.speak(u);}catch{utterance=null;voiceStatus(item,'浏览器未能播放语音，请重新试听。');finish();}
}
async function speak(item,token){
  if(!eligible(item.preview)||(!item.preview&&!allowed(item.kind))||!prefs.sound||!prefs.volume)return;
  stopVoice();clearTimeout(voiceTimer);voiceTimer=setTimeout(finish,65000);
  const valid=()=>token===generation&&current===item&&focused()&&Date.now()<item.expires_at*1000&&prefs.sound&&prefs.volume&&(item.preview||allowed(item.kind));
  if(!interacted){finish();return;}
  voiceStatus(item,'正在准备祥子的声音…');
  try{
    let entry;
    if(item.audio)entry=item.audio;
    else{const response=await api('notices/'+item.id+'/audio',{});entry=response.items[0];}
    const deadline=Date.now()+45000;
    while(entry.state!=='ready'){
      if(!valid())return;
      if(entry.state==='error'||Date.now()>deadline)throw Error('Voice unavailable');
      await wait(600);if(!valid())return;
      const r=await fetch('/_assist/speech/jobs/'+entry.key,{credentials:'same-origin'});if(!r.ok)throw Error('Voice unavailable');entry=await r.json();
    }
    item.audio=entry;
    if(!valid())return;
    while(!eligible(item.preview)&&valid()&&Date.now()<deadline)await wait(600);
    if(!valid()||!eligible(item.preview))return;
    audio.src=entry.url;audio.volume=prefs.volume/100;
    audio.onended=()=>{if(token===generation){voiceStatus(item,'祥子 · 已播完');finish();}};
    audio.onerror=()=>{if(valid())browserVoice(item,token);};
    await audio.play();if(valid())voiceStatus(item,'祥子 · '+(entry.cache_hit?'声音已缓存':'配音已就绪'));
  }catch(error){
    if(!valid())return;
    if(error.name==='NotAllowedError'){voiceStatus(item,'浏览器阻止了声音，请重新点击“试听一句”。');finish();return;}
    browserVoice(item,token);
  }
}
async function requestNotice(data,preview=false){
  requesting=true;const token=++generation;
  try{
    let item=await api(preview?'preview':'event',data);
    if(token!==generation||!focused()){if(item.id)void api('notices/'+item.id+'/cancel',{},true).catch(()=>{});return;}
    if(item.state==='skipped'){nextAttempt=Date.now()+(preview?0:15000);if(preview)status(item.reason==='busy'?'AI 正忙，请稍后试听。':'请稍等几秒再试听。');return;}
    current=item;previewDisabled(true);nextAttempt=Date.now()+15000;
    while(item.state==='pending'){
      await wait(700);if(token!==generation||!focused())return;
      item=await api('notices/'+item.id);if(token!==generation)return;current=item;
    }
    if(item.state!=='ready'){finish();return;}
    while(token===generation&&focused()&&!eligible(preview)&&Date.now()<item.expires_at*1000)await wait(600);
    if(token!==generation)return;
    if(!focused()||Date.now()>=item.expires_at*1000||!eligible(preview)||(!preview&&!allowed(item.kind))){finish();return;}
    if(preview)status(item.source==='preset'?'AI 暂不可用，正在试听预置台词。':'试听台词已就绪。');
    if(prefs.sound&&prefs.volume)void speak(item,token);else finish();
  }catch{if(token===generation){finish();if(preview)status('陪读暂时不可用，请稍后再试。');}}
  finally{requesting=false;previewDisabled(!!current||saving||!prefs);}
}
async function pump(){
  if(!pending||current||requesting||!prefs||!interacted||Date.now()<nextAttempt||!eligible())return;
  const candidate=pending;pending=null;
  if(candidate.expires<Date.now()||!allowed(candidate.body.kind))return;
  await requestNotice(candidate.body);
}
function tick(){
  const now=performance.now(),elapsed=(now-lastTick)/1000;lastTick=now;
  if(!settingsOnly&&prefs&&focused()&&!editing()&&elapsed>0&&elapsed<=3){
    readingSeconds+=elapsed;
    if(readingSeconds>=180){readingSeconds=0;trigger('reading','正在安静地阅读本节',uid()+'-'+(++readingSerial));}
  }
  if(current&&!current.preview&&!allowed(current.kind))finish();
  if(!focused()){pending=null;if(current||requesting)finish();return;}
  // A fresh edit or a higher-priority voice immediately ends our audio only.
  if((editing()||narration())&&(!audio.paused||utterance))finish();
  if(Date.now()-refreshTime>30000&&!settingsRoot?.contains(document.activeElement))void loadSettings();
  if(saved<version&&!saving)void saveSettings();
  if(Date.now()-lastActivity>1800)void pump();
}
window.BookCompanion={trigger};
document.addEventListener('book-assistant:profile-changed',()=>{pending=null;if(current||requesting)finish();});
if(settingsRoot){
$('enabled').onchange=()=>change(()=>{prefs.enabled=$('enabled').checked;});
$('sound').onchange=()=>change(()=>{prefs.sound=$('sound').checked;});
$('frequency').onchange=()=>change(()=>{prefs.frequency=$('frequency').value;});
$('style').onchange=()=>change(()=>{prefs.style=$('style').value;});
$('volume').oninput=()=>{if(!prefs)return;$('volume-value').textContent=$('volume').value+'%';change(()=>{prefs.volume=+$('volume').value;});};
$('preview').onclick=async()=>{interacted=true;if(!prefs)return;if(!prefs.sound||!prefs.volume){status('请先开启语音播报并调高音量。');return;}await saveSettings();if(saved<version)return;finish();status(narration()?'正在朗读或讲课，试听会等待声音空闲。':'正在请 Luna 写一句陪读台词…');void requestNotice(body('reading','正在阅读本节',uid()),true);};
}
for(const type of ['pointerdown','keydown'])document.addEventListener(type,()=>{interacted=true;lastActivity=Date.now();},{capture:true,passive:true});
document.addEventListener('input',()=>{lastActivity=Date.now();if(current&&!current.preview&&(!audio.paused||utterance))finish();},true);
document.addEventListener('book-assistant:speech-owner',()=>{if(current&&(!audio.paused||utterance))finish();});
document.addEventListener('book-assistant:feature',e=>{if(e.detail?.feature==='settings'&&e.detail.open)void loadSettings();});
addEventListener('blur',()=>{pending=null;if(current||requesting)finish();});
document.addEventListener('visibilitychange',()=>{if(!focused()){pending=null;if(current||requesting)finish();}});
addEventListener('pagehide',()=>{suspended=true;pending=null;finish();if(saved<version)void saveSettings(true);});
addEventListener('pageshow',()=>{suspended=false;lastTick=performance.now();void loadSettings();});
addEventListener('storage',e=>{if(e.key===storageKey)void loadSettings();if(e.key==='book-assistant:profile-changed'){pending=null;if(current||requesting)finish();}});
setInterval(tick,1000);void loadSettings();
})();
