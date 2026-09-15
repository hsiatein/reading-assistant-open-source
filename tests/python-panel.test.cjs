const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<6;i++)await turn();}
function fixture({draft=null,session=null}={}){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const dom=new JSDOM(`<main><h1>示例</h1><pre><code class="language-python">x = 1\nprint(x)</code></pre><pre><code class="language-js">alert(1)</code></pre></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"测试书","chapter":"ch.html"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,requests=[];
  if(draft)w.localStorage.setItem('book-assistant:python:draft:sample:ch.html',JSON.stringify(draft));
  if(session)w.sessionStorage.setItem('book-assistant:python:session:sample:ch.html',session);
  let current={id:'a'.repeat(32),state:'paused',line:1,revision:1,stack:[{name:'<module>',line:1}],locals:[{name:'x',type:'str',value:'<img src=x onerror=alert(1)>'}],globals:[],output:'输出',detail:''};
  w.fetch=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});if(url.endsWith('/python/status'))return {ok:true,json:async()=>({ready:true,python:'3.12',libraries:['NumPy']})};if(url.includes('/python/sessions')){if(body?.action==='stop')current={...current,state:'stopped',revision:current.revision+1};return {ok:true,json:async()=>({...current})};}throw new Error('unexpected API: '+url);};
  w.eval(fs.readFileSync(path.join(root,'app/panel.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'app/python-panel.js'),'utf8'));
  const $=id=>w.document.getElementById('ba-python-'+id);
  const open=()=>{w.document.getElementById('ba-tab-python').click();w.document.getElementById('ba-open').click();};
  return {w,$,requests,open,close:()=>w.close()};
}
test('Python tab connects without login, only on open and without automatic code execution',async()=>{
  const f=fixture();try{assert.equal(f.requests.length,0);f.open();await settle();assert.deepEqual(f.requests.map(r=>r.url),['/_assist/python/status']);assert.equal(f.$('run').disabled,false);assert.equal(f.w.document.querySelectorAll('.ba-python-import').length,1);assert.equal(f.w.document.querySelectorAll('[role="tab"]').length,5);assert.equal(f.w.document.querySelectorAll('input[type="password"]').length,0);assert.equal(f.w.document.cookie,'');}finally{f.close();}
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

