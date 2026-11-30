const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.join(__dirname,'../app/notebooks.js'),'utf8');
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
const copy=x=>JSON.parse(JSON.stringify(x));
async function fixture({existing=true,outputs={},draft=null,realEditor=false,rendered=false,typst=false,offline=false,browserCell=false,mixed=false,pyodide=false,typescript=false,clang=null,rustwasm=false,initialDocument=null,grades=[],replyFails=false}={}){
  const dom=new JSDOM('<main><p id="before">题目原文</p><p id="after">下一段</p></main><script id="book-assistant-context" type="application/json">{"book":"sample","chapter":"a.html"}</script>',{url:'http://reader.test/b/sample/a.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[],timers=new Map();let tick=0;
  const availability={javascript:true,typescript:true,pyodide,c:!!clang,cpp:!!clang,rustwasm,python:!offline,julia:!offline,rust:!offline,wolfram:!offline,verilator:!offline,modelica:!offline,renode:!offline,circuitjs:!offline},browserCalls=[];
  if(offline||browserCell||mixed||pyodide)w.BookCodeCapabilities={ready:l=>!!availability[l],fallback:()=> 'javascript',info:()=>({detail:'未连接'}),refresh:async()=>{},apply:(select,labels)=>{for(const o of select.options)o.disabled=!availability[o.value];},engine:async()=>({analysis:()=>({items:[]}),create:()=>({run:async source=>{browserCalls.push(source);return {status:'finished',outputs:[{type:'stream',text:'42\n'}],count:browserCalls.length,generation:'f'.repeat(32)};},state:()=>({state:'idle',count:browserCalls.length,generation:'f'.repeat(32)}),reset(){},stop(){}})})};
  w.setTimeout=(fn,delay)=>{timers.set(++tick,{fn,delay});return tick;};w.clearTimeout=id=>timers.delete(id);
  w.HTMLElement.prototype.scrollIntoView=()=>{};w.confirm=()=>true;w.alert=()=>{};
  w.BookPythonEditor={create:()=>({destroy(){},complete(){},focus(){}})};
  if(realEditor){
    w.Range.prototype.getClientRects=()=>[];
    w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});
    w.eval(fs.readFileSync(path.join(__dirname,'../app/vendor/python-editor.js'),'utf8'));
    w.eval(fs.readFileSync(path.join(__dirname,'../app/typst-editor.js'),'utf8'));
  }
  // Book handlers load before the assistant and omit contenteditable from their input check.
  const pageKeys=[];
  for(const type of ['keydown','keypress','keyup'])w.document.addEventListener(type,e=>{
    if(!/INPUT|TEXTAREA|SELECT/.test(e.target.nodeName)&&['s','/','?','ArrowLeft','ArrowRight','Escape'].includes(e.key)){pageKeys.push(type+':'+e.key);e.preventDefault();}
  });
  const anchor={version:1,block_id:'before',index:0,quote:'题目原文',edge:'after',dy:0,ratio:1,x:.5,fallback_y:0};
  let provider,drag;
  w.BookAssistantAnchors={target:()=>w.document.getElementById('before'),pick:()=>copy(anchor),targets:()=>[]};
  w.BookAssistantContextMenu={register:(name,p)=>{if(name==='notebook')provider=p;}};
  w.BookAssistantDiscussionDrag={install:args=>{drag=args;}};
  const key='a'.repeat(32),first='b'.repeat(32),second='c'.repeat(32);
  let row={id:key,book:'sample',chapter:'a.html',revision:1,document:{title:'测试习题',prompt:'求解',anchor,collapsed:false,cells:[{id:first,kind:'code',language:'python',source:'x = 40',folded:false},{id:second,kind:'markdown',language:'python',source:'推导 $a_b$',folded:false}]},outputs,grades:[],batch:null,shared:[]};
  row.document.cells[1].preview=rendered;if(typst)row.document.cells[1].kind='typst';
  if(browserCell||mixed){row.document.cells[0].language=rustwasm?'rustwasm':clang|| (typescript?'typescript':pyodide?'pyodide':'javascript');row.document.cells[0].source='40 + 2';}
  if(mixed){row.document.cells[1].kind='code';row.document.cells[1].source='print(43)';}
  if(initialDocument)row.document=copy(initialDocument);
  row.grades=copy(grades);
  if(draft)w.localStorage.setItem('book-assistant:notebook:draft:'+key,JSON.stringify({revision:1,document:{...copy(row.document),prompt:draft}}));
  w.fetch=async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):undefined;calls.push({url,body,options});let data={},ok=true;
    if(url.includes('/notebooks?'))data=existing?[copy(row)]:[];
    else if(url.endsWith('/kernels'))data={python:{state:'idle',generation:'live',count:1},julia:{state:'absent'},rust:{state:'absent'},wolfram:{state:'absent'}};
    else if(url.endsWith('/sync')){if(mixed&&row.batch)row.batch.status='finished';data=copy(row);}
    else if(url.endsWith('/browser-runs')){data={id:body.id,cell:body.cell,language:row.document.cells.find(c=>c.id===body.cell).language,source:row.document.cells.find(c=>c.id===body.cell).source,status:body.result.status,result:{...body.result,runtime:'browser'},version:0};row.outputs[body.cell]=copy(data);}
    else if(url==='/_assist/notebooks'&&body){row={...row,id:body.id,document:body.document};data=copy(row);}
    else if(url==='/_assist/notebooks/'+row.id){if(body){if(body.revision!==row.revision){ok=false;data={detail:'工作台已在其他页面更新。'};}else{row.document=copy(body.document);row.revision++;data={revision:row.revision};}}else data=copy(row);}
    else if(url.endsWith('/run')){row.batch={id:'d'.repeat(32),status:'running'};data=copy(row.batch);}
    else if(url.endsWith('/stop')){row.batch={id:'d'.repeat(32),status:'interrupted'};data=copy(row.batch);}
    else if(url.endsWith('/grade')){row.grades=[{id:'e'.repeat(32),revision:row.revision,status:'verifying',feedback:{}}];data={id:row.grades[0].id,status:row.grades[0].status};}
    else if(url.endsWith('/reply')){if(replyFails){ok=false;data={detail:'AI 暂时不可用'};}else{const parent=url.split('/').at(-2),previous=row.grades.find(g=>g.id===parent);data={id:'f'.repeat(32),revision:previous.revision,status:'running',reply_to:parent,question:body.question,feedback:{}};row.grades.unshift(copy(data));}}
    else if(url.endsWith('/markdown'))data={html:'<p>渲染后的公式 $a_b$</p>'};
    else if(url.endsWith('/typst'))data={key:'f'.repeat(64),pages:['/_assist/notebooks/typst/'+ 'f'.repeat(64)+'/0.svg'],warnings:''};
    return {ok,json:async()=>copy(data)};
  };
  w.eval(fs.readFileSync(path.join(__dirname,'../app/math-board.js'),'utf8'));w.eval(source);await settle();
  return {dom,w,calls,pageKeys,key,first,second,availability,browserCalls,get row(){return row;},provider:()=>provider,drag:()=>drag,
    find:text=>[...w.document.querySelectorAll('button')].find(n=>n.textContent===text),
    cell:id=>w.document.querySelector('[data-cell-id="'+id+'"]'),
    edit(node,text){node.value=text;node.dispatchEvent(new w.Event('input'));},
    async advance(delay){for(const [id,t]of [...timers])if(t.delay===delay){timers.delete(id);t.fn();}await settle();},
    close(){w.close();}};
}
test('right-click creation is explicit and inserts between original paragraphs with a blank answer',async()=>{
  const f=await fixture({existing:false});try{
    const chosen=f.provider().pick({target:f.w.document.getElementById('before'),x:10,y:10,text:'选中的题目'});
    assert.equal(f.w.document.querySelector('.ba-notebook'),null);
    await f.provider().run(chosen);await settle();
    const board=f.w.document.querySelector('.ba-notebook');assert.equal(board.previousElementSibling.id,'before');assert.equal(board.nextElementSibling.id,'after');
    const create=f.calls.find(c=>c.url==='/_assist/notebooks');assert.equal(create.body.document.prompt,'正上方该题');assert.equal(create.body.document.cells[0].source,'');assert.equal(create.body.document.cells[0].kind,'typst');
    assert.equal(board.querySelector('.ba-nb-problem').open,false);assert.equal(board.querySelector('.ba-nb-problem textarea').value,'正上方该题');
    assert.equal(create.options.headers['X-Book-Assistant'],'1');
    assert.equal(f.provider().pick({target:board,x:10,y:10,text:''}),null);
  }finally{f.close();}
});
test('math board cells remain blank initially, persist source, and keep their DOM when another cell is added',async()=>{
 const f=await fixture({offline:true});try{
  f.find('＋ 数学画板').click();await settle();
  const graph=f.w.document.querySelector('.ba-math-board'),cell=graph.closest('[data-cell-id]'),source=graph.querySelector('textarea');
  assert.equal(source.value,'');assert.equal(graph.querySelector('iframe'),null);
  f.edit(source,"board.create('point',[1,2],{id:'A'});");await f.advance(750);
  const saved=f.row.document.cells.find(c=>c.id===cell.dataset.cellId);assert.equal(saved.kind,'jsxgraph');assert.match(JSON.parse(saved.source).code,/point/);
  f.find('＋ 文本').click();await settle();assert.equal(f.w.document.querySelector('.ba-math-board'),graph);
  assert.equal(f.calls.filter(c=>/\/run$|\/math-board\/preview$/.test(c.url)).length,0);
  [...cell.querySelectorAll('button')].find(b=>b.textContent==='▶').click();await settle();assert.ok(f.calls.some(c=>c.url==='/_assist/math-board/preview'));
  f.find('请 AI 检查或补图').click();assert.equal(f.w.document.querySelector('.ba-nb-grading').open,true);assert.match(f.w.document.querySelector('[aria-label="给助教的补充问题"]').value,/JSXGraph/);
 }finally{f.close();}
});
test('editing marks old output stale and autosaves without executing code',async()=>{
  const cell='b'.repeat(32),f=await fixture({outputs:{[cell]:{id:'d'.repeat(32),source:'x = 40',language:'python',status:'finished',result:{count:1,generation:'live',outputs:[{type:'stream',text:'40',name:'stdout'}]}}}});
  try{const c=f.cell(cell);f.edit(c.querySelector('textarea'),'x = 41');assert.match(c.querySelector('.ba-nb-stale').textContent,/已修改/);assert.match(c.querySelector('.ba-nb-output').textContent,/40/);await f.advance(750);assert.equal(f.row.document.cells[0].source,'x = 41');assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);}finally{f.close();}
});
test('run saves pending edits before starting and displays busy execution status',async()=>{
  const f=await fixture();try{f.edit(f.cell(f.first).querySelector('textarea'),'x = 42');f.find('▶ 运行此格').click();await settle();const run=f.calls.findIndex(c=>c.url.endsWith('/run'));const save=f.calls.findIndex(c=>c.url.endsWith('/'+f.key)&&c.body);assert.ok(save>=0&&run>save);assert.equal(f.calls[run].body.revision,2);assert.equal(f.find('运行全部').disabled,true);assert.equal(f.find('■ 中断').disabled,false);f.find('■ 中断').click();await settle();assert.equal(f.find('运行全部').disabled,false);}finally{f.close();}
});
test('a changed server revision preserves the local draft and prevents silent overwrite',async()=>{
  const f=await fixture();try{f.edit(f.cell(f.first).querySelector('textarea'),'my unfinished work');f.row.revision=2;await f.advance(750);assert.equal(f.row.document.cells[0].source,'x = 40');assert.match(f.w.localStorage.getItem('book-assistant:notebook:draft:'+f.key),/my unfinished work/);assert.match(f.w.document.querySelector('.ba-nb-status').textContent,/其他页面/);}finally{f.close();}
});
test('grade submission uses current revision and does not change the answer',async()=>{
  const f=await fixture();try{f.find('提交快照，请 AI 批改').click();await settle();const sent=f.calls.find(c=>c.url.endsWith('/grade'));assert.equal(sent.body.revision,1);assert.equal(sent.body.verify,true);assert.equal(sent.body.solution,false);assert.equal(f.row.document.cells[0].source,'x = 40');}finally{f.close();}
});

test('collapsed grading submits current work and options without expanding or duplicating the request',async()=>{
  const f=await fixture();try{
    const grading=f.w.document.querySelector('.ba-nb-grading'),summary=grading.querySelector('summary'),quick=summary.querySelector('button');
    assert.equal(grading.open,false);assert.equal(quick.textContent,'请 AI 批改');
    f.edit(f.cell(f.first).querySelector('textarea'),'x = 42');
    grading.querySelectorAll('input')[0].checked=false;grading.querySelectorAll('input')[1].checked=true;
    f.edit(grading.querySelector('textarea'),'请检查第二种解法');
    quick.click();quick.click();f.find('提交快照，请 AI 批改').click();
    assert.equal(quick.disabled,true);assert.equal(quick.textContent,'提交中…');assert.equal(grading.open,false);
    await settle();const calls=f.calls.filter(c=>c.url.endsWith('/grade'));assert.equal(calls.length,1);
    assert.equal(calls[0].body.revision,2);assert.equal(calls[0].body.verify,false);assert.equal(calls[0].body.solution,true);assert.equal(calls[0].body.question,'请检查第二种解法');assert.equal(f.row.document.cells[0].source,'x = 42');
    assert.equal(grading.open,false);assert.equal(quick.textContent,'批改中…');assert.equal(quick.disabled,true);
    f.row.grades[0].status='completed';await f.advance(400);assert.equal(quick.disabled,false);assert.equal(quick.textContent,'请 AI 批改');
    summary.click();assert.equal(grading.open,true);summary.click();assert.equal(grading.open,false);
  }finally{f.close();}
});
test('collapse and paragraph dragging save layout without interrupting kernels',async()=>{
  const f=await fixture();try{
    const head=f.w.document.querySelector('.ba-nb-head'),heading=head.querySelector('.ba-nb-heading'),body=f.w.document.querySelector('.ba-nb-body');
    assert.equal(head.querySelector('input,[contenteditable="true"]'),null,'title is read-only');
    assert.equal(head.querySelector('.ba-nb-title').textContent,'测试习题','saved titles remain visible');
    assert.equal(f.find('收起'),undefined);assert.equal(f.find('展开'),undefined);
    head.querySelector('.ba-nb-title').click();await f.advance(750);
    assert.equal(f.row.document.collapsed,true);assert.equal(body.hidden,true);assert.equal(heading.getAttribute('aria-expanded'),'false');
    f.find('专注').click();assert.equal(body.hidden,true);f.find('退出专注').click();
    f.w.confirm=()=>false;f.find('删除工作台').click();assert.equal(body.hidden,true);
    f.drag().handle.click();assert.equal(body.hidden,true);
    head.querySelector('.ba-nb-head-actions').click();assert.equal(body.hidden,false,'non-button header gaps toggle');
    heading.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:' ',bubbles:true,cancelable:true}));assert.equal(body.hidden,true);
    heading.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));assert.equal(body.hidden,false);
    head.click();await f.advance(750);assert.equal(body.hidden,true);
    await f.drag().onMove({...f.row.document.anchor,edge:'before'});assert.equal(f.row.document.anchor.edge,'before');assert.equal(f.w.document.querySelector('.ba-notebook').nextElementSibling.id,'before');
    assert.equal(f.calls.filter(c=>/\/kernel$|\/stop$/.test(c.url)).length,0);
    f.row.document.collapsed=false;f.row.revision++;await f.advance(3000);
    assert.equal(body.hidden,false,'remote layout updates also update the header');assert.equal(heading.getAttribute('aria-expanded'),'true');
  }finally{f.close();}
});
test('code HTML output is rendered only in a sandbox without same-origin privilege',async()=>{
  const cell='b'.repeat(32),f=await fixture({outputs:{[cell]:{id:'d'.repeat(32),source:'x = 40',language:'python',status:'finished',result:{count:1,generation:'live',outputs:[{type:'display',data:{'text/html':'<script>steal()</script>'}}]}}}});
  try{const frame=f.cell(cell).querySelector('iframe');assert.equal(frame.getAttribute('sandbox'),'allow-scripts');assert.match(frame.src,/\/notebooks\/.+\/runs\/.+\/visual/);assert.equal(f.cell(cell).querySelector('script'),null);}finally{f.close();}
});
test('unsaved draft is restored and synced after revisiting the chapter',async()=>{
  const f=await fixture({draft:'恢复的题目草稿'});try{assert.equal(f.w.document.querySelector('.ba-nb-problem textarea').value,'恢复的题目草稿');await f.advance(1000);assert.equal(f.row.document.prompt,'恢复的题目草稿');}finally{f.close();}
});

test('delete stays accessible when collapsed, requires confirmation and preserves book paragraphs',async()=>{
  const f=await fixture();try{
    f.w.document.querySelector('.ba-nb-head').click();const remove=f.find('删除工作台');
    assert.ok(remove.closest('.ba-nb-head'));assert.equal(remove.closest('details,[hidden]'),null);
    f.w.confirm=()=>false;remove.click();await settle();assert.ok(f.w.document.querySelector('.ba-notebook'));assert.equal(f.calls.filter(c=>c.url.endsWith('/delete')).length,0);
    f.w.confirm=()=>true;remove.click();await settle();
    const deleted=f.calls.find(c=>c.url.endsWith('/delete'));assert.equal(deleted.body.revision,2);assert.equal(deleted.options.headers['X-Book-Assistant'],'1');
    assert.equal(f.w.document.querySelector('.ba-notebook'),null);assert.equal(f.w.document.getElementById('before').textContent,'题目原文');assert.equal(f.w.document.getElementById('after').textContent,'下一段');
  }finally{f.close();}
});

test('visible cell deletion can be undone without losing its answer',async()=>{
  const f=await fixture();try{
    const remove=[...f.cell(f.first).querySelectorAll('button')].find(n=>n.textContent==='删除此格');
    assert.ok(remove.closest('.ba-nb-cell-head'));assert.equal(remove.closest('details'),null);
    remove.click();await f.advance(750);assert.equal(f.cell(f.first),null);assert.equal(f.row.document.cells.length,1);
    f.find('撤销删格').click();await f.advance(750);assert.equal(f.row.document.cells[0].id,f.first);assert.equal(f.row.document.cells[0].source,'x = 40');assert.equal(f.calls.filter(c=>c.url.endsWith('/delete')).length,0);
  }finally{f.close();}
});

test('real code editor keys stay local while page shortcuts still work outside the workbench',async()=>{
  const f=await fixture({realEditor:true});try{
    const errors=[];f.w.console.error=(...args)=>errors.push(args);
    const editor=f.cell(f.first).querySelector('.cm-content');assert.ok(editor);editor.focus();
    for(const type of ['keydown','keypress','keyup'])for(const key of ['s','/','?','ArrowLeft','ArrowRight','Escape']){
      const event=new f.w.KeyboardEvent(type,{key,bubbles:true,cancelable:true});editor.dispatchEvent(event);
      if(['s','/','?'].includes(key))assert.equal(event.defaultPrevented,false,'typing '+key+' must not be blocked');
    }
    assert.deepEqual(f.pageKeys,[]);assert.deepEqual(errors,[],'editor shortcuts must not throw');
    editor.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));await settle();
    assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,1,'Ctrl+Enter still runs the cell');
    f.w.document.getElementById('before').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'/',bubbles:true,cancelable:true}));
    assert.deepEqual(f.pageKeys,['keydown:/']);
  }finally{f.close();}
});

test('real editor consumes Escape for completion and signature before exiting focus mode',async()=>{
  const f=await fixture({realEditor:true});try{
    f.find('专注').click();const node=f.w.document.querySelector('.ba-notebook'),cell=f.cell(f.first),editor=cell.querySelector('.cm-content');editor.focus();
    const press=()=>editor.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    f.find('补全').click();press();assert.ok(node.classList.contains('ba-nb-fullscreen'),'close pending completion first');
    const signature=cell.querySelector('.ba-python-signature');signature.hidden=false;press();assert.equal(signature.hidden,true);assert.ok(node.classList.contains('ba-nb-fullscreen'));
    press();assert.equal(node.classList.contains('ba-nb-fullscreen'),false);assert.ok(f.find('专注'));assert.deepEqual(f.pageKeys,[]);
  }finally{f.close();}
});

test('IME confirmation never runs the textarea cell or leaves focus mode',async()=>{
  const f=await fixture();try{
    f.find('专注').click();const node=f.w.document.querySelector('.ba-notebook'),textarea=f.cell(f.first).querySelector('textarea');
    for(const options of [{isComposing:true},{keyCode:229}]){
      for(const key of ['Enter','Escape'])textarea.dispatchEvent(new f.w.KeyboardEvent('keydown',{key,shiftKey:true,bubbles:true,cancelable:true,...options}));
    }
    await settle();assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);assert.ok(node.classList.contains('ba-nb-fullscreen'));
  }finally{f.close();}
});

test('Escape respects editor handlers and keeps the focus-mode button in sync',async()=>{
  const f=await fixture();try{
    f.find('专注').click();const node=f.w.document.querySelector('.ba-notebook'),textarea=f.cell(f.first).querySelector('textarea');
    textarea.addEventListener('keydown',e=>e.preventDefault(),{once:true});
    textarea.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.ok(node.classList.contains('ba-nb-fullscreen'));
    textarea.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.equal(node.classList.contains('ba-nb-fullscreen'),false);assert.ok(f.find('专注'));assert.deepEqual(f.pageKeys,[]);
  }finally{f.close();}
});

test('rendered Markdown stays rendered when adding, moving or deleting other cells',async()=>{
  const f=await fixture();try{
    f.find('预览 Markdown').click();await settle();const cell=f.cell(f.second),preview=cell.querySelector('.ba-nb-markdown');
    assert.equal(preview.hidden,false);const rendered=preview.firstChild;
    f.find('＋ 代码').click();await settle();assert.equal(f.cell(f.second),cell);assert.equal(preview.firstChild,rendered);assert.equal(cell.querySelector('.ba-nb-editor').hidden,true);
    [...cell.querySelectorAll('button')].find(b=>b.textContent==='向上移动').click();await settle();assert.equal(f.cell(f.second),cell);assert.equal(preview.hidden,false);
    [...f.cell(f.first).querySelectorAll('button')].find(b=>b.textContent==='删除此格').click();await f.advance(750);
    assert.equal(f.cell(f.second),cell);assert.equal(f.row.document.cells.find(c=>c.id===f.second).preview,true);
    assert.equal(f.calls.filter(c=>c.url.endsWith('/markdown')).length,1,'unrelated changes must not re-render');
  }finally{f.close();}
});

test('saved preview mode is restored and editing only affects the chosen cell',async()=>{
  const f=await fixture({rendered:true});try{
    const cell=f.cell(f.second);assert.equal(cell.querySelector('.ba-nb-markdown').hidden,false);
    f.find('编辑 Markdown').click();f.edit(cell.querySelector('textarea'),'更新的推导');await f.advance(750);
    assert.equal(f.row.document.cells[1].preview,false);assert.equal(f.row.document.cells[1].source,'更新的推导');
    f.find('预览 Markdown').click();await settle();assert.equal(f.calls.filter(c=>c.url.endsWith('/markdown')).length,2);
  }finally{f.close();}
});

test('Typst restores cached pages without compiling and compiles only after explicit preview',async()=>{
  const f=await fixture({typst:true,rendered:true});try{
    const cell=f.cell(f.second);assert.ok(cell.querySelector('img.ba-nb-typst-page'));
    assert.equal(f.calls.find(c=>c.url.endsWith('/typst')).body.compile,false);
    f.find('编辑 Typst').click();f.edit(cell.querySelector('textarea'),'= 推导\n$ sum_(i=1)^n i $');
    f.find('预览 Typst').click();await settle();assert.equal(f.calls.filter(c=>c.url.endsWith('/typst')).at(-1).body.compile,true);
    f.find('＋ 文本').click();await f.advance(750);assert.equal(f.row.document.cells.filter(c=>c.kind==='typst').length,2);assert.equal(cell.querySelector('.ba-nb-markdown').hidden,false);
    assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);
  }finally{f.close();}
});

test('an unchanged code editor instance survives adding an answer cell',async()=>{
  const f=await fixture({realEditor:true});try{
    const editor=f.cell(f.first).querySelector('.cm-content');f.find('＋ 文本').click();await settle();
    assert.equal(f.cell(f.first).querySelector('.cm-content'),editor);
  }finally{f.close();}
});

test('Shift+Enter opens the next rendered answer for editing',async()=>{
  const f=await fixture({rendered:true});try{
    const first=f.cell(f.first).querySelector('textarea'),next=f.cell(f.second);
    first.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}));await settle();
    assert.equal(next.querySelector('.ba-nb-editor').hidden,false);assert.equal(next.querySelector('.ba-nb-markdown').hidden,true);
    assert.equal(f.w.document.activeElement,next.querySelector('textarea'));
  }finally{f.close();}
});

test('offline executors are disabled without changing existing source and new code uses the browser',async()=>{
  const f=await fixture({offline:true});try{
    const select=f.cell(f.first).querySelector('[aria-label="代码语言"]');assert.equal(select.value,'python');
    assert.deepEqual([...select.options].filter(o=>!o.disabled).map(o=>o.value),['javascript','typescript']);
    assert.equal(f.cell(f.first).querySelector('textarea').value,'x = 40');assert.equal(f.find('▶ 运行此格').disabled,true);
    f.cell(f.first).querySelector('textarea').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true,cancelable:true}));await settle();assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);
    f.find('＋ 代码').click();await f.advance(750);const added=f.row.document.cells.find(c=>![f.first,f.second].includes(c.id));assert.equal(added.language,'javascript');assert.equal(added.source,'');
    f.availability.python=true;f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:code-capabilities'));await settle();
    assert.equal([...select.options].find(o=>o.value==='python').disabled,false);assert.equal(f.cell(added.id).querySelector('[aria-label="代码语言"]').value,'javascript');
  }finally{f.close();}
});

test('browser cells execute locally and only post their immutable-version results',async()=>{
  const f=await fixture({offline:true,browserCell:true});try{
    f.find('▶ 运行此格').click();await settle();assert.deepEqual(f.browserCalls,['40 + 2']);
    assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);const saved=f.calls.find(c=>c.url.endsWith('/browser-runs'));
    assert.equal(saved.body.revision,1);assert.equal(saved.body.cell,f.first);assert.equal(saved.body.result.outputs[0].text,'42\n');
    assert.match(f.cell(f.first).querySelector('.ba-nb-output').textContent,/42/);
  }finally{f.close();}
});

test('mixed browser and PC cells run in document order',async()=>{
  const f=await fixture({mixed:true});try{
    f.find('运行全部').click();await settle();await f.advance(350);
    const runs=f.calls.filter(c=>c.url.endsWith('/run')||c.url.endsWith('/browser-runs'));
    assert.equal(runs.length,2);assert.ok(runs[0].url.endsWith('/browser-runs'));assert.equal(runs[1].body.cell,f.second);assert.equal(runs[1].body.mode,'cell');
  }finally{f.close();}
});

test('browser Python stays available with the PC offline and stores Python provenance',async()=>{
  const f=await fixture({offline:true,browserCell:true,pyodide:true});try{
    assert.deepEqual([...f.cell(f.first).querySelector('[aria-label="代码语言"]').options].filter(o=>!o.disabled).map(o=>o.value),['javascript','typescript','pyodide']);
    f.find('▶ 运行此格').click();await settle();assert.equal(f.row.outputs[f.first].language,'pyodide');
    assert.equal(f.calls.filter(c=>c.url.endsWith('/run')).length,0);
    assert.equal(f.calls.filter(c=>c.url.endsWith('/browser-runs')).length,1);
  }finally{f.close();}
});

test('TypeScript runs in browser while PC languages stay disabled and preserves typed source',async()=>{
  const f=await fixture({offline:true,browserCell:true,typescript:true});try{
    const source='const answer: number = 42; answer';f.edit(f.cell(f.first).querySelector('textarea'),source);
    f.find('▶ 运行此格').click();await settle();
    assert.equal(f.row.outputs[f.first].language,'typescript');assert.equal(f.row.outputs[f.first].source,source);
    assert.deepEqual(f.browserCalls,[source]);assert.equal(f.calls.some(c=>c.url.endsWith('/run')),false);
  }finally{f.close();}
});

for(const language of ['c','cpp'])test(language+' keeps stdin with browser code and stays available offline',async()=>{
  const f=await fixture({offline:true,browserCell:true,clang:language});try{
    const code=language==='c'?'int main(void){return 0;}':'int main(){return 0;}';f.edit(f.cell(f.first).querySelector('textarea'),code);
    const stdin=[...f.cell(f.first).querySelectorAll('textarea')].find(n=>n.getAttribute('aria-label')==='C/C++ 程序输入');assert.ok(stdin);f.edit(stdin,'40');f.find('▶ 运行此格').click();await settle();
    assert.equal(f.row.document.cells[0].stdin,'40');assert.equal(f.row.outputs[f.first].language,language);assert.deepEqual(f.browserCalls,[code]);assert.equal(f.calls.some(c=>c.url.endsWith('/run')),false);
  }finally{f.close();}
});

for(const language of ['rustwasm'])test(language+' keeps stdin with browser code and stays available offline',async()=>{
  const f=await fixture({offline:true,browserCell:true,rustwasm:true});try{
    const code='fn main(){println!("42");}';f.edit(f.cell(f.first).querySelector('textarea'),code);
    const stdin=[...f.cell(f.first).querySelectorAll('textarea')].find(n=>n.getAttribute('aria-label')==='Rust 程序输入');assert.ok(stdin);f.edit(stdin,'40');f.find('▶ 运行此格').click();await settle();
    assert.equal(f.row.document.cells[0].stdin,'40');assert.equal(f.row.outputs[f.first].language,language);assert.deepEqual(f.browserCalls,[code]);assert.equal(f.calls.some(c=>c.url.endsWith('/run')),false);
  }finally{f.close();}
});


test('real Typst answer editor remains mounted while another cell is added and previews toggle',async()=>{
 const f=await fixture({realEditor:true,typst:true});try{const c=f.cell(f.second),editor=c.querySelector('.cm-editor');assert.ok(editor);const add=[...f.w.document.querySelectorAll('button')].find(b=>b.textContent==='在后面加代码');add.click();await settle();assert.equal(f.cell(f.second).querySelector('.cm-editor'),editor);[...c.querySelectorAll('button')].find(b=>b.textContent==='预览 Typst').click();await settle();assert.equal(c.querySelector('.ba-nb-editor').hidden,true);[...c.querySelectorAll('button')].find(b=>b.textContent==='编辑 Typst').click();await settle();assert.equal(c.querySelector('.ba-nb-editor').hidden,false);assert.equal(c.querySelector('.cm-editor'),editor);assert.match(c.querySelector('textarea').value,/推导/);
 }finally{f.close();}
});
test('reply from a cell targets that grade without submitting changed answers or executing code',async()=>{
  const original={id:'e'.repeat(32),revision:1,status:'completed',feedback:{verdict:'incorrect',html:'<p>旧总评</p>',cells:[{cell_id:'b'.repeat(32),html:'<p>第一格批注</p>'},{cell_id:'c'.repeat(32),html:'<p>第二格批注</p>'}]}};
  const f=await fixture({grades:[original]});try{
    const originalSource=f.cell(f.first).querySelector('textarea');f.edit(originalSource,'pending changes');
    const link=[...f.cell(f.second).querySelectorAll('button')].find(b=>b.textContent==='回复这条批注');link.click();await settle();
    const form=f.w.document.querySelector('.ba-nb-grade-reply'),input=form.querySelector('textarea');assert.equal(form.open,true);
    f.edit(input,'<script>不是这样的</script>\n第二格的假设应当保留');
    input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));await settle();assert.equal(f.calls.some(c=>c.url.endsWith('/reply')),false);
    f.find('发送回复，请 AI 复核').click();f.find('发送回复，请 AI 复核').click();await settle();
    const calls=f.calls.filter(c=>c.url.endsWith('/reply'));assert.equal(calls.length,1);assert.ok(calls[0].url.includes('/'+original.id+'/reply'));
    assert.equal(calls[0].body.cell_id,f.second);assert.match(calls[0].body.question,/第二格/);
    assert.equal(f.calls.some(c=>c.url.endsWith('/grade')||c.url.endsWith('/run')||(c.url.endsWith('/'+f.key)&&c.body)),false);
    assert.equal(originalSource.value,'pending changes');assert.equal(f.row.grades.length,2);
    const cards=[...f.w.document.querySelectorAll('.ba-nb-grade')];assert.equal(cards[1].open,false);assert.match(cards[0].textContent,/我的回复/);
    assert.equal(cards[0].querySelector('script'),null);assert.match(cards[0].textContent,/<script>不是这样的/);
    assert.equal(f.w.localStorage.getItem('book-assistant:notebook:draft:'+f.key+':reply:'+original.id),null);
  }finally{f.close();}
});
test('reply drafts and chosen cell survive failed sends and grade list refreshes',async()=>{
  const original={id:'e'.repeat(32),revision:1,status:'completed',feedback:{html:'<p>批改</p>',cells:[{cell_id:'b'.repeat(32),html:'<p>批注</p>'}]}};
  const f=await fixture({grades:[original],replyFails:true});try{
    f.find('回复这条批注').click();await settle();const key='book-assistant:notebook:draft:'+f.key+':reply:'+original.id;
    f.edit(f.w.document.querySelector('.ba-nb-grade-reply textarea'),'原评价漏看条件');f.find('发送回复，请 AI 复核').click();await settle();
    assert.match(f.w.document.querySelector('.ba-nb-grade-reply').textContent,/暂时不可用/);assert.equal(f.find('发送回复，请 AI 复核').disabled,false);
    assert.equal(f.w.localStorage.getItem(key),'原评价漏看条件');assert.equal(f.w.localStorage.getItem(key+':cell'),f.first);
    f.row.grades.push({id:'d'.repeat(32),revision:1,status:'completed',feedback:{}});await f.advance(3000);
    assert.equal(f.w.document.querySelector('.ba-nb-grade-reply textarea').value,'原评价漏看条件');
    assert.equal(f.w.document.querySelector('.ba-nb-grade-reply').open,true);
    f.find('回复整份评价').click();assert.equal(f.w.localStorage.getItem(key+':cell'),null);
  }finally{f.close();}
});

test('both correct types display their kind and refresh achievements without duplicate polling',async()=>{
  for(const [kind,label] of [['standard','正确 · 标准解'],['alternative','正确 · 替代／开放解'],[undefined,'正确']]){
  const f=await fixture();try{
    let refreshes=0;f.w.BookAchievementNotifications={refresh(){refreshes++;}};
    f.find('提交快照，请 AI 批改').click();await settle();assert.equal(refreshes,1);
    f.row.grades[0].status='completed';f.row.grades[0].feedback={verdict:'correct',solution_kind:kind};await f.advance(400);assert.equal(refreshes,2);
    assert.equal(f.w.document.querySelector('.ba-nb-verdict').textContent,'AI 对整份作答的判定：'+label);
    await f.advance(12000);assert.equal(refreshes,2,'unchanged completed grades do not poll again');
  }finally{f.close();}}
});

function cellDrag(f,key){
  const host=f.w.document.querySelector('.ba-nb-cells'),node=f.cell(key),handle=node.querySelector('.ba-nb-cell-drag');
  const rect=(top,height)=>({left:100,right:700,width:600,top,bottom:top+height,height});
  host.getBoundingClientRect=()=>rect(150,host.children.length*200);
  for(const n of host.children)n.getBoundingClientRect=()=>rect(150+[...host.children].indexOf(n)*200,185);
  const scrolls=[];f.w.scrollBy=(x,y)=>scrolls.push(y);
  function pointer(target,type,x,y,pointerId=1){const event=new f.w.MouseEvent(type,{clientX:x,clientY:y,button:0,bubbles:true,cancelable:true});Object.defineProperty(event,'pointerId',{value:pointerId});target.dispatchEvent(event);return event;}
  return {host,node,handle,scrolls,pointer,
    start(){pointer(handle,'pointerdown',115,node.getBoundingClientRect().top+18);},
    move(y,x=115){pointer(f.w.document,'pointermove',x,y);},
    drop(y,x=115){pointer(f.w.document,'pointerup',x,y);},
    order:()=>[...host.children].map(n=>n.dataset.cellId)};
}

test('pointer reorder saves the new order and preserves previews, editor, outputs and cell identities',async()=>{
  const first='b'.repeat(32),output={id:'d'.repeat(32),source:'x = 40',language:'python',status:'finished',result:{count:1,generation:'live',outputs:[{type:'stream',text:'40',name:'stdout'}]}};
  const f=await fixture({realEditor:true,rendered:true,outputs:{[first]:output}});
  let saved;
  try{
    const d=cellDrag(f,f.first),editor=d.node.querySelector('.cm-editor'),preview=f.cell(f.second).querySelector('.ba-nb-markdown'),rendered=preview.firstChild,outputNode=d.node.querySelector('.ba-nb-output').firstChild;
    let statePreservingMoves=0;d.host.moveBefore=(node,before)=>{statePreservingMoves++;d.host.insertBefore(node,before);};
    d.start();d.move(520);assert.equal(f.w.document.querySelector('.ba-nb-cell-drop-line').hidden,false);assert.equal(d.handle.getAttribute('aria-pressed'),'true');
    assert.deepEqual(d.order(),[f.first,f.second],'only a drop, not hovering, changes the document');
    d.drop(520);assert.deepEqual(d.order(),[f.second,f.first]);assert.ok(statePreservingMoves>0);
    assert.equal(d.node.querySelector('.cm-editor'),editor);assert.equal(preview.firstChild,rendered);assert.equal(preview.hidden,false);assert.equal(d.node.querySelector('.ba-nb-output').firstChild,outputNode);
    assert.equal(f.w.document.querySelector('.ba-nb-cell-drop-line'),null);assert.equal(f.w.document.body.classList.contains('ba-nb-cell-drag-active'),false);
    await f.advance(750);assert.deepEqual(f.row.document.cells.map(c=>c.id),[f.second,f.first]);assert.deepEqual(f.row.outputs[first],output);
    assert.equal(f.calls.filter(c=>/\/(run|stop|kernel|grade)$/.test(c.url)).length,0);saved=copy(f.row.document);
  }finally{f.close();}
  const reopened=await fixture({initialDocument:saved});try{assert.deepEqual([...reopened.w.document.querySelectorAll('[data-cell-id]')].map(n=>n.dataset.cellId),[reopened.second,reopened.first]);assert.equal(reopened.cell(reopened.second).querySelector('.ba-nb-markdown').hidden,false);}finally{reopened.close();}
});

test('drag can move a block to the beginning and keyboard handles move it back without page shortcuts',async()=>{
  const f=await fixture();try{
    const d=cellDrag(f,f.second);d.start();d.move(165);d.drop(165);await f.advance(750);
    assert.deepEqual(d.order(),[f.second,f.first]);assert.deepEqual(f.row.document.cells.map(c=>c.id),d.order());
    d.handle.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'ArrowDown',altKey:true,bubbles:true,cancelable:true}));await f.advance(750);
    assert.deepEqual(d.order(),[f.first,f.second]);assert.equal(f.w.document.activeElement,d.handle);assert.deepEqual(f.pageKeys,[]);
  }finally{f.close();}
});

test('moving a middle block over multiple blocks preserves all other relative positions',async()=>{
  const f=await fixture();try{
    f.find('＋ 代码求解').click();f.find('＋ 文本作答').click();await f.advance(750);
    const before=f.row.document.cells.map(c=>c.id),d=cellDrag(f,f.second);
    d.start();d.move(930);d.drop(930);await f.advance(750);
    assert.deepEqual(d.order(),[before[0],before[2],before[3],before[1]]);assert.deepEqual(f.row.document.cells.map(c=>c.id),d.order());
    assert.ok(d.scrolls.some(y=>y>0),'near the page edge, dragging scrolls the page');
  }finally{f.close();}
});

test('cancel, outside drop, pointer loss and no-op drops leave the saved order unchanged',async()=>{
  for(const reason of ['escape','outside','pointercancel','blur','capture','no-op','tiny']){
    const f=await fixture();try{
      const d=cellDrag(f,f.first);d.start();d.move(reason==='tiny'?170:reason==='no-op'?180:520);
      if(reason==='escape')d.handle.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
      else if(reason==='outside')d.drop(520,900);
      else if(reason==='pointercancel')d.pointer(f.w.document,'pointercancel',115,520);
      else if(reason==='blur')f.w.dispatchEvent(new f.w.Event('blur'));
      else if(reason==='capture')d.handle.dispatchEvent(new f.w.Event('lostpointercapture'));
      else d.drop(reason==='tiny'?170:180);
      await f.advance(750);assert.deepEqual(d.order(),[f.first,f.second],reason);assert.equal(f.row.revision,1,reason);
      assert.equal(f.w.document.querySelector('.ba-nb-cell-drop-line'),null,reason);assert.equal(d.handle.hasAttribute('aria-pressed'),false,reason);
    }finally{f.close();}
  }
});

test('dragging uses the focus-mode scroller and Escape cancels sorting before leaving focus mode',async()=>{
  const f=await fixture();try{
    f.find('专注').click();const board=f.w.document.querySelector('.ba-notebook');
    board.getBoundingClientRect=()=>({top:10,bottom:600});board.querySelector('.ba-nb-head').getBoundingClientRect=()=>({bottom:80});
    const d=cellDrag(f,f.first);d.start();d.move(585);assert.ok(board.scrollTop>0);assert.deepEqual(d.scrolls,[]);
    d.handle.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    assert.ok(board.classList.contains('ba-nb-fullscreen'));assert.deepEqual(d.order(),[f.first,f.second]);
  }finally{f.close();}
});

test('normal text selection cannot start sorting and only one matching pointer controls a drag',async()=>{
  const f=await fixture();try{
    const d=cellDrag(f,f.first),source=d.node.querySelector('textarea');
    const selection=d.pointer(source,'pointerdown',120,200);d.move(520);d.drop(520);
    assert.equal(selection.defaultPrevented,false);assert.equal(f.w.document.querySelector('.ba-nb-cell-drop-line'),null);assert.deepEqual(d.order(),[f.first,f.second]);
    d.start();d.move(520);d.pointer(f.w.document,'pointerup',115,520,2);assert.ok(f.w.document.querySelector('.ba-nb-cell-drop-line'));d.drop(520);assert.deepEqual(d.order(),[f.second,f.first]);
  }finally{f.close();}
});

test('server layout updates cancel an in-progress drag instead of sorting an obsolete document',async()=>{
  const f=await fixture();try{
    const d=cellDrag(f,f.first);d.start();d.move(520);f.row.document.cells[1].source='另一页面的新答案';f.row.revision++;
    await f.advance(3000);assert.equal(f.w.document.querySelector('.ba-nb-cell-drop-line'),null);d.drop(520);
    assert.deepEqual(d.order(),[f.first,f.second]);assert.equal(f.cell(f.second).querySelector('textarea').value,'另一页面的新答案');
    await f.advance(750);assert.equal(f.row.revision,2);
  }finally{f.close();}
});
