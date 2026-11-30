/* A fresh welcome on every library/book load. No session/day/cooldown deduplication. */
(()=>{'use strict';
if(window.BookWelcome)return;
const key='book-assistant:welcome:v1',ids=['reading','sections','days','notes','submitted','correct'];
const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
const headers={'Content-Type':'application/json','X-Book-Assistant':'1'};
const settingsOnly=document.body.hasAttribute('data-ba-welcome-settings-only');
let previewRequested=false;
let prefs={enabled:true,sound:true},data=null,card=null,audio=null,utterance=null,entry=null,loading=null;
let opened=false,suspended=false,closed=false,preparing=false,playing=false,blocked=false,spoken=false,token=0,timer=0,poll=0,expires=0,session='',request=null;
function readPrefs(){try{const saved=JSON.parse(localStorage.getItem(key)||'null');if(saved&&typeof saved.enabled==='boolean'&&typeof saved.sound==='boolean')prefs=saved;}catch{}}
readPrefs();
const focused=()=>!suspended&&document.visibilityState==='visible'&&document.hasFocus();
const editing=()=>!!document.activeElement?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),.cm-editor,.monaco-editor,[role="textbox"]');
const busy=()=>document.getElementById('ba-feature-read')?.dataset.state==='playing'||document.getElementById('ba-feature-lecture')?.dataset.state==='playing'||[...document.querySelectorAll('audio,video')].some(n=>n!==audio&&!n.paused&&!n.ended)||!!window.speechSynthesis?.speaking&&!utterance;
const eligible=()=>focused()&&!editing()&&!busy();
function active(value){window.BookWelcome.active=value;document.dispatchEvent(new CustomEvent('book-assistant:welcome',{detail:{active:value}}));}
function phrase(level){return '欢迎回来，尊贵的'+level+'级用户'+(typeof data?.username==='string'?data.username:'')+'大人。';}
function release(){if(entry?.state!=='ready')entry=null;if(!session)return;const id=session;session='';void fetch('/_assist/speech/release',{method:'POST',headers,credentials:'same-origin',keepalive:true,body:JSON.stringify({session:id,sequence:1})}).catch(()=>{});}
function stopVoice(){
 if(request){request.abort();request=null;}
 if(audio){audio.pause();audio.onended=audio.onerror=null;audio.removeAttribute('src');audio.load();}
 if(utterance){utterance.onend=utterance.onerror=null;utterance=null;window.speechSynthesis?.cancel();}
 playing=false;
}
function arm(){clearTimeout(timer);if(card&&focused())timer=setTimeout(hideCard,Math.max(0,expires-Date.now()));}
function hideCard(){
 if(!card)return;
 closed=true;previewRequested=false;clearTimeout(timer);card.remove();card=null;
 // Keep the voice and its ownership until it finishes; a late, unstarted voice is cancelled.
 if(!playing)dismiss();
}
function dismiss(){closed=true;previewRequested=false;token++;clearTimeout(timer);clearTimeout(poll);preparing=false;blocked=false;stopVoice();release();card?.remove();card=null;active(false);}
function updateBadges(value=data){if(!value)return;for(const node of document.querySelectorAll('[data-ba-user-level]')){node.textContent='Lv.'+value.user_level;node.title='用户等级 = 所有成就等级之和';node.setAttribute('aria-label','用户等级 '+value.user_level+'，查看成就');}}
function validData(value){return value&&Number.isSafeInteger(value.user_level)&&value.user_level>=0&&Array.isArray(value.series)&&value.series.length===ids.length&&new Set(value.series.map(s=>s.id)).size===ids.length&&value.series.every(s=>ids.includes(s.id)&&Number.isSafeInteger(s.level)&&s.level>=0&&typeof s.name==='string')&&value.user_level===value.series.reduce((sum,s)=>sum+s.level,0);}
function syncSettings(){const enabled=document.getElementById('ba-welcome-enabled'),sound=document.getElementById('ba-welcome-sound');if(enabled)enabled.checked=prefs.enabled;if(sound)sound.checked=prefs.sound;}
function savePrefs(){try{localStorage.setItem(key,JSON.stringify(prefs));}catch{}syncSettings();if(!prefs.enabled)dismiss();else if(!prefs.sound){token++;preparing=false;clearTimeout(poll);stopVoice();release();active(!!card);arm();}}
function draw(){
 if(!card||!data)return;
 card.querySelector('.ba-welcome-number').textContent=data.user_level;
 card.querySelector('h2').textContent=phrase(data.user_level);
 const medals=card.querySelector('.ba-welcome-medals');medals.replaceChildren();
 for(const [i,s] of data.series.entries()){const item=el('div','ba-welcome-medal'+(s.level?'':' is-unearned'));item.style.setProperty('--medal-index',i);item.setAttribute('aria-label',s.name+'，等级 '+s.level);const image=el('div');image.setAttribute('aria-hidden','true');image.innerHTML=window.BookMedals.render(s.id,s.level);item.append(image,el('span','',s.name+' · '+s.level));medals.append(item);}
 syncSettings();
}
function show(){
 if(opened||closed||(!prefs.enabled&&!previewRequested)||(settingsOnly&&!previewRequested)||!data||!window.BookMedals||!focused())return;
 opened=true;active(true);expires=Date.now()+7000;
 card=el('aside','ba-welcome');card.dataset.readAloud='ignore';card.setAttribute('aria-label','用户等级与成就欢迎展示');
 const close=el('button','ba-welcome-close','×');close.type='button';close.setAttribute('aria-label','关闭欢迎展示');close.onclick=hideCard;
 const title=el('div');title.setAttribute('role','status');title.setAttribute('aria-live','polite');
 const level=el('div','ba-welcome-level');level.append(el('small','','LEVEL'),el('span','ba-welcome-number'));
 title.append(el('p','ba-welcome-kicker','WELCOME BACK / 你的每一步，都在这里'),level,el('h2'));
 card.append(close,title,el('div','ba-welcome-medals'));
 document.body.append(card);draw();
 arm();if(prefs.sound)void speak();
}
function done(){playing=false;spoken=true;blocked=false;utterance=null;release();active(!!card);arm();}
async function voiceRequest(url,options={}){const controller=new AbortController();request=controller;const timeout=setTimeout(()=>controller.abort(),35000);try{return await fetch(url,{...options,credentials:'same-origin',signal:controller.signal});}finally{clearTimeout(timeout);if(request===controller)request=null;}}
function browserVoice(at,continuing=false){
 if(at!==token)return;
 if((!card&&!continuing)||!prefs.sound||!eligible()){done();return;}
 const synth=window.speechSynthesis;
 if(!synth||!window.SpeechSynthesisUtterance){done();return;}
 const chosen=window.BookAssistantSpeech?.options().voice;
 const voice=chosen&&/^zh[-_]/i.test(chosen.lang)?chosen:synth.getVoices().find(v=>/^zh[-_]/i.test(v.lang)&&v.localService)||synth.getVoices().find(v=>/^zh[-_]/i.test(v.lang));
 if(!voice){done();return;}
 const u=new SpeechSynthesisUtterance(phrase(data.user_level));utterance=u;u.voice=voice;u.lang=voice.lang;u.volume=.65;u.rate=1;
 u.onend=()=>{if(at===token)done();};u.onerror=()=>{if(at===token)done();};
 document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:'welcome'}));playing=true;
 try{synth.speak(u);arm();}catch{u.onerror();}
}
async function speak(manual=false){
 if(!card||!prefs.sound||preparing||playing||(!manual&&spoken)||!focused())return;
 if(!eligible()){clearTimeout(poll);poll=setTimeout(()=>{if(card&&Date.now()<expires)void speak(manual);},600);return;}
 const at=++token;preparing=true;blocked=false;stopVoice();
 const valid=()=>at===token&&(!!card||playing)&&prefs.sound&&focused();
 try{
  if(!entry){
   
   session='welcome-'+Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
   const response=await voiceRequest('/_assist/achievements/welcome/audio',{method:'POST',headers,body:JSON.stringify({session})});
   if(!response.ok)throw Error('Voice unavailable');const value=await response.json();if(!valid())return;
   if(!validData(value))throw Error('Invalid level');data=value;updateBadges();draw();entry=value.items?.[0];
  }
  const deadline=Date.now()+35000;
  while(entry?.state!=='ready'){
   if(!entry||entry.state==='error'||Date.now()>deadline)throw Error('Voice unavailable');
   await new Promise(resolve=>setTimeout(resolve,650));if(!valid())return;
   if(!/^[a-f0-9]{64}$/.test(entry.key))throw Error('Invalid voice job');
   const response=await voiceRequest('/_assist/speech/jobs/'+entry.key);if(!response.ok)throw Error('Voice unavailable');const item=await response.json();if(!valid())return;entry=item;
  }
  if(!valid())return;
  if(!eligible()){blocked=true;arm();return;}
  if(!/^\/_assist\/speech\/audio\/[a-f0-9]{64}\.wav$/.test(entry.url))throw Error('Invalid voice URL');
  audio=audio||el('audio');audio.hidden=true;audio.id='ba-welcome-audio';audio.dataset.readAloud='ignore';if(!audio.isConnected)document.body.append(audio);audio.src=entry.url;audio.volume=.65;
  audio.onended=()=>{if(valid())done();};audio.onerror=()=>{if(valid()){const continuing=playing;stopVoice();entry=null;browserVoice(at,continuing);}};
  document.dispatchEvent(new CustomEvent('book-assistant:speech-owner',{detail:'welcome'}));
  playing=true;await audio.play();if(valid()){spoken=true;arm();}
 }catch(error){
  if(!valid())return;
  const continuing=playing;playing=false;
  if(error.name==='NotAllowedError'){blocked=true;release();active(!!card);arm();}
  else{entry=null;release();browserVoice(at,continuing);}
 }finally{if(at===token)preparing=false;}
}
async function load(){
 if(loading)return loading;
 loading=(async()=>{try{const response=await fetch('/_assist/achievements/progress',{credentials:'same-origin',cache:'no-store'});if(!response.ok)throw Error();const value=await response.json();if(!validData(value))throw Error();data=value;updateBadges();show();if(!prefs.enabled&&!previewRequested)active(false);}catch{active(false);}finally{loading=null;}})();return loading;
}
function visibility(){
 if(settingsOnly&&!previewRequested&&!playing&&!preparing)return;
 if(!focused()){clearTimeout(timer);clearTimeout(poll);token++;preparing=false;stopVoice();release();active(!!card);if(entry?.state!=='ready')entry=null;if(card)card.hidden=true;return;}
 if(card){if(Date.now()>=expires){hideCard();return;}card.hidden=false;arm();if(!spoken&&prefs.sound)void speak();}else if(!opened&&!closed){if(data)show();else void load();}
}
window.BookWelcome={active:prefs.enabled&&!settingsOnly,show(){dismiss();closed=false;opened=false;entry=null;spoken=false;previewRequested=true;active(true);void load();}};
for(const [name,setting] of [['enabled','enabled'],['sound','sound']]){const node=document.getElementById('ba-welcome-'+name);if(node)node.onchange=()=>{prefs[setting]=node.checked;savePrefs();};}
document.getElementById('ba-welcome-preview')?.addEventListener('click',()=>window.BookWelcome.show());syncSettings();
document.addEventListener('book-assistant:achievement-progress',e=>{if(validData(e.detail))updateBadges(e.detail);});
document.addEventListener('book-assistant:profile-changed',()=>{dismiss();entry=null;data=null;});
document.addEventListener('book-assistant:speech-owner',e=>{if(e.detail!=='welcome'&&(card||playing||preparing)){token++;clearTimeout(poll);preparing=false;spoken=true;blocked=false;stopVoice();release();active(!!card);if(entry?.state!=='ready')entry=null;arm();}});
for(const name of ['pointerdown','click','contextmenu'])document.addEventListener(name,hideCard,{capture:true,passive:true});
document.addEventListener('keydown',e=>{if(card&&e.key==='Escape')hideCard();});
document.addEventListener('input',()=>{if(playing||preparing){token++;preparing=false;spoken=true;stopVoice();release();active(!!card);arm();}},true);
addEventListener('focus',visibility);addEventListener('blur',visibility);document.addEventListener('visibilitychange',visibility);
addEventListener('pagehide',()=>{suspended=true;dismiss();});addEventListener('pageshow',e=>{suspended=false;if(e.persisted&&!settingsOnly){opened=false;closed=false;spoken=false;entry=null;active(prefs.enabled);void load();}});
addEventListener('storage',e=>{if(e.key==='book-assistant:profile-changed'){dismiss();entry=null;data=null;}if(e.key===key){readPrefs();syncSettings();if(!prefs.enabled)dismiss();else if(!prefs.sound){token++;preparing=false;stopVoice();release();active(!!card);arm();}}});
void load();
})();
