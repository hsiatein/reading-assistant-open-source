(()=>{'use strict';
const $=id=>document.getElementById('ba-ocr-'+id),section=document.getElementById('ba-feature-ocr');
if(!section)return;
let image='',running=false,capturing=false,revision=0,renderTimer=null,checked=false;
let convertTimer=0,typstTimer=0,worker=null,job=null,serial=0,editRevision=0,typstEdited=false;
let typstRevision=0,typstRequest=null,latexRevision=0,latexQueue=Promise.resolve();
const orderKey='book-assistant:formula-order:v1',prefsKey='book-assistant:reading:settings:v1',previewCache=new Map(),copyTimers=new Map();
let readingPrefs=null;
const status=text=>$('status').textContent=text;
const conversionStatus=text=>$('convert-status').textContent=text;
function mathBody(value){let text=value.trim();for(const [a,b] of [['$$','$$'],['\\[','\\]'],['\\(','\\)'],['$','$']]){if(text.startsWith(a)&&text.endsWith(b)&&text.length>=a.length+b.length)return text.slice(a.length,-b.length).trim();}return text;}
function order(value){value=value==='latex'?'latex':'typst';$('formats').append($(''+value+'-section'),$(value==='latex'?'typst-section':'latex-section'));}
function applyOrder(prefs,legacy){
 readingPrefs=prefs;
 if(['typst','latex'].includes(prefs?.formula_order)){order(prefs.formula_order);return;}
 try{order(legacy===undefined?localStorage.getItem(orderKey):legacy);}catch{order('typst');}
}
function loadOrder(){try{applyOrder(JSON.parse(localStorage.getItem(prefsKey)||'null'));}catch{applyOrder(null);}}
loadOrder();
document.addEventListener('book-assistant:reading-settings',e=>applyOrder(e.detail));
addEventListener('storage',e=>{if(e.key===prefsKey||e.key===null)loadOrder();else if(e.key===orderKey)applyOrder(readingPrefs,e.newValue);});
function cancelConversion(){if(job){clearTimeout(job.timeout);job.reject(new DOMException('已取消','AbortError'));job=null;worker?.terminate();worker=null;}}
function convertFormula(latex){
 cancelConversion();
 return new Promise((resolve,reject)=>{
  if(!window.Worker){reject(Error('当前浏览器不支持公式转换，请使用新版浏览器。'));return;}
  try{
   if(!worker){const instance=new Worker('/_assist/assets/formula-ocr/converter-worker-v1.js');worker=instance;worker.onmessage=e=>{if(worker!==instance||!job||e.data?.id!==job.id)return;const current=job;job=null;clearTimeout(current.timeout);if(typeof e.data.error==='string')current.reject(Error(e.data.error));else if(typeof e.data.typst==='string')current.resolve(e.data.typst);else current.reject(Error('转换结果无效。'));};worker.onerror=()=>{if(worker!==instance)return;if(job){const current=job;job=null;clearTimeout(current.timeout);current.reject(Error('转换器加载失败，请重试。'));}worker?.terminate();worker=null;};}
   const id=++serial;job={id,resolve,reject,timeout:setTimeout(()=>{const current=job;job=null;worker?.terminate();worker=null;current?.reject(Error('转换超过 5 秒，请拆分公式。'));},5000)};
   worker.postMessage({id,latex});
  }catch(error){if(job){clearTimeout(job.timeout);job=null;}worker?.terminate();worker=null;reject(error);}
 });
}
function invalidateTypst(){typstRevision++;clearTimeout(typstTimer);typstRequest?.abort();typstRequest=null;$('typst-preview').replaceChildren();$('typst-status').textContent='';}
async function previewTypst(){
 const text=$('typst').value.trim();invalidateTypst();if(!text)return;
 const at=typstRevision,controller=new AbortController();typstRequest=controller;
 const current=()=>at===typstRevision&&text===$('typst').value.trim();
 const timeout=setTimeout(()=>controller.abort(),40000);
 $('typst-status').textContent='正在准备 Typst 预览…';
 try{
  let data=previewCache.get(text);
  if(!data){
   const source='#set page(width: auto, height: auto, margin: 10pt)\n#set text(size: 16pt)\n'+text;
   const response=await fetch('/_assist/notebooks/typst',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify({text:source,compile:true}),signal:controller.signal});
   data=await response.json();if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'Typst 预览暂不可用。');
   if(!Array.isArray(data.pages)||!data.pages.length||data.pages.length>12||!data.pages.every(p=>/^\/_assist\/notebooks\/typst\/[a-f0-9]{64}\/\d+\.svg$/.test(p)))throw Error('Typst 预览地址无效。');
   if(!current())return;previewCache.set(text,data);if(previewCache.size>16)previewCache.delete(previewCache.keys().next().value);
  }
  if(!current())return;
  const node=$('typst-preview');node.replaceChildren();for(const [i,url] of data.pages.entries()){const img=document.createElement('img');img.src=url;img.alt='Typst 公式预览 · '+(i+1);node.append(img);}
  $('typst-status').textContent=data.warnings?'预览提示：'+String(data.warnings):'';
 }catch(error){if(current())$('typst-status').textContent=(error.name==='AbortError'?'预览超时，请点击“重新预览”。':error.message)+' 源码仍可编辑、复制。';}
 finally{clearTimeout(timeout);if(typstRequest===controller)typstRequest=null;}
}
async function convert(force=false){
 clearTimeout(convertTimer);convertTimer=0;const source=$('latex').value.trim(),at=editRevision;
 if(typstEdited&&!force){conversionStatus('LaTeX 已修改；保留你编辑的 Typst。点击“LaTeX → Typst”会替换为新转换结果。');return;}
 if(!source){if(!typstEdited){$('typst').value='';invalidateTypst();}conversionStatus('');return;}
 conversionStatus('正在转换为 Typst…');
 try{
  const converted=await convertFormula(source);if(at!==editRevision||source!==$('latex').value.trim())return;
  $('typst').value=converted;typstEdited=false;conversionStatus('');void previewTypst();
 }catch(error){if(at===editRevision&&error.name!=='AbortError')conversionStatus('转换未完成：'+error.message+' LaTeX 和已有 Typst 均已保留。');}
}
$('convert').onclick=()=>void convert(true);
$('typst').addEventListener('input',()=>{editRevision++;cancelConversion();typstEdited=true;invalidateTypst();conversionStatus('');typstTimer=setTimeout(previewTypst,800);});
$('render-typst').onclick=()=>void previewTypst();
async function request(path,body){const response=await fetch('/_assist/formula-ocr/'+path,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','X-Book-Assistant':'1'}:{},body:body?JSON.stringify(body):undefined});const data=await response.json();if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'公式识别失败，请重试。');return data;}
const open=()=>document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'ocr'}}));
async function check(){if(checked)return;checked=true;try{const data=await request('status');$('model').textContent=data.ready?'':(data.detail||'OCR 暂不可用，请检查电脑上的服务。');}catch{$('model').textContent='无法连接 OCR 服务，请检查电脑上的服务。';}}
const fileData=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('图片读取失败。'));reader.readAsDataURL(file);});
function controls(){$('run').disabled=running||capturing||!image;$('file').disabled=running||capturing;}
function setImage(data){image=data;$('image').src=data;$('image').hidden=false;$('drop').dataset.image='true';controls();}
async function accept(file){if(running||capturing)return;if(!file)return;try{if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw Error('请选择 PNG、JPEG 或 WebP 图片。');if(file.size>8*1024*1024)throw Error('图片请控制在 8 MB 内。');const at=++revision,data=await fileData(file);if(at!==revision||running||capturing)return;setImage(data);status('');}catch(error){status(error.message);}}
$('file').onchange=e=>accept(e.target.files[0]);
$('drop').onclick=()=>$('file').click();
$('drop').onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();$('file').click();}};
document.getElementById('ba-panel').addEventListener('paste',e=>{if(section.hidden)return;const file=[...(e.clipboardData?.items||[])].find(x=>x.kind==='file'&&x.type.startsWith('image/'))?.getAsFile();if(file){e.preventDefault();accept(file);}});
for(const name of ['dragenter','dragover'])$('drop').addEventListener(name,e=>{e.preventDefault();$('drop').dataset.drag='true';});
$('drop').ondragleave=()=>delete $('drop').dataset.drag;
$('drop').ondrop=e=>{e.preventDefault();delete $('drop').dataset.drag;accept(e.dataTransfer.files[0]);};
function preview(){const at=++latexRevision,text=$('latex').value.trim(),node=$('preview');latexQueue=latexQueue.catch(()=>{}).then(async()=>{if(at!==latexRevision)return;try{window.MathJax?.typesetClear?.([node]);}catch{}node.replaceChildren();if(!text)return;const math=mathBody(text);node.textContent='\\['+math+'\\]';if(/\\(?:href|url|html\w*|style|cssId|class|require|def|gdef|newcommand)\b/.test(math)){node.textContent='此内容含扩展命令，请直接检查并编辑 LaTeX 源码。';return;}try{await window.MathJax?.startup?.promise;if(at!==latexRevision)return;if(window.MathJax?.typesetPromise)await window.MathJax.typesetPromise([node]);else node.textContent='当前书页没有公式渲染器，可复制源码使用。';}catch{if(at===latexRevision)node.textContent='暂时无法预览，请检查 LaTeX 源码。';}});return latexQueue;}
$('latex').addEventListener('input',()=>{editRevision++;latexRevision++;cancelConversion();clearTimeout(renderTimer);clearTimeout(convertTimer);renderTimer=setTimeout(preview,350);if(!typstEdited){invalidateTypst();$('typst').value='';convertTimer=setTimeout(()=>void convert(),500);}else conversionStatus('LaTeX 已修改；保留你编辑的 Typst。点击转换按钮可替换。');});
async function recognize(){if(running||capturing||!image)return;running=true;controls();const at=editRevision;status('正在识别公式…');try{const data=await request('recognize',{image});if(at!==editRevision){status('识别期间源码已修改，已保留你的编辑；再次点击识别可重新获取结果。');return;}editRevision++;cancelConversion();clearTimeout(convertTimer);$('latex').value=data.latex;$('typst').value='';typstEdited=false;invalidateTypst();void preview();void convert();status(data.complete?'':'输出可能被截断，请缩小截图范围后重试。');}catch(error){status(error.message);checked=false;check();}finally{running=false;controls();}}
$('run').onclick=recognize;
async function copy(text){try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);return true;}}catch{}const field=document.createElement('textarea'),previous=document.activeElement;field.value=text;field.style.cssText='position:fixed;opacity:0;left:0;top:0';document.body.append(field);field.focus({preventScroll:true});field.select();let ok=false;try{ok=document.execCommand('copy');}catch{}field.remove();previous?.focus({preventScroll:true});return ok;}
async function copyFeedback(id,text){const button=$(id);if(!await copy(text)){status('复制未成功，请选中源码并按 Ctrl+C。');return;}const label=button.dataset.copyLabel||button.textContent;button.dataset.copyLabel=label;clearTimeout(copyTimers.get(id));button.textContent='已复制';copyTimers.set(id,setTimeout(()=>{button.textContent=label;copyTimers.delete(id);},1500));}
$('copy').onclick=()=>void copyFeedback('copy',$('latex').value.trim());
$('copy-block').onclick=()=>void copyFeedback('copy-block','$$\n'+mathBody($('latex').value)+'\n$$');
$('copy-typst').onclick=()=>void copyFeedback('copy-typst',$('typst').value.trim());
$('ask-typst').onclick=()=>{const field=document.getElementById('ba-question');if(!field)return;const value='请解释这个 Typst 公式（使用 Typst 数学语法）：\n```typst\n'+$('typst').value.trim()+'\n```\n';if((field.value+'\n\n'+value).length>field.maxLength){status('公式过长，超出提问框长度，请分段复制。');return;}field.value+=(field.value?'\n\n':'')+value;field.dispatchEvent(new Event('input',{bubbles:true}));document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'ai'}}));field.focus();};
$('ask').onclick=()=>{const field=document.getElementById('ba-question');if(!field)return;const value='请解释这个公式：\n\\[\n'+mathBody($('latex').value)+'\n\\]\n';if((field.value+'\n'+value).length>field.maxLength){status('公式过长，超出提问框长度，请分段复制。');return;}field.value+=(field.value?'\n\n':'')+value;field.dispatchEvent(new Event('input',{bubbles:true}));document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'ai'}}));field.focus();};
document.addEventListener('book-assistant:feature',e=>{if(e.detail.feature==='ocr'&&e.detail.open)check();});
window.BookAssistantFormulaOCR={open,accept,isBusy:()=>running||capturing,status,
 async importImage(data){
  if(running||capturing)throw Error('OCR 正在处理，请稍后导入。');
  if(typeof data!=='string'||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(data)||data.length>11200000)throw Error('请使用 8 MB 内的 PNG、JPEG 或 WebP 图片。');
  revision++;setImage(data);open();await recognize();
 },
 values(){return {latex:$('latex').value,typst:$('typst').value,busy:running||capturing||!!job||!!convertTimer,error:$('status').textContent};},
 beginCapture(){if(running||capturing)return false;capturing=true;revision++;controls();status('正在截取框选区域…');return true;},
 cancelCapture(message){if(!capturing)return;capturing=false;controls();if(message)status(message);},
 async recognizeCapture(data){if(!capturing)return;capturing=false;controls();if(typeof data!=='string'||!data.startsWith('data:image/png;base64,')||data.length>Math.ceil(8*1024*1024/3)*4+22){status('截图无效或超过 8 MB，请缩小框选范围。');return;}setImage(data);await recognize();}};
document.getElementById('ba-read-ocr')?.addEventListener('click',()=>{window.BookAssistantContextMenu?.close();open();});
addEventListener('pagehide',()=>{editRevision++;latexRevision++;cancelConversion();worker?.terminate();worker=null;invalidateTypst();clearTimeout(convertTimer);clearTimeout(renderTimer);for(const timer of copyTimers.values())clearTimeout(timer);copyTimers.clear();});
})();
