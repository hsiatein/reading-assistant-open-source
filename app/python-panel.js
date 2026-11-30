(()=>{'use strict';
const $=id=>document.getElementById('ba-python-'+id),cfg=JSON.parse(document.getElementById('book-assistant-context').textContent);
const editor=$('code'),gutter=$('gutter');
let language='python',epoch=0;
const capabilities=window.BookCodeCapabilities;
const isBrowser=lang=>['javascript','typescript','pyodide','c','cpp','rustwasm'].includes(lang);
const available=lang=>capabilities?.ready(lang)??true;
try{const saved=localStorage.getItem('book-assistant:code:language');if(['python','julia','rust','wolfram','javascript','typescript','pyodide','c','cpp','rustwasm'].includes(saved))language=saved;}catch{}
let draftKey,sessionKey;
const languages={wolfram:{name:'Wolfram',file:'main.wl',intel:'内置函数与常用参数',example:'符号计算与绘图示例'},python:{name:'Python',file:'main.py',intel:'Jedi',example:'数据分析示例',imports:{'NumPy':'import numpy as np','pandas':'import pandas as pd','SciPy':'import scipy','SymPy':'import sympy as sp','scikit-learn':'import sklearn','NetworkX':'import networkx as nx'}},julia:{name:'Julia',file:'main.jl',intel:'LanguageServer.jl',example:'矩阵与绘图示例'},rust:{name:'Rust',file:'main.rs',intel:'rust-analyzer',example:'矩阵与 JSON 示例',imports:{std:'use std::io;',serde:'use serde::{Serialize, Deserialize};',serde_json:'use serde_json::{json, Value};',rand:'use rand::Rng;',regex:'use regex::Regex;',itertools:'use itertools::Itertools;',ndarray:'use ndarray::array;',nalgebra:'use nalgebra::{Matrix2, Vector2};','num-complex':'use num_complex::Complex;',rustfft:'use rustfft::FftPlanner;',plotters:'use plotters::prelude::*;'}}};
for(const [key,name,ext] of [['c','C','c'],['cpp','C++','cpp']]){languages[key]={name,file:'main.'+ext,intel:'Clang · 首次运行后语义补全',example:name+' 输入输出示例'};if(![...$('language').options].some(o=>o.value===key))$('language').add(new Option(name+' · 浏览器',key));}
Object.assign(languages.rust.imports,{rayon:'use rayon::prelude::*;','num-bigint':'use num_bigint::BigInt;','num-rational':'use num_rational::BigRational;','num-integer':'use num_integer::Integer;','num-traits':'use num_traits::{One, Zero};',rand_distr:'use rand_distr::{Distribution, Normal};',statrs:'use statrs::distribution::{Normal, ContinuousCDF};',approx:'use approx::assert_abs_diff_eq;'});
languages.rustwasm={name:'Rust · 浏览器',file:'main.rs',intel:'rustc 诊断与基础补全',example:'标准输入与迭代器示例',imports:{'std::io':'use std::io::{self, Read};','std::collections':'use std::collections::HashMap;','Vec / String':'标准库类型，无需外部 crates'}};
if(![...$('language').options].some(o=>o.value==='rustwasm'))$('language').add(new Option('Rust · 浏览器（实验性）','rustwasm'));
languages.typescript={name:'TypeScript',file:'main.ts',intel:'TypeScript 类型检查与补全',example:'类型与数组计算示例'};
if(![...$('language').options].some(o=>o.value==='typescript'))$('language').add(new Option('TypeScript · 浏览器','typescript'));
languages.javascript={name:'JavaScript',file:'main.js',intel:'浏览器语法检查与基础补全',example:'数组计算示例'};
languages.pyodide={...languages.python,name:'Python · 浏览器',intel:'基础补全，运行后 Jedi',imports:{...languages.python.imports,Matplotlib:'import matplotlib.pyplot as plt'}};
if(![...$('language').options].some(o=>o.value==='pyodide'))$('language').add(new Option('Python · 浏览器','pyodide'));
if(![...$('language').options].some(o=>o.value==='javascript'))$('language').add(new Option('JavaScript · 浏览器','javascript'));
function storageKeys(){draftKey='book-assistant:'+language+':draft:'+cfg.book+':'+cfg.chapter;sessionKey='book-assistant:'+language+':session:'+cfg.book+':'+cfg.chapter;}
const languageName=()=>languages[language].name;
const supportsDebug=()=>!['wolfram','javascript','typescript','pyodide','c','cpp','rustwasm'].includes(language);
storageKeys();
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
let codeEditor=null,editorLoading=null,jsKernel=null;
function restore(){editor.value='';$('stdin').value='';breaks=new Set();cleanCode='';session=null;
try{
  session=isBrowser(language)?null:sessionStorage.getItem(sessionKey);
  const d=JSON.parse(localStorage.getItem(draftKey));
  if(d&&typeof d.code==='string'){
    const untouchedLegacy=language==='python'&&!session&&d.code===legacySpline&&d.cleanCode===legacySpline&&!d.stdin&&JSON.stringify(d.breakpoints)==='[7]';
    if(untouchedLegacy)localStorage.removeItem(draftKey);
    else{editor.value=d.code;breaks=new Set(d.breakpoints||[]);$('stdin').value=d.stdin||'';cleanCode=d.cleanCode??'';}
  }
}catch{}
}
restore();
const active=()=>state&&['running','paused'].includes(state.state),visible=()=>!document.getElementById('ba-panel').hidden&&!document.getElementById('ba-feature-python').hidden;
const status=t=>$('status').textContent=t;
function save(){try{localStorage.setItem(draftKey,JSON.stringify({code:editor.value,breakpoints:[...breaks],stdin:$('stdin').value,cleanCode}));}catch{}}
function keepSession(){try{if(session&&!isBrowser(language))sessionStorage.setItem(sessionKey,session);else sessionStorage.removeItem(sessionKey);}catch{}}
async function api(path,body){const r=await fetch('/_assist/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',headers:body===undefined?{}:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:body===undefined?undefined:JSON.stringify(body)});const d=await r.json();if(!r.ok){const e=new Error(typeof d.detail==='string'?d.detail:'请求未完成。');e.status=r.status;throw e;}return d;}
function syncEditor(){codeEditor?.sync({breakpoints:[...breaks],currentLine:['paused','error'].includes(state?.state)?state.line:null,readOnly:busy||!!active(),breakpointsLocked:!supportsDebug()||busy||state?.state==='running'});}
function controls(){$('language').disabled=busy||!!active()||!!connecting;const live=active(),paused=state?.state==='paused';$('run').disabled=busy||live||!ready;$('debug').disabled=!supportsDebug()||busy||live||!ready;for(const a of ['continue','next','step','out'])$(a).disabled=!supportsDebug()||busy||!paused||!ready;$('stop').disabled=busy||!live;editor.readOnly=busy||!!live;$('stdin').disabled=!!live;for(const a of ['load','data-example'])$(a).disabled=busy||!!live;$('stack').disabled=busy||!paused;gutter.querySelectorAll('button').forEach(b=>b.disabled=!supportsDebug()||busy||state?.state==='running');for(const a of ['complete','hint','definition'])$(a).disabled=!codeEditor||!ready||(language==='rustwasm'&&a!=='complete');syncEditor();}
function syncLine(){if(codeEditor)return;gutter.scrollTop=editor.scrollTop;const line=state?.line,mark=$('active-line');mark.hidden=!line||!['paused','error'].includes(state?.state);if(line)mark.style.top=(10+(line-1)*22-editor.scrollTop)+'px';}
function drawGutter(){const count=Math.min(2000,editor.value.split('\n').length);breaks=new Set([...breaks].filter(n=>n>=1&&n<=count));if(codeEditor){controls();return;}gutter.replaceChildren();for(let line=1;line<=count;line++){const b=document.createElement('button');b.type='button';b.textContent=line;b.dataset.line=line;b.className=breaks.has(line)?'has-break':'';b.setAttribute('aria-label',`第 ${line} 行${breaks.has(line)?'，已设断点':'，设置断点'}`);b.setAttribute('aria-pressed',String(breaks.has(line)));if(state?.line===line)b.classList.add('is-current');b.onclick=async()=>{if(!supportsDebug()||busy||state?.state==='running')return;breaks.has(line)?breaks.delete(line):breaks.add(line);save();drawGutter();if(state?.state==='paused')await command('breakpoints');};gutter.append(b);}syncLine();controls();}
async function ensureEditor(){if(codeEditor||editorLoading)return;const currentEpoch=epoch,editorLanguage=language;editorLoading=(async()=>{try{if(window.BookTypstEditor)await window.BookTypstEditor.load();else if(!window.BookPythonEditor)await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/_assist/assets/python-editor.js?v=20260921-typst-paste';script.onload=resolve;script.onerror=reject;document.head.append(script);});if(currentEpoch!==epoch)return;codeEditor=window.BookPythonEditor.create({language:editorLanguage,debugger:supportsDebug(),languageName:languageName(),intelligence:languages[language].intel,parent:editor.parentElement,textarea:editor,onChange:(code,lines)=>{editor.value=code;breaks=new Set(lines);editor.dispatchEvent(new Event('input'));},onBreakpoints:lines=>{breaks=new Set(lines);save();if(state?.state==='paused')command('breakpoints');},onRun:()=>{if(!$('run').disabled)start('run');},request:async(kind,code,line,column)=>{if(isBrowser(editorLanguage)){const engine=await capabilities.engine(editorLanguage);return (jsKernel?.analysis?jsKernel:engine).analysis(kind,code,line,column);}if(!ready)return Promise.resolve({unavailable:true});return api(language+'/analysis',{kind,code,line,column});}});controls();}catch{$('intel-status').textContent='高级编辑器加载失败，可刷新重试；仍可编辑和运行。';}finally{editorLoading=null;}})();return editorLoading;}
$('complete').onclick=()=>codeEditor?.complete();$('hint').onclick=()=>codeEditor?.signature();$('definition').onclick=()=>codeEditor?.definition();
editor.addEventListener('input',()=>{if(!active()){state=null;session=null;keepSession();lastRevision=-1;}save();drawGutter();});editor.addEventListener('scroll',syncLine);$('stdin').addEventListener('input',save);
editor.addEventListener('keydown',e=>{if(e.key==='Tab'&&!editor.readOnly){e.preventDefault();const start=editor.selectionStart,end=editor.selectionEnd;editor.setRangeText('    ',start,end,'end');editor.dispatchEvent(new Event('input'));}else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();if(!$('run').disabled)start('run');}});
function renderVariables(){const rows=state?.[$('scope').value]||[];const body=$('vars');body.replaceChildren();for(const row of rows){const tr=document.createElement('tr');for(const field of ['name','type','value']){const td=document.createElement('td');td.textContent=String(row[field]??'');tr.append(td);}body.append(tr);}if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;td.textContent=active()?'当前还没有用户变量。':'暂无变量。';tr.append(td);body.append(tr);}}
function render(data){if(data.state==='finished'&&state?.id===data.id&&state.state!=='finished')window.BookCompanion?.trigger('code',languageName()+' 程序运行完成；不代表解答正确',data.id);state=data;renderFigures(data);renderFormulas(data);session=data.id;keepSession();const prior=lastRevision;lastRevision=data.revision;
const labels={running:'正在运行…',paused:`已暂停 · 第 ${data.line} 行${data.reason==='return'?' · 函数即将返回 '+(data.returned||''):' · 此行尚未执行'}`,finished:'运行完成',stopped:'已停止',error:'运行出错',expired:'会话已到时限'};
status((labels[data.state]||data.state)+(data.detail?' · '+data.detail:''));
if(prior!==data.revision){const out=$('output'),near=out.scrollHeight-out.scrollTop-out.clientHeight<50;out.textContent=(data.output||'')+(data.detail&&data.state==='error'?'\n'+data.detail:'')||'（暂无输出）';if(near)out.scrollTop=out.scrollHeight;
renderVariables();$('stack').replaceChildren();for(const [i,f] of (data.stack||[]).entries())$('stack').add(new Option(`${f.name} · 第 ${f.line} 行`,String(i)));if(!$('stack').options.length)$('stack').add(new Option('暂无调用栈','0'));$('stack').value=String(data.selected_frame||0);drawGutter();
if(data.line&&data.state==='paused'){if(codeEditor)codeEditor.reveal(data.line);else{const y=(data.line-1)*22;if(y<editor.scrollTop||y>editor.scrollTop+editor.clientHeight-50)editor.scrollTop=Math.max(0,y-70);syncLine();}}}
controls();schedule();}
function schedule(){clearTimeout(timer);if(!isBrowser(language)&&session&&active())timer=setTimeout(poll,visible()?400:1500);}
async function poll(){if(!session)return;try{const data=await api(language+'/sessions/'+session);failures=0;render(data);}catch(e){status(e.message);if(e.status===404){session=null;state=null;keepSession();controls();return;}if(++failures<6)timer=setTimeout(poll,1500);else{status('连接中断。代码草稿仍在；重新打开代码实验室可恢复会话。');busy=false;controls();}}}
function showLibraries(data){
  $('runtime').textContent=languageName()+' '+(data[language]||'')+' · '+data.libraries.length+(language==='wolfram'?' 类计算能力':['javascript','typescript'].includes(language)?' 个内置对象':language==='pyodide'?' 个按需加载模块':' 个预装模块');
  const imports=languages[language].imports||{};
  $('library-list').replaceChildren();
  for(const name of data.libraries){const li=document.createElement('li'),label=document.createElement('span'),code=document.createElement('code');label.textContent=name;code.textContent=imports[name.split(' ')[0]]||(language==='julia'?'using '+name.split(' ')[0]:'');li.append(label,code);$('library-list').append(li);}
  $('libraries').hidden=false;
}
async function connect(){if(connecting)return connecting;connecting=(async()=>{try{
  await capabilities?.refresh();updateAvailability();
  if(!available(language)){ready=false;status((capabilities?.info(language)?.detail||'计算服务未连接')+'；可选择 JavaScript 在浏览器运行。');ensureEditor();return;}
  if(isBrowser(language)){const engine=await capabilities.engine(language);ready=true;showLibraries(language==='rustwasm'?{rustwasm:'1.96.0-dev · edition 2024 · 实验性',libraries:['std::io','std::collections','Vec / String']}:['c','cpp'].includes(language)?{[language]:'Clang 8.0.1 · '+(language==='c'?'C17':'C++17'),libraries:language==='c'?['stdio.h','stdlib.h','string.h','math.h']:['iostream','vector','string','algorithm','map','numeric']}:language==='pyodide'?{pyodide:'Pyodide '+engine.version,libraries:['NumPy','SciPy','SymPy','pandas','Matplotlib','NetworkX','scikit-learn']}:{[language]:language==='typescript'?'6.0.3 · 浏览器引擎':'浏览器引擎',libraries:['Math','JSON','Array','Map','Set','TypedArray']});status('已就绪 · 浏览器本地运行，无需电脑计算服务。');ensureEditor();return;}
  const data=await api(language+'/status');ready=data.ready;showLibraries(data);if(session)await poll();else status(!ready?(data.detail||'服务尚未就绪。'):language==='wolfram'?'已就绪 · Ctrl+Enter 运行；每次使用独立数学内核。':'已就绪 · 运行或调试，点击行号添加断点。'+(language!=='python'?'首次智能提示会建立索引。':''));ensureEditor();controls();
}catch(e){ready=false;status(e.message);controls();}})();try{await connecting;}finally{connecting=null;controls();if(!available(language)&&!editor.value.trim()&&!session&&capabilities?.fallback()&&!active())selectLanguage(capabilities.fallback());}}
async function start(mode){if(busy||active())return;if(!available(language)||!ready){status('此语言的执行环境暂不可用；可选择浏览器 JavaScript。');return;}if(!editor.value.trim()){status('请先输入 '+languageName()+' 代码。');return;}if(editor.value.split('\n').length>2000){status('代码最多 2000 行。');return;}busy=true;controls();save();clearTimeout(timer);try{lastRevision=-1;if(isBrowser(language)){const engine=await capabilities.engine(language);jsKernel?.reset();jsKernel=engine.create({onProgress:status});const id=[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');busy=false;render({id,state:'running',revision:0,output:'',locals:[],globals:[],stack:[]});const result=await jsKernel.run(editor.value,{stdin:$('stdin').value});if(['c','cpp','rustwasm'].includes(language))codeEditor?.diagnostics?.();render({id,state:result.status==='interrupted'?'stopped':result.status,revision:1,output:result.outputs.map(o=>o.text||'').join(''),browserFigures:result.outputs.filter(o=>o.data?.['image/png']).map(o=>o.data['image/png']),detail:result.detail,locals:result.variables||[],globals:result.variables||[],stack:[]});}else render(await api(language+'/sessions',{code:editor.value,stdin:supportsDebug()?$('stdin').value:'',mode,breakpoints:supportsDebug()?[...breaks]:[]}));}catch(e){state=null;status(e.message);}finally{busy=false;controls();}}
async function command(action,frame=0){if(busy||!session)return;if(isBrowser(language)){if(action==='stop')jsKernel?.stop();return;}busy=true;controls();try{render(await api(language+'/sessions/'+session+'/command',{action,frame,breakpoints:[...breaks]}));}catch(e){status(e.message);}finally{busy=false;controls();}}
$('run').onclick=()=>start('run');$('debug').onclick=()=>start('debug');for(const a of ['continue','next','step','out','stop'])$(a).onclick=()=>command(a);
$('scope').onchange=renderVariables;$('stack').onchange=()=>command('frame',Number($('stack').value));
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('output').textContent);status('输出已复制。');}catch{status('复制不可用，可以直接选中输出复制。');}};
function replaceCode(code,exampleBreaks=[]){if(active()){status('请先停止当前调试，再载入代码。');return;}editor.value=code;cleanCode=code;breaks=new Set(exampleBreaks);session=null;state=null;lastRevision=-1;keepSession();save();drawGutter();$('replace').hidden=true;status(supportsDebug()?'代码已载入，可以设置断点后运行。':'代码已载入，点击运行查看结果。');}
function loadCode(code,exampleBreaks=[]){if(editor.value!==cleanCode&&editor.value!==code){pendingReplacement={code,exampleBreaks};$('replace').hidden=false;return;}replaceCode(code,exampleBreaks);}
$('replace-yes').onclick=()=>{if(pendingReplacement)replaceCode(pendingReplacement.code,pendingReplacement.exampleBreaks);pendingReplacement=null;};$('replace-no').onclick=()=>{$('replace').hidden=true;pendingReplacement=null;};
const juliaExample=`using LinearAlgebra, Statistics, Plots

A = [3.0 1.0; 1.0 2.0]
b = [9.0, 8.0]
x = A \\ b
println("解 x = ", x)
println("残差 = ", norm(A * x - b))

t = range(0, 2π; length=200)
p = plot(t, sin.(t); label="sin(t)", xlabel="t", ylabel="y")
plot!(p, t, cos.(t); label="cos(t)")
display(p)
`;
const rustExample=`use nalgebra::{Matrix2, Vector2};
use serde_json::json;

fn main() {
    let a = Matrix2::new(3.0, 1.0, 1.0, 2.0);
    let b = Vector2::new(9.0, 8.0);
    let x = a.lu().solve(&b).expect("矩阵可逆");
    println!("解 x = {:?}", x);
    println!("{}", json!({"x": [x[0], x[1]]}));
}
`;
const wolframExample=`f = Integrate[Sin[x], x];
Print[f];
Print[Solve[x^2 == 2, x]];
Plot[Sin[x], {x, 0, 2 Pi}, AxesLabel -> {"x", "y"}]
`;
$('data-example').onclick=()=>loadCode(language==='rustwasm'?'use std::io::{self, Read};\nfn main() {\n    let mut input = String::new();\n    io::stdin().read_to_string(&mut input).unwrap();\n    let value: i32 = input.trim().parse().unwrap();\n    println!("{}", value * 2);\n}':language==='c'?'#include <stdio.h>\nint main(void) {\n    int value = 0;\n    if (scanf("%d", &value) == 1) printf("%d\\n", value * 2);\n    return 0;\n}':language==='cpp'?'#include <iostream>\nint main() {\n    int value = 0;\n    if (std::cin >> value) std::cout << value * 2 << \'\\n\';\n}':language==='typescript'?'interface Sample { value: number }\nconst values: Sample[] = [{value: 10}, {value: 20}];\nconst total: number = values.reduce((sum, x) => sum + x.value, 0);\nconsole.log("总和：", total);\ntotal / values.length':language==='javascript'?'const values = Array.from({length: 10}, (_, i) => i + 1);\nconst total = values.reduce((sum, x) => sum + x, 0);\nconsole.log("总和：", total);\ntotal / values.length':language==='wolfram'?wolframExample:language==='julia'?juliaExample:language==='rust'?rustExample:dataExample,!supportsDebug()?[]:language==='rust'?[7]:[6]);
function renderFormulas(data){const box=$('formulas'),html=language==='wolfram'&&typeof data.formula_html==='string'?data.formula_html:'';if(box.dataset.html===html)return;box.dataset.html=html;box.innerHTML=html;box.hidden=!html;if(html)(async()=>{try{await window.MathJax?.startup?.promise;await window.MathJax?.typesetPromise?.([box]);window.BookAssistantMath?.install(box);}catch{}})();}
function renderFigures(data){const box=$('figures');const key=language+':'+data.id+':'+JSON.stringify([data.figures||[],data.browserFigures||[]]);if(box.dataset.key===key)return;box.dataset.key=key;box.replaceChildren();for(const png of (data.browserFigures||[]).slice(0,4)){if(typeof png!=='string'||png.length>2000000)continue;const image=document.createElement('img');image.src='data:image/png;base64,'+png;image.alt='浏览器 Python 绘图';box.append(image);}for(const n of data.figures||[]){if(!/^[1-4]$/.test(String(n)))continue;const image=document.createElement('img'),link=document.createElement('a');image.src='/_assist/'+language+'/sessions/'+data.id+'/figures/'+n;image.alt=languageName()+' 绘图 '+n;link.href=image.src;link.target='_blank';link.rel='noopener';link.append(image);box.append(link);}box.hidden=!box.childNodes.length;}
function languageUI(){const info=languages[language];document.querySelector('label[for="ba-python-blocks"]').textContent='本页 '+info.name+' 代码';$('language').value=language;$('filename').textContent=info.file;$('data-example').textContent=info.example;editor.setAttribute('aria-label',info.name+' 代码编辑器');$('output').setAttribute('aria-label',info.name+' 输出');$('step').title='进入当前行调用的 '+info.name+' 函数';$('stdin').placeholder='每次 '+(language==='julia'?'readline()':'input()')+' 读取一行；运行前填写。';$('input-label').textContent='程序输入 · '+(language==='julia'?'readline()':'input()');$('help').textContent=language==='julia'?'Julia 数组从 1 开始；矩阵乘法用 *，逐元素计算用 .* 和 .^。运行会停在断点；调试从首条语句开始，依赖库采用编译执行。用 display(p) 显示 Plots 图像（最多 4 张）。每次运行是独立环境，最长 10 分钟、CPU 120 秒；无网络，临时文件在结束后清理。':'运行会停在断点；调试从第一条可执行语句开始。高亮行尚未执行，函数返回事件会单独标注。支持主线程中的本页 Python 代码。每次会话最长 10 分钟，CPU 60 秒、内存 512 MB；无网络，临时文件在结束后清理。';if(language==='rust'){$('stdin').placeholder='std::io::stdin() 读取的内容；运行前填写。';$('input-label').textContent='程序输入 · std::io::stdin()';$('help').textContent='Rust 2024：输入含 fn main() 的完整单文件程序。先编译再运行；支持断点、单步与变量，调试主要针对本页代码。依赖已离线预编译，用 use 引入。Plotters 输出到 figures/1.png 至 4.png 可显示图像。编译与运行各限 CPU 120 秒，会话最长 10 分钟；无网络，结束后清理临时文件。';}for(const id of ['debug','continue','next','step','out','stack','scope'])$(id).hidden=!supportsDebug();
$('stdin').closest('details').hidden=!supportsDebug()&&!['c','cpp','rustwasm'].includes(language);$('editor-hint').textContent=supportsDebug()?'行号设断点 · Ctrl+Space 补全 · F12 定义':'Ctrl+Enter 运行 · Ctrl+Space 补全 · 方括号传参';
if(language==='wolfram'){$('help').textContent='使用 Wolfram Language：函数用方括号，等式用 ==，多条语句用分号分隔。最后表达式和 Print 显示结果；图形最多 4 张，支持公式与计算后变量。每次独立内核，计算限 45 秒；文件、网络与外部程序未开放。暂不支持断点或单步。';breaks.clear();}
if(language==='javascript'){$('editor-hint').textContent='Ctrl+Enter 运行 · Ctrl+Space 基础补全 · F12 本格定义';$('help').textContent='JavaScript 在浏览器独立线程中运行，每次使用新环境。支持 console.log / print、末尾表达式与变量查看；运行限 10 秒，可手动停止。无书页 DOM、文件和网络访问。不支持模块导入、顶层 await、断点和单步；习题工作台可跨格保留变量。';breaks.clear();}
if(['c','cpp'].includes(language)){$('stdin').placeholder='scanf / std::cin 读取的文本，运行前填写。';$('input-label').textContent='程序输入 · stdin';$('editor-hint').textContent='Ctrl+Enter 编译运行 · Ctrl+Space 补全';$('help').textContent='原始 Clang/LLD 浏览器构建 8.0.1，支持 C17/C++17 常用语法和标准库。输入含 main 的完整程序，每次重新编译并独立运行；首次约 18.2 MiB 工具链按需下载并缓存，首次运行后启用 Clang 诊断和成员补全。预置 stdin 输入；加载限 120 秒，编译/链接各 60 秒，运行 10 秒，可停止。暂不支持异常、线程、系统网络、跨格变量、断点和变量调试，也不保证 C++20/23。';breaks.clear();}
if(language==='rustwasm'){$('stdin').placeholder='std::io::stdin 读取的文本，运行前填写。';$('input-label').textContent='程序输入 · stdin';$('editor-hint').textContent='Ctrl+Enter 编译运行 · Ctrl+Space 基础补全';$('help').textContent='Weblings 实验性 rustc 1.96.0-dev，edition 2024，支持 Rust 类型和借用检查及常用 std。每次输入完整 fn main 程序，独立编译为 WASM 并在浏览器运行。首次运行按需下载约 41.3 MiB；随后启用 rustc 诊断，补全为基础候选，未集成 rust-analyzer。输入在运行前填写。不支持外部 crates、Cargo、线程、网络、真实文件、断点单步及跨格变量。加载限 180 秒，编译限 120 秒，运行限 10 秒，可中断。';breaks.clear();}
if(language==='typescript'){$('editor-hint').textContent='Ctrl+Enter 运行 · Ctrl+Space 类型补全 · F12 本格定义';$('help').textContent='TypeScript 编译器按需加载，在浏览器先进行严格类型检查，再执行 JavaScript。支持接口、泛型、枚举与 ES2022 标准对象，错误会阻止运行。计算限 10 秒，可手动停止；无 DOM、文件、联网、npm、模块导入、顶层 await 或断点单步。实验室每次新环境；习题工作台跨格保留变量和成功执行的类型声明，let/const 同名重声明需重启内核。';breaks.clear();}
if(language==='pyodide'){$('editor-hint').textContent='Ctrl+Enter 运行 · Ctrl+Space 补全 · F12 本格定义';$('help').textContent='Python 在浏览器独立线程运行。七个常用库按 import 加载并由浏览器缓存；Matplotlib 用 plt.show() 或在单元格结束后自动显示图像。运行前基础补全，运行后提供 Jedi 补全与语法检查。代码实验室每次新环境，习题工作台跨格保留变量。依赖加载限 120 秒，计算限 60 秒，可手动停止；停止或刷新会清空变量。仅可下载本地预置包，不支持任意联网、断点、单步或交互 input()。';breaks.clear();}
document.getElementById('ba-python-footer').textContent=info.name+(language==='wolfram'?' · 本机数学内核':' · 独立执行环境');refreshBlocks();}
function selectLanguage(next){if(!languages[next]||next===language)return true;if(!available(next)){status('此语言的计算服务未连接。');$('language').value=language;return false;}if(busy||active()||connecting){$('language').value=language;status('请先停止当前运行，再切换语言。');return false;}save();keepSession();clearTimeout(timer);epoch++;jsKernel?.reset();jsKernel=null;codeEditor?.destroy();codeEditor=null;editorLoading=null;editor.hidden=false;editor.parentElement.classList.remove('ba-cm-mounted');language=next;storageKeys();restore();state=null;lastRevision=-1;ready=false;failures=0;pendingReplacement=null;$('replace').hidden=true;$('signature').hidden=true;$('output').textContent='运行后在这里查看结果。';$('figures').replaceChildren();$('figures').hidden=true;renderFormulas({});$('libraries').hidden=true;$('runtime').textContent='连接后显示环境';try{localStorage.setItem('book-assistant:code:language',language);}catch{}languageUI();renderVariables();drawGutter();if(visible())connect();return true;}
$('language').onchange=()=>selectLanguage($('language').value);
function updateAvailability(){capabilities?.apply($('language'),Object.fromEntries(Object.entries(languages).map(([l,v])=>[l,['c','cpp'].includes(l)?v.name+' · 浏览器':l==='typescript'?'TypeScript · 浏览器':l==='javascript'?'JavaScript · 浏览器':l==='python'?'Python · 本机':l==='rust'?'Rust · 本机':l==='rustwasm'?'Rust · 浏览器（实验性）':v.name])));if(!available(language))ready=false;document.querySelectorAll('.ba-python-import[data-language]').forEach(b=>{b.disabled=!available(b.dataset.language);b.title=capabilities?.info(b.dataset.language)?.detail||'';});controls();}
document.addEventListener('book-assistant:code-capabilities',()=>{const wasReady=ready;updateAvailability();if(!connecting&&visible()){if(!available(language)&&!editor.value.trim()&&!session&&!active()&&capabilities?.fallback())selectLanguage(capabilities.fallback());else if(!wasReady&&available(language)&&!active())connect();}});
const blocks=[];
document.querySelectorAll('main pre code').forEach(code=>{const match=code.className.match(/(?:language-|lang-)(python|py|julia|jl|rust|rs|wolfram|mathematica|wl|wls|cpp|c\+\+|cxx|cc|c|typescript|ts|javascript|js)(?:\s|$)/i);if(!match)return;const lang=/^(cpp|c\+\+|cxx|cc)$/i.test(match[1])?'cpp':/^c$/i.test(match[1])?'c':/^(typescript|ts)$/i.test(match[1])?'typescript':/^(javascript|js)$/i.test(match[1])?'javascript':/^(wolfram|mathematica|wl|wls)$/i.test(match[1])?'wolfram':/^(julia|jl)$/i.test(match[1])?'julia':/^(rust|rs)$/i.test(match[1])?'rust':'python',value=code.textContent;if(!value.trim())return;const title=value.trim().split('\n').find(s=>s.trim()&&!s.trim().startsWith('#'))||value.trim().split('\n')[0];blocks.push({language:lang,value,title});const button=document.createElement('button');button.type='button';button.className='ba-python-import';button.dataset.readAloud='ignore';button.dataset.language=lang;button.textContent='在助手中运行 '+languages[lang].name;button.onclick=()=>{if(!selectLanguage(lang))return;document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'python'}}));loadCode(value);};code.closest('pre').after(button);});
function refreshBlocks(){$('blocks').replaceChildren(new Option('本页 '+languageName()+' 代码',''));let count=0;blocks.forEach((b,i)=>{if(b.language===(language==='pyodide'?'python':language==='rustwasm'?'rust':language)){count++;$('blocks').add(new Option(`代码 ${count} · ${b.title.slice(0,65)}`,String(i)));}});if(!count)$('blocks').options[0].textContent='本页没有标记为 '+languageName()+' 的代码';}
$('load').onclick=()=>{const value=$('blocks').value;if(value!=='')loadCode(blocks[Number(value)].value);};
window.BookAssistantCode={prepare({code,language:next='pyodide'}){
 if(typeof code!=='string'||code.length>60000||!languages[next])throw Error('代码或运行环境无效。');
 if(busy||active())throw Error('实验室正在运行，请先停止当前任务。');
 if(!available(next))throw Error('所选运行环境正在等待计算服务，请检查实验室状态。');
 if(!selectLanguage(next))throw Error('请在实验室检查运行环境和当前任务。');
 document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:'python'}}));loadCode(code);
 return {prepared:true,pending:!$('replace').hidden};
}};
languageUI();
document.addEventListener('book-assistant:feature',e=>{if(e.detail.feature==='python'&&e.detail.open)connect();});
// Navigation keeps the session resumable; the server enforces expiry even if this tab is gone.
addEventListener('pagehide',()=>{clearTimeout(timer);jsKernel?.reset();save();});drawGutter();updateAvailability();
})();
