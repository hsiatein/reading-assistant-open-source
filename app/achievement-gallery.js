(()=>{'use strict';
const $=id=>document.getElementById(id),el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
let data=null,loading=false,current=null,previewLevel=0,sound=true,audioContext=null,previousFocus=null;
try{sound=localStorage.getItem('book-assistant:achievement-sound')!=='off';}catch{}
function soundUI(){$('sound').textContent=sound?'音效开启 ♫':'音效关闭';$('sound').setAttribute('aria-pressed',String(sound));}
async function chime(){
 if(!sound)return;
 try{
  const Context=window.AudioContext||window.webkitAudioContext;if(!Context)return;
  audioContext=audioContext||new Context();await audioContext.resume();
  if(!sound)return;
  const start=audioContext.currentTime;
  for(const [i,hz] of [392,523.25,659.25,783.99,1046.5].entries()){
   const oscillator=audioContext.createOscillator(),gain=audioContext.createGain();oscillator.type='sine';oscillator.frequency.value=hz;
   const t=start+i*.105;gain.gain.setValueAtTime(0,t);gain.gain.linearRampToValueAtTime(.035,t+.018);gain.gain.exponentialRampToValueAtTime(.0001,t+.95);
   oscillator.connect(gain);gain.connect(audioContext.destination);oscillator.start(t);oscillator.stop(t+1);
   oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
  }
 }catch{/* Audio support is optional; medals remain usable. */}
}
$('sound').addEventListener('click',()=>{sound=!sound;try{localStorage.setItem('book-assistant:achievement-sound',sound?'on':'off');}catch{}soundUI();if(sound)void chime();else if(audioContext)void audioContext.suspend();});soundUI();
addEventListener('storage',e=>{if(e.key!=='book-assistant:achievement-sound')return;try{sound=localStorage.getItem(e.key)!=='off';}catch{}soundUI();if(!sound&&audioContext)void audioContext.suspend();});
const count=n=>Number(n).toLocaleString('zh-CN',{maximumFractionDigits:2});
const value=s=>s.id==='reading'?(s.value/3600).toFixed(1):count(s.value);
const target=(s,n)=>s.id==='reading'?count(n/3600)+' 小时':count(n)+' '+s.unit;
const rarityCap=window.BookMedals.rarities.at(-1).level;
$('rarity-scale').replaceChildren(...window.BookMedals.rarities.map(r=>{
 const item=el('li');item.style.setProperty('--rarity',r.dark);
 if(r.prismatic){item.className='prismatic';item.style.setProperty('--rarity-spectrum','linear-gradient(110deg,#9c6a1a,#e0a83a 35%,#2d3f96 65%,#b07d22)');}
 item.append(el('span','',r.name),el('small','','Lv.'+r.level));return item;
}));
function show(s,level=s.level,opening=true){
 current=s;previewLevel=level;const earned=level<=s.level&&level>0;
 $('show-caption').textContent=earned?'YOUR ACHIEVEMENT / 已获得':level?'NEXT CHAPTER / 未获得 · 外观预览':'A BEGINNING / 尚未点亮';
 $('show-title').textContent=s.name+' · Lv.'+level;
 $('show-medal').innerHTML=window.BookMedals.render(s.id,level);
 $('show-material').textContent=window.BookMedals.material(level);
 $('show-description').textContent=level?'累计 '+target(s,level*s.step)+(earned?'，这份成长属于你。':' 时解锁。'):'从下一次学习开始，留下第一道刻度。';
 if(level>=rarityCap)$('show-description').textContent+=' 最高稀有度配色固定，等级继续增长。';
 $('show-earned').disabled=level===s.level;
 $('show-next').textContent='预览 Lv.'+(level+1)+' →';
 const stage=$('show-medal').closest('.show-stage');stage.classList.remove('reveal');void stage.offsetWidth;stage.classList.add('reveal');
 if(opening){previousFocus=document.activeElement;$('showcase').showModal();}
 void chime();
}
$('show-close').addEventListener('click',()=>$('showcase').close());
$('showcase').addEventListener('click',e=>{if(e.target===$('showcase')){const r=$('showcase').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)$('showcase').close();}});
$('showcase').addEventListener('close',()=>{previousFocus?.focus();if(audioContext)void audioContext.suspend();});
$('show-earned').addEventListener('click',()=>show(current,current.level,false));
$('show-next').addEventListener('click',()=>show(current,previewLevel+1,false));
function card(s,index){
 const article=el('article','medal-card'),top=el('div','card-top');top.append(el('span','','NO. '+String(index+1).padStart(2,'0')),el('b','',window.BookMedals.material(s.level)));article.append(top);
 const medal=el('button','medal-button');medal.type='button';medal.setAttribute('aria-label','展示'+s.name+'勋章，等级 '+s.level);medal.innerHTML=window.BookMedals.render(s.id,s.level);medal.addEventListener('click',()=>show(s));article.append(medal,el('h3','',s.name),el('p','subtitle',s.subtitle));
 const numbers=el('div','progress-heading');numbers.append(el('strong','',value(s)+' '+s.unit),el('small','','LV '+s.level+' → '+(s.level+1)));
 const progress=el('progress');progress.max=1;progress.value=s.fraction;progress.setAttribute('aria-label',s.name+'距离下一级的进度');
 article.append(numbers,progress,el('p','progress-label','下一级 · 累计 '+target(s,s.next_target)));
 const actions=el('div','card-actions'),display=el('button','','展示勋章 ✦'),preview=el('button','preview','预览下一阶 ↗');display.type=preview.type='button';display.addEventListener('click',()=>show(s));preview.addEventListener('click',()=>show(s,s.level+1));actions.append(display,preview);article.append(actions);
 const details=el('details');details.append(el('summary','','计数规则'),el('p','',s.rule));
 if(s.baseline){const link=el('a','','查看 1 单元的基准原文 ↗');link.href='/b/'+encodeURIComponent(s.baseline.book)+'/'+s.baseline.chapter.split('/').map(encodeURIComponent).join('/')+'#'+encodeURIComponent(s.baseline.start);link.target='_blank';link.rel='noopener';details.append(link);}
 article.append(details);return article;
}
function render(){
 const series=data.series;
 $('total-level').textContent='Lv.'+count(data.user_level);
 const hours=series.find(s=>s.id==='reading').value/3600;$('total-reading').replaceChildren(document.createTextNode(hours.toFixed(1)),el('em','','小时'));
 $('total-days').replaceChildren(document.createTextNode(count(series.find(s=>s.id==='days').value)),el('em','','天'));
 $('collection').replaceChildren(...series.map(card));
 const names=Object.fromEntries(series.map(s=>[s.id,s.name]));
 $('recent').replaceChildren(...data.recent.map(event=>{
  const li=el('li'),date=new Date(event.created*1000),time=el('time','',date.toLocaleDateString('zh-CN',{timeZone:data.timezone,month:'2-digit',day:'2-digit'}));
  time.dateTime=date.toISOString();
  const link=el('a','',event.label||event.chapter);link.href='/b/'+encodeURIComponent(event.book)+'/'+event.chapter.split('/').map(encodeURIComponent).join('/');link.title=event.label;
  li.append(time,el('span','event-kind',names[event.kind]||''),link);return li;
 }));
 $('empty-recent').hidden=!!data.recent.length;
 $('days').replaceChildren(...data.days.slice(0,20).map(day=>el('span','',day)));
 $('timezone').textContent='学习日时区 · '+data.timezone+' / 记录保存在助手服务器';
}
async function load(){
 if(loading)return;loading=true;$('refresh').disabled=true;
 try{const r=await fetch('/_assist/achievements',{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error();data=await r.json();render();$('load-status').hidden=true;}
 catch{$('load-status').hidden=false;$('load-status').textContent='记录暂时未能加载，请点击“刷新记录”重试。';}
 finally{loading=false;$('refresh').disabled=false;}
}
$('refresh').addEventListener('click',load);
addEventListener('pageshow',e=>{if(e.persisted)void load();});
void load();
})();
