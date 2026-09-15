(()=>{'use strict';
const $=id=>document.getElementById('ba-python-'+id),cfg=JSON.parse(document.getElementById('book-assistant-context').textContent);
const editor=$('code'),gutter=$('gutter'),draftKey='book-assistant:python:draft:'+cfg.book+':'+cfg.chapter,sessionKey='book-assistant:python:session:'+cfg.book+':'+cfg.chapter;
// Recognize only the untouched default draft saved by older pages.
const legacySpline=`def lerp(a, b, t):
    return (1 - t) * a + t * b

def bezier(points, t):
    level = points[:]
    while len(level) > 1:
        level = [lerp(a, b, t) for a, b in zip(level, level[1:])]
        print("本层控制点:", level)
    return level[0]

points = [0.0, 3.0, 1.0, 4.0]
t = 0.25
value = bezier(points, t)
print("曲线值:", value)
`;
const dataExample=`import numpy as np
import pandas as pd

df = pd.DataFrame({"组别": ["A", "A", "B", "B"], "数值": np.array([1., 3., 2., 6.])})
df["平方"] = df["数值"] ** 2
summary = df.groupby("组别")["数值"].agg(["mean", "sum"])
print(summary)
`;
let breaks=new Set(),session=null,state=null,ready=false,busy=false,timer=null,connecting=null,pendingReplacement=null,lastRevision=-1,failures=0,cleanCode='';
let codeEditor=null,editorLoading=null;
editor.value='';
try{
  session=sessionStorage.getItem(sessionKey);
  const d=JSON.parse(localStorage.getItem(draftKey));
  if(d&&typeof d.code==='string'){
    const untouchedLegacy=!session&&d.code===legacySpline&&d.cleanCode===legacySpline&&!d.stdin&&JSON.stringify(d.breakpoints)==='[7]';
    if(untouchedLegacy)localStorage.removeItem(draftKey);
    else{editor.value=d.code;breaks=new Set(d.breakpoints||[]);$('stdin').value=d.stdin||'';cleanCode=d.cleanCode??'';}
  }
}catch{}
const active=()=>state&&['running','paused'].includes(state.state),visible=()=>!document.getElementById('ba-panel').hidden&&!document.getElementById('ba-feature-python').hidden;
const status=t=>$('status').textContent=t;
function save(){try{localStorage.setItem(draftKey,JSON.stringify({code:editor.value,breakpoints:[...breaks],stdin:$('stdin').value,cleanCode}));}catch{}}
function keepSession(){try{if(session)sessionStorage.setItem(sessionKey,session);else sessionStorage.removeItem(sessionKey);}catch{}}
async function api(path,body){const r=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();if(!r.ok){const e=new Error(typeof d.detail==='string'?d.detail:'请求未完成。');e.status=r.status;throw e;}return d;}
function syncEditor(){codeEditor?.sync({breakpoints:[...breaks],currentLine:['paused','error'].includes(state?.state)?state.line:null,readOnly:busy||!!active(),breakpointsLocked:busy||state?.state==='running'});}
function controls(){const live=active(),paused=state?.state==='paused';$('run').disabled=busy||live||!ready;$('debug').disabled=busy||live||!ready;for(const a of ['continue','next','step','out'])$(a).disabled=busy||!paused||!ready;$('stop').disabled=busy||!live;editor.readOnly=busy||!!live;$('stdin').disabled=!!live;for(const a of ['load','data-example'])$(a).disabled=busy||!!live;$('stack').disabled=busy||!paused;gutter.querySelectorAll('button').forEach(b=>b.disabled=busy||state?.state==='running');for(const a of ['complete','hint','definition'])$(a).disabled=!codeEditor||!ready;syncEditor();}
function syncLine(){if(codeEditor)return;gutter.scrollTop=editor.scrollTop;const line=state?.line,mark=$('active-line');mark.hidden=!line||!['paused','error'].includes(state?.state);if(line)mark.style.top=(10+(line-1)*22-editor.scrollTop)+'px';}
function drawGutter(){const count=Math.min(2000,editor.value.split('\n').length);breaks=new Set([...breaks].filter(n=>n>=1&&n<=count));if(codeEditor){controls();return;}gutter.replaceChildren();for(let line=1;line<=count;line++){const b=document.createElement('button');b.type='button';b.textContent=line;b.dataset.line=line;b.className=breaks.has(line)?'has-break':'';b.setAttribute('aria-label',`第 ${line} 行${breaks.has(line)?'，已设断点':'，设置断点'}`);b.setAttribute('aria-pressed',String(breaks.has(line)));if(state?.line===line)b.classList.add('is-current');b.onclick=async()=>{if(busy||state?.state==='running')return;breaks.has(line)?breaks.delete(line):breaks.add(line);save();drawGutter();if(state?.state==='paused')await command('breakpoints');};gutter.append(b);}syncLine();controls();}
async function ensureEditor(){if(codeEditor||editorLoading)return;editorLoading=(async()=>{try{if(!window.BookPythonEditor)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/_assist/assets/python-editor.js';script.onload=resolve;script.onerror=reject;document.head.append(script);});codeEditor=window.BookPythonEditor.create({parent:editor.parentElement,textarea:editor,onChange:(code,lines)=>{editor.value=code;breaks=new Set(lines);editor.dispatchEvent(new Event('input'));},onBreakpoints:lines=>{breaks=new Set(lines);save();if(state?.state==='paused')command('breakpoints');},onRun:()=>{if(!$('run').disabled)start('run');},request:(kind,code,line,column)=>{if(!ready)return Promise.resolve({unavailable:true});return api('python/analysis',{kind,code,line,column});}});controls();}catch{$('intel-status').textContent='高级编辑器加载失败，可刷新重试；仍可编辑和运行。';}finally{editorLoading=null;}})();return editorLoading;}
$('complete').onclick=()=>codeEditor?.complete();$('hint').onclick=()=>codeEditor?.signature();$('definition').onclick=()=>codeEditor?.definition();
editor.addEventListener('input',()=>{if(!active()){state=null;session=null;keepSession();lastRevision=-1;}save();drawGutter();});editor.addEventListener('scroll',syncLine);$('stdin').addEventListener('input',save);
editor.addEventListener('keydown',e=>{if(e.key==='Tab'&&!editor.readOnly){e.preventDefault();const start=editor.selectionStart,end=editor.selectionEnd;editor.setRangeText('    ',start,end,'end');editor.dispatchEvent(new Event('input'));}else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(!$('run').disabled)start('run');}});
function renderVariables(){const rows=state?.[$('scope').value]||[];const body=$('vars');body.replaceChildren();for(const row of rows){const tr=document.createElement('tr');for(const field of ['name','type','value']){const td=document.createElement('td');td.textContent=String(row[field]??'');tr.append(td);}body.append(tr);}if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;td.textContent=active()?'当前还没有用户变量。':'暂无变量。';tr.append(td);body.append(tr);}}
function render(data){state=data;session=data.id;keepSession();const prior=lastRevision;lastRevision=data.revision;
const labels={running:'正在运行…',paused:`已暂停 · 第 ${data.line} 行${data.reason==='return'?' · 函数即将返回 '+(data.returned||''):' · 此行尚未执行'}`,finished:'运行完成',stopped:'已停止',error:'运行出错',expired:'会话已到时限'};
status((labels[data.state]||data.state)+(data.detail?' · '+data.detail:''));
if(prior!==data.revision){const out=$('output'),near=out.scrollHeight-out.scrollTop-out.clientHeight<50;out.textContent=(data.output||'')+(data.detail&&data.state==='error'?'\n'+data.detail:'')||'（暂无输出）';if(near)out.scrollTop=out.scrollHeight;
renderVariables();$('stack').replaceChildren();for(const [i,f] of (data.stack||[]).entries())$('stack').add(new Option(`${f.name} · 第 ${f.line} 行`,String(i)));if(!$('stack').options.length)$('stack').add(new Option('暂无调用栈','0'));$('stack').value=String(data.selected_frame||0);drawGutter();
if(data.line&&data.state==='paused'){if(codeEditor)codeEditor.reveal(data.line);else{const y=(data.line-1)*22;if(y<editor.scrollTop||y>editor.scrollTop+editor.clientHeight-50)editor.scrollTop=Math.max(0,y-70);syncLine();}}}
controls();schedule();}
function schedule(){clearTimeout(timer);if(session&&active())timer=setTimeout(poll,visible()?400:1500);}
async function poll(){if(!session)return;try{const data=await api('python/sessions/'+session);failures=0;render(data);}catch(e){status(e.message);if(e.status===404){session=null;state=null;keepSession();controls();return;}if(++failures<6)timer=setTimeout(poll,1500);else{status('连接中断。代码草稿仍在；重新打开 Python 页签可恢复会话。');busy=false;controls();}}}
function showLibraries(data){
  $('runtime').textContent='Python '+data.python+' · '+data.libraries.length+' 个常用库';
  const imports={'NumPy':'import numpy as np','pandas':'import pandas as pd','SciPy':'import scipy','SymPy':'import sympy as sp','scikit-learn':'import sklearn','NetworkX':'import networkx as nx'};
  $('library-list').replaceChildren();
  for(const name of data.libraries){const li=document.createElement('li'),label=document.createElement('span'),code=document.createElement('code');label.textContent=name;code.textContent=imports[name.split(' ')[0]]||'';li.append(label,code);$('library-list').append(li);}
  $('libraries').hidden=false;
}
async function connect(){if(connecting)return connecting;connecting=(async()=>{try{const data=await api('python/status');ready=data.ready;showLibraries(data);if(session)await poll();else status('已就绪 · 运行或调试，点击行号添加断点。');ensureEditor();controls();}catch(e){status(e.message);controls();}})();try{await connecting;}finally{connecting=null;}}
async function start(mode){if(busy||active())return;if(!editor.value.trim()){status('请先输入 Python 代码。');return;}if(editor.value.split('\n').length>2000){status('代码最多 2000 行。');return;}busy=true;controls();save();clearTimeout(timer);try{lastRevision=-1;render(await api('python/sessions',{code:editor.value,stdin:$('stdin').value,mode,breakpoints:[...breaks]}));}catch(e){status(e.message);}finally{busy=false;controls();}}
async function command(action,frame=0){if(busy||!session)return;busy=true;controls();try{render(await api('python/sessions/'+session+'/command',{action,frame,breakpoints:[...breaks]}));}catch(e){status(e.message);}finally{busy=false;controls();}}
$('run').onclick=()=>start('run');$('debug').onclick=()=>start('debug');for(const a of ['continue','next','step','out','stop'])$(a).onclick=()=>command(a);
$('scope').onchange=renderVariables;$('stack').onchange=()=>command('frame',Number($('stack').value));
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('output').textContent);status('输出已复制。');}catch{status('复制不可用，可以直接选中输出复制。');}};
function replaceCode(code,exampleBreaks=[]){if(active()){status('请先停止当前调试，再载入代码。');return;}editor.value=code;cleanCode=code;breaks=new Set(exampleBreaks);session=null;state=null;lastRevision=-1;keepSession();save();drawGutter();$('replace').hidden=true;status('代码已载入，可以设置断点后运行。');}
function loadCode(code,exampleBreaks=[]){if(editor.value!==cleanCode&&editor.value!==code){pendingReplacement={code,exampleBreaks};$('replace').hidden=false;return;}replaceCode(code,exampleBreaks);}
$('replace-yes').onclick=()=>{if(pendingReplacement)replaceCode(pendingReplacement.code,pendingReplacement.exampleBreaks);pendingReplacement=null;};$('replace-no').onclick=()=>{$('replace').hidden=true;pendingReplacement=null;};
$('data-example').onclick=()=>loadCode(dataExample,[6]);
const blocks=[];document.querySelectorAll('main pre code').forEach(code=>{if(!/(?:language-|lang-)(?:python|py)(?:\s|$)/i.test(code.className))return;const value=code.textContent;if(!value.trim())return;blocks.push(value);const title=value.trim().split('\n').find(s=>s.trim()&&!s.trim().startsWith('#'))||value.trim().split('\n')[0];$('blocks').add(new Option(`代码 ${blocks.length} · ${title.slice(0,65)}`,String(blocks.length-1)));const button=document.createElement('button');button.type='button';button.className='ba-python-import';button.dataset.readAloud='ignore';button.textContent='在助手中运行 Python';button.onclick=()=>{document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'python'}}));loadCode(value);};code.closest('pre').after(button);});
if(!blocks.length)$('blocks').options[0].textContent='本页没有标记为 Python 的代码';$('load').onclick=()=>{const value=$('blocks').value;if(value!=='')loadCode(blocks[Number(value)]);};
document.addEventListener('book-assistant:feature',e=>{if(e.detail.feature==='python'&&e.detail.open)connect();});
// Navigation keeps the session resumable; the server enforces expiry even if this tab is gone.
addEventListener('pagehide',()=>{clearTimeout(timer);save();});drawGutter();
})();
