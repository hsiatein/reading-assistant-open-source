const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<6;i++)await turn();}
test('editor code import protects a changed draft and waits for explicit execution',async()=>{
 const f=fixture({offline:true,pyodide:true,language:'pyodide'});try{
  f.w.BookAssistantCode.prepare({language:'pyodide',code:'print(1)'});f.$('code').value='print(2)';f.$('code').dispatchEvent(new f.w.Event('input'));
  assert.equal(f.w.BookAssistantCode.prepare({language:'pyodide',code:'print(3)'}).pending,true);assert.equal(f.$('code').value,'print(2)');
  assert.equal(f.browserCalls.length,0);f.$('replace-yes').click();assert.equal(f.$('code').value,'print(3)');
  assert.throws(()=>f.w.BookAssistantCode.prepare({language:'python',code:'x=1'}),/等待/);
  await settle();
 }finally{f.close();}
});
function fixture({draft=null,session=null,language=null,rustBlock=false,wolframBlock=false,offline=false,pyodide=false,clang=false,rustwasm=false}={}){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const dom=new JSDOM(`<main><h1>示例</h1><pre><code class="language-python">x = 1\nprint(x)</code></pre><pre><code class="language-js">alert(1)</code></pre></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"测试书","chapter":"ch.html"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,requests=[];
  const browserCalls=[];
  if(offline)w.BookCodeCapabilities={ready:l=>['javascript','typescript'].includes(l)||clang&&['c','cpp'].includes(l)||rustwasm&&l==='rustwasm'||pyodide&&l==='pyodide',fallback:()=> 'javascript',refresh:async()=>{},info:()=>({detail:'计算服务未连接'}),apply:(select,labels)=>{for(const o of select.options)o.disabled=!(['javascript','typescript'].includes(o.value)||clang&&['c','cpp'].includes(o.value)||rustwasm&&o.value==='rustwasm'||pyodide&&o.value==='pyodide');},engine:async()=>({analysis:()=>({items:[]}),create:()=>({reset(){},stop(){},run:async source=>{browserCalls.push(source);return {status:'finished',outputs:[{type:'stream',text:'42'}],variables:[{name:'answer',type:'number',value:'42'}],detail:''};}})})};
  if(language)w.localStorage.setItem('book-assistant:code:language',language);
  const juliaBlock=w.document.createElement('pre');juliaBlock.innerHTML='<code class="language-julia">x = [1, 2]\nprintln(sum(x))</code>';w.document.querySelector('main').append(juliaBlock);
  if(rustBlock){const block=w.document.createElement('pre');block.innerHTML='<code class="language-rust">fn main() { println!("Rust"); }</code>';w.document.querySelector('main').append(block);}
  if(wolframBlock){const block=w.document.createElement('pre');block.innerHTML='<code class="language-wolfram">Integrate[Sin[x], x]</code>';w.document.querySelector('main').append(block);}
  if(draft)w.localStorage.setItem('book-assistant:python:draft:sample:ch.html',JSON.stringify(draft));
  if(session)w.sessionStorage.setItem('book-assistant:python:session:sample:ch.html',session);
  let current={id:'a'.repeat(32),state:'paused',line:1,revision:1,stack:[{name:'<module>',line:1}],locals:[{name:'x',type:'str',value:'<img src=x onerror=alert(1)>'}],globals:[],output:'输出',detail:''};
  w.fetch=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});if(url.endsWith('/wolfram/status'))return {ok:true,json:async()=>({ready:true,wolfram:'13.0',libraries:['符号计算']})};if(url.includes('/wolfram/sessions'))return {ok:true,json:async()=>({...current,state:'finished',figures:[1],formula_html:'<p>$$2x$$</p>'})};if(url.endsWith('/rust/status'))return {ok:true,json:async()=>({ready:true,rust:'1.98.1',libraries:['std','nalgebra 0.33.3','serde_json 1.0.151']})};if(url.endsWith('/julia/status'))return {ok:true,json:async()=>({ready:true,julia:'1.10.12',libraries:['LinearAlgebra','Plots']})};if(url.endsWith('/python/status'))return {ok:true,json:async()=>({ready:true,python:'3.12',libraries:['NumPy']})};if(/\/(python|julia|rust)\/sessions/.test(url)){if(body?.action==='stop')current={...current,state:'stopped',revision:current.revision+1};return {ok:true,json:async()=>({...current})};}throw new Error('unexpected API: '+url);};
  w.eval(fs.readFileSync(path.join(root,'app/panel.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'app/python-panel.js'),'utf8'));
  const $=id=>w.document.getElementById('ba-python-'+id);
  const open=()=>{w.document.getElementById('ba-tab-lab').click();w.document.getElementById('ba-open').click();};
  return {w,$,requests,browserCalls,open,close:()=>w.close()};
}
test('Python tab connects without login, only on open and without automatic code execution',async()=>{
  const f=fixture();try{assert.equal(f.requests.length,0);f.open();await settle();assert.deepEqual(f.requests.map(r=>r.url),['/_assist/python/status']);assert.equal(f.$('run').disabled,false);assert.equal(f.w.document.querySelectorAll('.ba-python-import').length,3);assert.equal(f.w.document.querySelectorAll('[role="tab"]').length,7);assert.equal(f.w.document.querySelectorAll('input[type="password"]').length,0);assert.equal(f.w.document.cookie,'');}finally{f.close();}
});

test('empty laboratory falls back to browser JavaScript and never requests a PC execution',async()=>{
  const f=fixture({offline:true});try{
    f.open();await settle();assert.equal(f.$('language').value,'javascript');assert.equal(f.$('code').value,'');
    assert.deepEqual([...f.$('language').options].filter(o=>!o.disabled).map(o=>o.value),['typescript','javascript']);assert.equal(f.$('debug').hidden,true);
    f.$('code').value='const answer = 42; answer';f.$('code').dispatchEvent(new f.w.Event('input'));f.$('run').click();await settle();
    assert.deepEqual(f.browserCalls,['const answer = 42; answer']);assert.equal(f.requests.length,0);assert.equal(f.$('output').textContent,'42');assert.match(f.$('vars').textContent,/answer.*42/);
  }finally{f.close();}
});

test('unavailable existing Python drafts retain their language until the reader switches',async()=>{
  const f=fixture({offline:true,draft:{code:'keep_me = 42',breakpoints:[],stdin:'',cleanCode:''}});try{
    f.open();await settle();assert.equal(f.$('language').value,'python');assert.equal(f.$('run').disabled,true);assert.equal(f.$('code').value,'keep_me = 42');
    f.$('language').value='javascript';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();assert.equal(f.$('code').value,'');
    assert.equal(JSON.parse(f.w.localStorage.getItem('book-assistant:python:draft:sample:ch.html')).code,'keep_me = 42');
  }finally{f.close();}
});

test('editor keys do not trigger mdBook navigation and consumed Escape keeps the panel open',async()=>{
  const f=fixture();try{
    f.open();await settle();let bookKeys=0;
    f.w.document.addEventListener('keydown',()=>bookKeys++);
    for(const key of ['ArrowLeft','ArrowRight','Home','End'])f.$('code').dispatchEvent(new f.w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    assert.equal(bookKeys,0);
    const escape=new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});escape.preventDefault();f.$('code').dispatchEvent(escape);
    assert.equal(f.w.document.getElementById('ba-panel').hidden,false);
    f.$('code').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.equal(f.w.document.getElementById('ba-panel').hidden,true);
  }finally{f.close();}
});
test('import preserves edited drafts until replacement and persists breakpoints',async()=>{
  const f=fixture();try{f.$('code').value='local_draft = 42';f.$('code').dispatchEvent(new f.w.Event('input'));f.w.document.querySelector('.ba-python-import').click();await settle();assert.equal(f.$('replace').hidden,false);assert.equal(f.$('code').value,'local_draft = 42');f.$('replace-yes').click();assert.equal(f.$('code').value,'x = 1\nprint(x)');f.$('gutter').querySelector('[data-line="2"]').click();assert.equal(f.$('gutter').querySelector('[data-line="2"]').getAttribute('aria-pressed'),'true');const draft=JSON.parse(f.w.localStorage.getItem('book-assistant:python:draft:sample:ch.html'));assert.deepEqual(draft.breakpoints,[2]);assert.equal(f.requests.filter(r=>r.body?.code).length,0);}finally{f.close();}
});

test('library list and pandas example preserve edited drafts until replacement',async()=>{
  const f=fixture();try{
    f.open();await settle();assert.equal(f.$('libraries').hidden,false);assert.match(f.$('library-list').textContent,/import numpy as np/);
    f.$('code').value='keep_my_work = 42';f.$('code').dispatchEvent(new f.w.Event('input'));
    f.$('data-example').click();assert.equal(f.$('code').value,'keep_my_work = 42');assert.equal(f.$('replace').hidden,false);
    f.$('replace-yes').click();assert.match(f.$('code').value,/import pandas as pd/);assert.match(f.$('code').value,/groupby/);
    assert.equal(f.$('gutter').querySelector('[data-line="6"]').getAttribute('aria-pressed'),'true');
    assert.equal(f.requests.filter(r=>r.body?.code).length,0);
    f.$('debug').click();await settle();assert.equal(f.$('data-example').disabled,true);
  }finally{f.close();}
});
test('debugger locks running code, shows safe variables and sends step/stop commands',async()=>{
  const f=fixture({draft:{code:'x = 1\nprint(x)',breakpoints:[],stdin:'',cleanCode:''}});try{f.open();await settle();f.$('debug').click();await settle();assert.equal(f.requests.find(r=>r.body?.code).body.mode,'debug');assert.equal(f.$('code').readOnly,true);assert.equal(f.$('step').disabled,false);assert.match(f.$('vars').textContent,/<img src=x/);assert.equal(f.$('vars').querySelectorAll('img').length,0);f.$('next').click();await settle();assert.equal(f.requests.at(-1).body.action,'next');f.$('stop').click();await settle();assert.equal(f.$('code').readOnly,false);assert.equal(f.$('next').disabled,true);assert.equal(f.$('run').disabled,false);f.$('code').value='new_code = 3';f.$('code').dispatchEvent(new f.w.Event('input'));assert.equal(f.w.sessionStorage.getItem('book-assistant:python:session:sample:ch.html'),null);}finally{f.close();}
});

test('legacy default cleanup preserves edited code, breakpoints, input and associated sessions',()=>{
  const code=`def lerp(a, b, t):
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
  const draft={code,cleanCode:code,breakpoints:[7],stdin:''};
  const fresh=fixture();try{assert.equal(fresh.$('code').value,'');assert.equal(fresh.$('gutter').querySelectorAll('.has-break').length,0);assert.equal(fresh.$('example'),null);}finally{fresh.close();}
  const old=fixture({draft});try{assert.equal(old.$('code').value,'');assert.equal(old.w.localStorage.getItem('book-assistant:python:draft:sample:ch.html'),null);}finally{old.close();}
  for(const options of [{draft:{...draft,code:code+'# 我的修改'}},{draft:{...draft,breakpoints:[5]}},{draft:{...draft,stdin:'1'}},{draft,session:'a'.repeat(32)}]){
    const f=fixture(options);try{assert.equal(f.$('code').value,options.draft.code);assert.equal(f.$('stdin').value,options.draft.stdin);assert.deepEqual(JSON.parse(f.w.localStorage.getItem('book-assistant:python:draft:sample:ch.html')),options.draft);}finally{f.close();}
  }
});



test('Julia keeps separate drafts and routes execution and debugging to Julia',async()=>{
  const f=fixture();try{
    f.open();await settle();f.$('code').value='python_work = 42';f.$('code').dispatchEvent(new f.w.Event('input'));
    f.$('language').value='julia';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('code').value,'');assert.equal(f.$('filename').textContent,'main.jl');
    assert.match(f.$('library-list').textContent,/using LinearAlgebra/);assert.equal(f.requests.at(-1).url,'/_assist/julia/status');
    f.$('code').value='A = [1 2; 3 4]';f.$('code').dispatchEvent(new f.w.Event('input'));
    f.$('language').value='python';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('code').value,'python_work = 42');
    f.$('language').value='julia';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('code').value,'A = [1 2; 3 4]');assert.equal(f.requests.filter(r=>r.body?.code).length,0);
    f.$('run').click();await settle();assert.equal(f.requests.at(-1).url,'/_assist/julia/sessions');assert.equal(f.$('language').disabled,true);
    f.$('next').click();await settle();assert.match(f.requests.at(-1).url,/julia\/sessions\/.+\/command/);
  }finally{f.close();}
});
test('Julia imports and examples respect modified drafts',async()=>{
  const f=fixture();try{
    [...f.w.document.querySelectorAll('.ba-python-import')].find(b=>b.textContent.includes('Julia')).click();await settle();
    assert.equal(f.$('language').value,'julia');assert.equal(f.$('code').value,'x = [1, 2]\nprintln(sum(x))');
    f.$('code').value='my_work = 123';f.$('code').dispatchEvent(new f.w.Event('input'));f.$('data-example').click();
    assert.equal(f.$('code').value,'my_work = 123');assert.equal(f.$('replace').hidden,false);f.$('replace-yes').click();
    assert.ok(f.$('code').value.includes('A \\ b'));assert.match(f.$('code').value,/display\(p\)/);
    assert.equal(f.requests.filter(r=>r.body?.code).length,0);
  }finally{f.close();}
});
test('saved Julia preference reconnects without executing code',async()=>{
  const f=fixture({language:'julia'});try{f.open();await settle();assert.equal(f.$('language').value,'julia');assert.equal(f.$('code').value,'');assert.deepEqual(f.requests.map(r=>r.url),['/_assist/julia/status']);}finally{f.close();}
});


test('Rust starts blank, imports matching code and keeps drafts isolated',async()=>{
  const f=fixture({language:'rust',rustBlock:true});try{
    f.open();await settle();assert.equal(f.$('code').value,'');assert.equal(f.$('filename').textContent,'main.rs');
    assert.deepEqual(f.requests.map(r=>r.url),['/_assist/rust/status']);assert.match(f.$('library-list').textContent,/use nalgebra/);
    [...f.w.document.querySelectorAll('.ba-python-import')].find(b=>b.textContent.includes('Rust')).click();await settle();
    assert.match(f.$('code').value,/fn main/);assert.equal(f.requests.filter(r=>r.body?.code).length,0);
    f.$('code').value='fn main() { let private_work = 42; }';f.$('code').dispatchEvent(new f.w.Event('input'));
    f.$('data-example').click();assert.equal(f.$('replace').hidden,false);f.$('replace-no').click();
    f.$('language').value='python';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();assert.equal(f.$('code').value,'');
    f.$('language').value='rust';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();assert.match(f.$('code').value,/private_work/);
    f.$('debug').click();await settle();assert.equal(f.requests.at(-1).url,'/_assist/rust/sessions');assert.equal(f.$('language').disabled,true);
    f.$('step').click();await settle();assert.match(f.requests.at(-1).url,/rust\/sessions\/.+\/command/);assert.equal(f.requests.at(-1).body.action,'step');
    f.$('stop').click();await settle();assert.equal(f.$('language').disabled,false);
  }finally{f.close();}
});


test('Wolfram stays blank until requested, separates drafts and renders saved formula and figure results',async()=>{
  const f=fixture({language:'wolfram',wolframBlock:true});try{
    f.open();await settle();assert.equal(f.$('code').value,'');assert.equal(f.$('filename').textContent,'main.wl');
    assert.deepEqual(f.requests.map(r=>r.url),['/_assist/wolfram/status']);
    assert.equal(f.$('debug').hidden,true);assert.equal(f.$('step').hidden,true);assert.equal(f.$('stdin').closest('details').hidden,true);
    [...f.w.document.querySelectorAll('.ba-python-import')].find(b=>b.textContent.includes('Wolfram')).click();await settle();
    assert.equal(f.$('code').value,'Integrate[Sin[x], x]');assert.equal(f.requests.filter(r=>r.body?.code).length,0);
    f.$('run').click();await settle();const run=f.requests.find(r=>r.body?.code);
    assert.equal(run.url,'/_assist/wolfram/sessions');assert.deepEqual(run.body.breakpoints,[]);assert.equal(run.body.mode,'run');
    assert.equal(f.$('formulas').textContent,'$$2x$$');assert.match(f.$('figures').querySelector('img').src,/wolfram\/sessions\/a+\/figures\/1$/);
    f.$('language').value='python';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('debug').hidden,false);assert.equal(f.$('code').value,'');assert.equal(f.$('formulas').hidden,true);
    f.$('language').value='wolfram';f.$('language').dispatchEvent(new f.w.Event('change'));await settle();assert.equal(f.$('code').value,'Integrate[Sin[x], x]');
  }finally{f.close();}
});

test('browser Python laboratory is blank, separate from PC drafts and has no debugger',async()=>{
  const f=fixture({offline:true,pyodide:true,language:'pyodide',draft:{code:'private_pc_value=5'}});try{
    f.open();await settle();assert.equal(f.$('language').value,'pyodide');assert.equal(f.$('code').value,'');
    assert.equal(f.$('debug').hidden,true);assert.match(f.$('library-list').textContent,/Matplotlib/);
    f.$('code').value='answer = 42\nanswer';f.$('code').dispatchEvent(new f.w.Event('input'));f.$('run').click();await settle();
    assert.equal(f.requests.length,0);assert.equal(f.$('output').textContent,'42');
    assert.equal(JSON.parse(f.w.localStorage.getItem('book-assistant:python:draft:sample:ch.html')).code,'private_pc_value=5');
  }finally{f.close();}
});

test('TypeScript laboratory stays blank by default and executes in browser when PC is offline',async()=>{
  const f=fixture({offline:true,language:'typescript'});try{
    f.open();await settle();assert.equal(f.$('language').value,'typescript');assert.equal(f.$('code').value,'');
    assert.equal(f.$('debug').hidden,true);const code='const answer: number = 42; answer';
    f.$('code').value=code;f.$('code').dispatchEvent(new f.w.Event('input'));f.$('run').click();await settle();
    assert.deepEqual(f.browserCalls,[code]);assert.equal(f.requests.length,0);assert.equal(f.$('output').textContent,'42');
  }finally{f.close();}
});

for(const language of ['c','cpp'])test(language+' laboratory defaults blank and offers stdin without debugger',async()=>{
  const f=fixture({offline:true,clang:true,language});try{
    f.open();await settle();assert.equal(f.$('language').value,language);assert.equal(f.$('code').value,'');assert.equal(f.$('stdin').closest('details').hidden,false);assert.equal(f.$('debug').hidden,true);
    const code='int main(){return 0;}';f.$('code').value=code;f.$('code').dispatchEvent(new f.w.Event('input'));f.$('run').click();await settle();assert.deepEqual(f.browserCalls,[code]);assert.equal(f.requests.length,0);
  }finally{f.close();}
});

for(const language of ['rustwasm'])test(language+' laboratory defaults blank and offers stdin without debugger',async()=>{
  const f=fixture({offline:true,rustwasm:true,language});try{
    f.open();await settle();assert.equal(f.$('language').value,language);assert.equal(f.$('code').value,'');assert.equal(f.$('stdin').closest('details').hidden,false);assert.equal(f.$('debug').hidden,true);
    const code='fn main(){}';f.$('code').value=code;f.$('code').dispatchEvent(new f.w.Event('input'));f.$('run').click();await settle();assert.deepEqual(f.browserCalls,[code]);assert.equal(f.requests.length,0);
  }finally{f.close();}
});
