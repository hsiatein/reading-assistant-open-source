(()=>{'use strict';
const cfg=JSON.parse(document.getElementById('book-assistant-context').textContent);
const $=id=>document.getElementById('ba-'+id),panel=$('panel'),messages=$('messages');
let conversation=null,selection='',images=[],source=null,job=null,ready=false,loading=false;
const voiceJobs=new Map();
function finishVoice(id,error,text){const pending=voiceJobs.get(id);if(!pending)return;voiceJobs.delete(id);pending.cleanup();error?pending.reject(error):pending.resolve(text);}
let feature='ai',labKind='python',connecting=null;const features=['ai','read','lecture','lab','ocr','comments','history'],labs=['python','hardware'];
try{const kind=localStorage.getItem('book-assistant:lab:kind');if(labs.includes(kind))labKind=kind;let saved=localStorage.getItem('book-assistant:feature:v1');if(saved==='settings')saved='history';if(features.includes(saved)||labs.includes(saved))feature=saved;}catch{}
const topFeature=()=>labs.includes(feature)?'lab':feature;
const memoryKey='book-assistant:conversation:'+cfg.book+':'+cfg.chapter;
const remember=()=>{try{if(conversation)sessionStorage.setItem(memoryKey,conversation);else sessionStorage.removeItem(memoryKey);}catch{}};
const savedConversation=()=>{try{return sessionStorage.getItem(memoryKey);}catch{return null;}};
const currentSection=()=>Array.from(document.querySelectorAll('main h1[id],main h2[id],main h3[id],main h4[id]')).filter(h=>h.getBoundingClientRect().top<innerHeight*.4).at(-1)?.id||'';
const status=text=>$('status').textContent=text;
$('book-title').textContent=cfg.bookTitle+' · '+document.title.split(' - ')[0];
async function api(path,body){const r=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin'});const data=await r.json();if(!r.ok){throw new Error(typeof data.detail==='string'?data.detail:'请求未完成，请稍后重试。');}return data;}
function collectSelection(){const text=window.BookAssistantMath?.selectedText();if(!text)return;selection=text;showQuote();}
function showQuote(){$('quote').hidden=!selection;$('quote-text').textContent=selection;}
document.addEventListener('selectionchange',collectSelection);
$('open').addEventListener('pointerdown',collectSelection);
function chooseFeature(value){
  feature=value==='lab'?labKind:features.includes(value)||labs.includes(value)?value:'ai';
  if(labs.includes(feature))labKind=feature;
  for(const name of features){const active=topFeature()===name;$('feature-'+name).hidden=!active;$('tab-'+name).setAttribute('aria-selected',String(active));$('tab-'+name).tabIndex=active?0:-1;}
  for(const name of labs)$('feature-'+name).hidden=feature!==name;
  $('lab-kind').value=labKind;
  $('status').hidden=feature!=='ai';$('read-footer').hidden=feature!=='read';$('lecture-footer').hidden=feature!=='lecture';$('python-footer').hidden=feature!=='python';$('comments-footer').hidden=feature!=='comments';$('hardware-footer').hidden=feature!=='hardware';$('history-footer').hidden=feature!=='history';
  panel.classList.toggle('ba-python-wide',topFeature()==='lab');
  try{localStorage.setItem('book-assistant:feature:v1',feature);localStorage.setItem('book-assistant:lab:kind',labKind);}catch{}
  if(feature==='ai'&&!panel.hidden&&!ready)connect();
  document.dispatchEvent(new CustomEvent('book-assistant:feature',{detail:{feature,open:!panel.hidden}}));
}
async function open(){panel.hidden=false;document.body.classList.add('ba-is-open');$('open').setAttribute('aria-expanded','true');showQuote();chooseFeature(feature);$('tab-'+topFeature()).focus();}
function close(){panel.hidden=true;document.body.classList.remove('ba-is-open');$('open').setAttribute('aria-expanded','false');$('open').focus();}
$('open').onclick=open;$('close').onclick=close;
for(const name of features){$('tab-'+name).onclick=()=>chooseFeature(name);$('tab-'+name).onkeydown=e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();chooseFeature(e.key==='Home'?features[0]:e.key==='End'?features.at(-1):features[(features.indexOf(topFeature())+(e.key==='ArrowRight'?1:features.length-1))%features.length]);$('tab-'+topFeature()).focus();}};}
$('lab-kind').addEventListener('change',e=>chooseFeature(e.target.value));
document.addEventListener('book-assistant:open',e=>{chooseFeature(e.detail?.feature);open();});
document.addEventListener('book-assistant:close',close);
chooseFeature(feature);
panel.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented){close();e.preventDefault();}e.stopPropagation();});
// Page shortcuts leave editors and keyboard widgets in control of their own keys.
document.addEventListener('keydown',e=>{
  if(!['Home','Insert'].includes(e.key)||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.repeat||e.isComposing||e.keyCode===229||e.defaultPrevented)return;
  const protectedArea='input,textarea,select,[contenteditable]:not([contenteditable="false"]),.cm-editor,.monaco-editor,.ba-notebook,[role="textbox"],[role="menu"],[role="listbox"],[role="tree"],[role="grid"],[role="slider"],[role="spinbutton"],audio,video';
  if([...e.composedPath(),document.activeElement].some(node=>{
    if(!(node instanceof Element))return false;
    const tabs=node.closest('[role="tablist"]');
    // Opening focuses our feature tab; a second Insert must still reach the toggle.
    return node.isContentEditable||node.closest(protectedArea)||(tabs&&(e.key==='Home'||tabs!==panel.querySelector('.ba-tabs')));
  }))return;
  if(e.key==='Insert'){e.preventDefault();e.stopImmediatePropagation();panel.hidden?open():close();return;}
  const library=panel.querySelector('a.ba-library[href="/"]');
  if(!library)return;
  e.preventDefault();e.stopImmediatePropagation();library.click();
},true);
$('clear-quote').onclick=()=>{selection='';showQuote();};
async function connect(){if(connecting)return connecting;connecting=(async()=>{try{status('正在连接…');const s=await api('status');ready=s.ready;if(!ready)throw new Error('AI 暂时不可用，请检查服务设置。');status('已连接 · '+s.model);await refreshHistory();const saved=savedConversation();if(saved&&Array.from($('history').options).some(o=>o.value===saved)){$('history').value=saved;await history(saved);}}catch(e){status(e.message);}})();try{await connecting;}finally{connecting=null;}}
async function refreshHistory(){const rows=await api('conversations?'+new URLSearchParams({book:cfg.book,chapter:cfg.chapter}));$('history').replaceChildren(new Option('新的对话',''));for(const r of rows)$('history').add(new Option(r.title,r.id));$('history').value=conversation||'';}
function empty(){messages.replaceChildren();const e=document.createElement('div');e.className='ba-empty';e.innerHTML='<span class="ba-empty-mark">✦</span><h3>从一个疑问开始</h3><p>选中不理解的段落，或添加公式截图。我们可以把思路一步步展开。</p>';messages.append(e);}
function bubble(role,text,attachments=[]){messages.querySelector('.ba-empty')?.remove();const el=document.createElement('div');el.className='ba-message ba-'+role;const label=document.createElement('div');label.className='ba-message-label';label.textContent=role==='user'?'你的问题':'AI 讲解';const body=document.createElement('div');body.className='ba-message-body';body.textContent=text;el.append(label,body);for(const a of attachments){const img=document.createElement('img');img.src=a;img.alt=role==='assistant'?'Wolfram 计算图形':'提问附图';el.append(img);}messages.append(el);messages.scrollTop=messages.scrollHeight;return body;}
async function typeset(node){node.querySelectorAll('a').forEach(a=>{a.target='_blank';a.rel='noopener noreferrer';});try{if(window.MathJax?.startup?.promise)await window.MathJax.startup.promise;if(window.MathJax?.typesetPromise)await window.MathJax.typesetPromise([node]);window.BookAssistantMath?.install(node);}catch{}}
function setBusy(value){$('send').disabled=value;$('stop').hidden=!value;$('new').disabled=value;$('history').disabled=value;loading=value;}
async function history(id){if(source)source.close();source=null;job=null;conversation=id||null;remember();if(!id){empty();setBusy(false);return;}try{const data=await api('conversations/'+id);messages.replaceChildren();for(const m of data.messages){const body=bubble(m.role,m.text,m.images.map(i=>'/_assist/images/'+i));if(m.html){body.innerHTML=m.html;typeset(body);}if(['failed','interrupted'].includes(m.status)){const mark=document.createElement('div');mark.className='ba-message-error';mark.textContent=m.status==='failed'?'本条讲解未完成':'本条讲解已停止';body.after(mark);}}if(data.active_job){const body=messages.querySelector('.ba-assistant:last-child .ba-message-body')||bubble('assistant','');stream(data.active_job,body);}else setBusy(false);}catch(e){setBusy(false);status(e.message);}}
document.addEventListener('book-assistant:ai-settings-changed',()=>{ready=false;if(!loading)void connect();});
$('history').onchange=e=>history(e.target.value);$('new').onclick=()=>{conversation=null;remember();empty();$('history').value='';status('新的对话 · 将结合本页内容');};
function renderImages(){$('images').replaceChildren();images.forEach((img,index)=>{const el=document.createElement('div');el.className='ba-image-chip';const image=document.createElement('img');image.src=img;image.alt='待发送图片 '+(index+1);const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','移除图片 '+(index+1));remove.onclick=()=>{images.splice(index,1);renderImages();};el.append(image,remove);$('images').append(el);});}
async function addFiles(files){for(const file of files){if(images.length>=4){status('每次最多添加 4 张图片。');break;}if(!['image/png','image/jpeg','image/webp'].includes(file.type)){status('请添加 PNG、JPEG 或 WebP 图片。');continue;}if(file.size>8*1024*1024){status('单张图片请控制在 8 MB 内。');continue;}try{const data=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(file);});images.push(data);}catch{status('图片读取失败。');}}renderImages();}
$('file').onchange=async e=>{await addFiles(Array.from(e.target.files));e.target.value='';};
$('question').addEventListener('paste',e=>{const files=Array.from(e.clipboardData?.items||[]).filter(x=>x.kind==='file').map(x=>x.getAsFile()).filter(Boolean);if(files.length){e.preventDefault();addFiles(files);}});
panel.addEventListener('dragover',e=>{if(Array.from(e.dataTransfer.types).includes('Files'))e.preventDefault();});panel.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();addFiles(Array.from(e.dataTransfer.files));}});
function stream(id,body,voice=false){const pieces=new Map();if(source)source.close();job=id;setBusy(true);body.classList.add('ba-streaming');source=new EventSource('/_assist/jobs/'+id+'/events');const connection=source;let failures=0;source.onopen=()=>{failures=0;};source.addEventListener('status',e=>status(JSON.parse(e.data).text));source.addEventListener('images',e=>{for(const id of JSON.parse(e.data).ids||[]){if(!/^[a-f0-9]{32}$/.test(id))continue;const url='/_assist/images/'+id;if([...body.parentElement.querySelectorAll('img')].some(img=>img.getAttribute('src')===url))continue;const image=document.createElement('img');image.src=url;image.alt='Wolfram 计算图形';body.parentElement.append(image);}});source.addEventListener('text',e=>{const nearBottom=messages.scrollHeight-messages.scrollTop-messages.clientHeight<120;const d=JSON.parse(e.data);pieces.set(d.item,(pieces.get(d.item)||'')+d.delta);body.textContent=Array.from(pieces.values()).join('\n\n');if(nearBottom)messages.scrollTop=messages.scrollHeight;});source.addEventListener('done',e=>{if(source!==connection)return;const d=JSON.parse(e.data);if(d.status==='completed'&&!voice)window.BookCompanion?.trigger('ai','对刚才问题的讲解已经完成',id);connection.close();source=null;job=null;setBusy(false);body.classList.remove('ba-streaming');body.innerHTML=d.html;typeset(body);finishVoice(id,d.status==='completed'?null:Error('AI 回复未完成，请重新提问。'),d.text);status(d.status==='completed'?'讲解完成 · 可以继续追问':d.status==='interrupted'?'已停止':'讲解未完成，可重试');refreshHistory().catch(()=>{});});source.onerror=async()=>{if(source!==connection)return;if(connection.readyState===EventSource.CLOSED||++failures>=5){connection.close();source=null;job=null;setBusy(false);body.classList.remove('ba-streaming');finishVoice(id,Error('AI 连接中断，回复可在本页对话中查看。'));status('连接已中断；正在读取已保存的对话。');await history(conversation);return;}status('连接暂时中断，正在恢复…');};}
window.BookAssistantAI={prepare({text='',question=''}={}){
  if(loading)throw Error('讲解正在生成，请在完成后添加选区。');
  if(typeof text!=='string'||typeof question!=='string'||text.length>20000)throw Error('选区请控制在 20,000 字符内。');
  const field=$('question'),draft=[field.value,question].filter(Boolean).join('\n\n');
  if(draft.length>8000)throw Error('问题草稿请控制在 8,000 字符内。');
  window.getSelection()?.removeAllRanges();selection=text;field.value=draft;showQuote();chooseFeature('ai');open();field.focus();
  return {prepared:true};
},async askVoice(question,{signal}={}){
  const aborted=()=>{if(signal?.aborted)throw new DOMException('已停止','AbortError');};
  aborted();if(loading)throw Error('已有讲解正在生成，请等回复完成后再提问。');
  if(!ready)await connect();aborted();if(!ready)throw Error('AI 服务暂不可用，请检查服务设置。');
  if(loading)throw Error('已有讲解正在生成，请等回复完成后再提问。');
  setBusy(true);let result;
  try{
    // Keep the typed draft and pending attachments; use current page, selection and history.
    result=await api('ask',{book:cfg.book,chapter:cfg.chapter,question,selection,section:currentSection(),conversation,images:[],voice:true});
    conversation=result.conversation;remember();bubble('user',question);const body=bubble('assistant','');
    if(signal?.aborted){void api('jobs/'+result.job+'/cancel',{}).catch(()=>{});stream(result.job,body,true);aborted();}
    return await new Promise((resolve,reject)=>{
      const stop=()=>{void api('jobs/'+result.job+'/cancel',{}).catch(()=>{});finishVoice(result.job,new DOMException('已停止','AbortError'));};
      const timer=setTimeout(()=>{void api('jobs/'+result.job+'/cancel',{}).catch(()=>{});finishVoice(result.job,Error('AI 回复等待超时。'));},620000);
      voiceJobs.set(result.job,{resolve,reject,cleanup:()=>{clearTimeout(timer);signal?.removeEventListener('abort',stop);}});
      signal?.addEventListener('abort',stop,{once:true});stream(result.job,body,true);
    });
  }catch(error){if(!result)setBusy(false);throw error;}
}};
$('ask-form').onsubmit=async e=>{e.preventDefault();if(loading)return;if(!ready){await connect();if(!ready)return;}if(loading)return;const question=$('question').value.trim();if(!question&&!images.length){status('请输入问题或添加图片。');return;}setBusy(true);const pendingImages=images.slice();try{const result=await api('ask',{book:cfg.book,chapter:cfg.chapter,question,selection,section:currentSection(),conversation,images:pendingImages});conversation=result.conversation;remember();bubble('user',question||'请解释这张图片。',result.images.map(i=>'/_assist/images/'+i));const response=bubble('assistant','');$('question').value='';images=[];renderImages();selection='';showQuote();stream(result.job,response);}catch(err){setBusy(false);status(err.message);}};
$('question').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('ask-form').requestSubmit();}});
$('stop').onclick=async()=>{if(job){try{await api('jobs/'+job+'/cancel',{});status('正在停止…');}catch(e){status(e.message);}}};
panel.querySelectorAll('[data-question]').forEach(b=>b.onclick=()=>{$('question').value=b.dataset.question;$('question').focus();});
})();
