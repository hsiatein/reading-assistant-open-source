const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');const root=path.join(__dirname,'..');
async function settle(){for(let i=0;i<15;i++)await new Promise(r=>setImmediate(r));}
const anchor={version:1,block_id:'p1',index:1,quote:'基函数具有局部支撑。',edge:'after',dy:10,ratio:1,x:1,fallback_y:.2};
const escaped=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;');
function chooseFormat(f,kind){const select=f.board().querySelector('.ba-discussion-format-bar select');select.value=kind;select.dispatchEvent(new f.w.Event('change'));}
function fixture({rows=[],stored={},realEditor=false}={}){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const dom=new JSDOM(`<main><h1>样条章节</h1><p id="p1">基函数具有局部支撑。</p><p id="p2">二阶导数连续。</p><a href="next.html">下一章</a></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"样条","chapter":"ch.html"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,requests=[],state={rows:structuredClone(rows),fail:false,spoken:[],sources:[]};
  w.confirm=()=>true;
  w.localStorage.setItem('mathbook-read-aloud:prefs:v1',JSON.stringify({engine:'browser'}));for(const [k,v] of Object.entries(stored))w.localStorage.setItem(k,v);
  w.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};w.speechSynthesis={cancel(){},addEventListener(){},getVoices:()=>[{voiceURI:'local',name:'中文',lang:'zh-CN',localService:true}],speak(u){state.spoken.push(u.text);u.onstart?.();}};
  w.HTMLElement.prototype.scrollIntoView=()=>{};w.scrollBy=()=>{};w.HTMLElement.prototype.getClientRects=function(){return [this.getBoundingClientRect()];};
  w.HTMLElement.prototype.getBoundingClientRect=function(){const top=this.tagName==='MAIN'?0:this.id==='p1'?200:this.id==='p2'?450:100,height=this.tagName==='MAIN'?1500:100;return {left:200,right:900,width:700,top,bottom:top+height,height};};
  w.document.caretPositionFromPoint=()=>({offsetNode:w.document.getElementById('p1').firstChild,offset:1});w.Range.prototype.getClientRects=()=>[{left:250,right:270,top:220,bottom:240}];Object.defineProperty(w,'innerWidth',{value:1200});
  w.EventSource=class {static CLOSED=2;constructor(url){this.url=url;this.handlers={};state.sources.push(this);}addEventListener(k,f){this.handlers[k]=f;}close(){this.closed=true;}emit(k,data){this.handlers[k]?.({data:JSON.stringify(data)});}};
  function post(id,board,body,role='user'){return {id,board,role,kind:body.kind||'markdown',text:body.text,html:body.kind==='typst'?'':'<p>'+escaped(body.text)+'</p>',assets:(body.images||[]).map(id=>({type:'image',id})),reply_to:body.reply_to||null,revision:(body.revision||0)+1,created:1,status:body.status||'complete'};}
  w.fetch=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;requests.push({url,body});let data,status=200;const parts=url.split('/'),id=parts[3],row=state.rows.find(r=>r.id===id);
    if(body&&state.fail){status=409;data={detail:'其他页面已修改，草稿仍保留。'};}
    else if(url.endsWith('/notebooks/typst')){status=state.renderFail?503:200;data=state.renderFail?{detail:'渲染服务暂不可用'}:{pages:['/_assist/notebooks/typst/'+'c'.repeat(64)+'/0.svg']};}
    else if(url.endsWith('/discussions/markdown'))data={html:'<p>'+escaped(body.text)+'</p>'};
    else if(url.includes('/discussions?'))data=state.rows.filter(r=>!!r.deleted===url.includes('deleted=true')).map(r=>({...r,posts:undefined,count:r.posts.length,preview:r.posts[0]?.text.slice(0,140)}));
    else if(url.endsWith('/discussions/images'))data={images:body.images.map((_,i)=>'f'.repeat(31)+i)};
    else if(url.endsWith('/ask')){row.active_job='job';const p=post('b'.repeat(32),id,{text:'',reply_to:body.post,status:'running'},'assistant');row.posts.push(p);data={job:'job',post:p.id};}
    else if(url.includes('/posts/')&&url.endsWith('/state')){row.deleted_posts??=[];const from=body.deleted?row.posts:row.deleted_posts,to=body.deleted?row.deleted_posts:row.posts;const index=from.findIndex(p=>p.id===parts.at(-2));const [p]=from.splice(index,1);p.revision++;p.deleted=body.deleted;to.push(p);row.revision++;data=row;}
    else if(url.endsWith('/state')){row.deleted=body.deleted;row.revision++;data=row;}
    else if(url.endsWith('/position')){row.anchor=body.anchor;row.revision++;data=row;}
    else if(url.includes('/posts/')){const p=post(parts.at(-1),id,body);row.posts=row.posts.filter(p=>p.id!==parts.at(-1)).concat(p);data=p;}
    else if(body){data={id,...body,revision:1,created:1,deleted:false,posts:[post(id,id,body)]};state.rows.push(data);}
    else if(row)data=row;else throw new Error('Unexpected '+url);
    return {ok:status===200,json:async()=>JSON.parse(JSON.stringify(data))};
  };
  if(realEditor){w.Range.prototype.getBoundingClientRect=()=>({left:0,top:0,right:0,bottom:0,width:0,height:0});w.eval(fs.readFileSync(path.join(root,'app/vendor/python-editor.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'app/typst-editor.js'),'utf8'));}
  for(const name of ['math-selection.js','panel.js','context-menu.js','read-aloud.js','discussion-drag.js','discussion-text.js','discussions.js'])w.eval(fs.readFileSync(path.join(root,'app',name),'utf8'));
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  const right=(target=w.document.querySelector('main'),x=920,y=310)=>{const e=new w.MouseEvent('contextmenu',{clientX:x,clientY:y,bubbles:true,cancelable:true});target.dispatchEvent(e);return e;};
  const find=text=>[...w.document.querySelectorAll('.ba-discussion button')].find(b=>b.textContent===text);
  const create=()=>{right();w.document.getElementById('ba-read-comment').click();};
  const input=s=>{const t=w.document.querySelector('.ba-discussion textarea');t.value=s;t.dispatchEvent(new w.Event('input'));};
  const saved=()=>Object.fromEntries([...Array(w.localStorage.length)].map((_,i)=>{const k=w.localStorage.key(i);return [k,w.localStorage.getItem(k)];}));
  const pointer=(type,target,x,y)=>{const e=new w.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0});Object.defineProperty(e,'pointerId',{value:1});target.dispatchEvent(e);};
  const drag=(y,{cancel=false,x=300}={})=>{pointer('pointerdown',w.document.querySelector('.ba-discussion-drag-handle'),300,250);pointer('pointermove',w.document,x,y);if(cancel)w.document.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));else pointer('pointerup',w.document,x,y);};
  return {w,state,requests,right,find,create,input,saved,drag,board:()=>w.document.querySelector('.ba-discussion'),close:()=>{w.dispatchEvent(new w.Event('pagehide'));w.close();}};
}

test('saving a personal paper immediately refreshes achievement progress; failed saves do not',async()=>{
 const f=fixture();try{
  await settle();let refreshed=0;f.w.BookAchievementNotifications={refresh(){refreshed++;}};
  f.create();f.input('新的个人笔记');f.find('保存纸条').click();await settle();assert.equal(refreshed,1);
  f.find('编辑').click();f.input('未成功保存的修改');f.state.fail=true;f.find('保存修改').click();await settle();assert.equal(refreshed,1);
 }finally{f.close();}
});

test('drag persists a paragraph boundary and leaves paper contents unchanged after reload',async()=>{
  const f=fixture();let rows;try{await settle();f.create();f.input('保留纸条');f.find('保存纸条').click();await settle();const original=structuredClone(f.state.rows[0].posts);f.drag(550);await settle();assert.equal(f.board().previousElementSibling.id,'p2');assert.equal(f.state.rows[0].anchor.edge,'after');assert.equal(f.state.rows[0].anchor.block_id,'p2');assert.deepEqual(f.state.rows[0].posts,original);assert.equal(f.requests.find(r=>r.url.endsWith('/position')).body.revision,1);assert.match(f.w.document.querySelector('.ba-discussion-move-status').textContent,/已保存/);rows=f.state.rows;}finally{f.close();}
  const g=fixture({rows});try{await settle();assert.equal(g.board().previousElementSibling.id,'p2');assert.equal(g.board().open,false);g.drag(450);await settle();assert.equal(g.board().nextElementSibling.id,'p2');assert.equal(g.state.rows[0].anchor.edge,'before');rows=g.state.rows;}finally{g.close();}
  const h=fixture({rows});try{await settle();assert.equal(h.board().nextElementSibling.id,'p2');}finally{h.close();}
});
test('drag cancel, outside drop and failed save leave position and drafts intact',async()=>{
  const f=fixture();try{await settle();f.create();f.input('未保存的文字');f.drag(550,{cancel:true});await settle();assert.equal(f.board().previousElementSibling.id,'p1');assert.equal(f.requests.filter(r=>r.body).length,0);f.drag(550,{x:1150});await settle();assert.equal(f.board().previousElementSibling.id,'p1');f.find('保存纸条').click();await settle();f.find('编辑').click();f.input('保留正在编辑的文字');f.state.fail=true;f.drag(550);await settle();assert.equal(f.board().previousElementSibling.id,'p1');assert.equal(f.board().querySelector('textarea').value,'保留正在编辑的文字');assert.match(f.w.document.querySelector('.ba-discussion-move-status').textContent,/其他页面/);assert.equal(f.w.document.querySelector('.ba-discussion-drop-line'),null);assert.equal(f.w.document.body.classList.contains('ba-discussion-drag-active'),false);}finally{f.close();}
});
test('moving a new draft persists locally; refreshing a remote position remounts an existing board',async()=>{
  const f=fixture();let stored;try{await settle();f.create();f.input('草稿也可以移动');f.drag(550);await settle();assert.equal(f.board().previousElementSibling.id,'p2');assert.equal(f.requests.filter(r=>r.body).length,0);stored=f.saved();}finally{f.close();}
  const g=fixture({stored});try{await settle();assert.equal(g.board().previousElementSibling.id,'p2');assert.equal(g.board().querySelector('textarea').value,'草稿也可以移动');g.find('保存纸条').click();await settle();g.state.rows[0].anchor={...anchor,edge:'before'};g.state.rows[0].revision++;g.w.document.getElementById('ba-comments-refresh').click();await settle();assert.equal(g.board().nextElementSibling.id,'p1');}finally{g.close();}
});
test('one menu opens without creating; chosen board is in flow after original paragraph',async()=>{const f=fixture();try{await settle();const count=f.requests.length;f.right();await settle();assert.equal(f.requests.length,count);assert.equal(f.board(),null);const items=[...f.w.document.querySelectorAll('#ba-read-menu [role=menuitem]')].map(n=>n.id);assert.deepEqual(items,['ba-read-here','ba-read-copy','ba-read-search','ba-read-ocr','ba-read-comment','ba-read-exercise']);f.w.document.getElementById('ba-read-comment').click();assert.equal(f.board().previousElementSibling.id,'p1');assert.equal(f.board().nextElementSibling.id,'p2');assert.equal(f.board().open,true);assert.equal(f.w.document.querySelector('#ba-comment-card'),null);f.input('**思考** $a_b$ <script>bad()</script>');f.find('保存纸条').click();await settle();assert.equal(f.state.rows[0].anchor.block_id,'p1');assert.equal(f.state.rows[0].anchor.dy,10);assert.equal(f.board().querySelectorAll('.ba-discussion-paper').length,1);assert.equal(f.board().querySelectorAll('script').length,0);}finally{f.close();}});
test('draft survives failed save, reload and source reflow without becoming a source block',async()=>{let stored;const f=fixture();try{await settle();f.create();f.input('保存我的推导');f.state.fail=true;f.find('保存纸条').click();await settle();assert.equal(f.state.rows.length,0);assert.match(f.board().textContent,/草稿仍保留/);stored=f.saved();}finally{f.close();}const g=fixture({stored});try{await settle();assert.equal(g.board().previousElementSibling.id,'p1');assert.equal(g.board().querySelector('textarea').value,'保存我的推导');g.find('保存纸条').click();await settle();assert.equal(g.state.rows.length,1);const r=g.w.document.createRange();r.selectNodeContents(g.w.document.getElementById('p1'));g.w.getSelection().addRange(r);g.right(g.w.document.getElementById('p1'),260,230);g.w.document.getElementById('ba-read-here').click();assert.equal(g.state.spoken[0],'基函数具有局部支撑。');}finally{g.close();}});
test('reply anchors, revisions and reversible board deletion survive reload',async()=>{const f=fixture();let rows;try{await settle();f.create();f.input('第一张');f.find('保存纸条').click();await settle();f.find('引用回复').click();f.input('第二张');f.find('保存纸条').click();await settle();assert.equal(f.state.rows[0].posts[1].reply_to,f.state.rows[0].id);f.find('编辑').click();f.input('修改第一张');f.find('保存修改').click();await settle();assert.equal(f.state.rows[0].posts.find(p=>p.id===f.state.rows[0].id).revision,2);f.find('移入回收站').click();await settle();assert.equal(f.board(),null);f.w.document.getElementById('ba-comments-deleted').checked=true;f.w.document.getElementById('ba-comments-deleted').dispatchEvent(new f.w.Event('change'));f.w.document.querySelector('#ba-comments-list button').click();await settle();f.find('恢复讨论板').click();await settle();rows=f.state.rows;assert.equal(rows[0].deleted,false);}finally{f.close();}const g=fixture({rows});try{await settle();assert.equal(g.board().open,false);assert.equal(g.board().previousElementSibling.id,'p1');g.board().open=true;await new Promise(r=>setTimeout(r,20));await settle();assert.equal(g.board().querySelectorAll('.ba-discussion-paper').length,2);}finally{g.close();}});
test('image paste is saved with paper and the same saved post is sent to AI; SSE persists view',async()=>{const f=fixture();try{await settle();f.create();f.input('解释附图');const event=new f.w.Event('paste',{bubbles:true,cancelable:true}),file=new f.w.File(['fakepng'],'x.png',{type:'image/png'});Object.defineProperty(event,'clipboardData',{value:{items:[{kind:'file',getAsFile:()=>file}]}});f.board().querySelector('textarea').dispatchEvent(event);await new Promise(r=>setTimeout(r,25));await settle();f.find('保存并请 AI 回复').click();await settle();assert.equal(f.requests.filter(r=>r.url.endsWith('/discussions/images')).length,1);const ask=f.requests.find(r=>r.url.endsWith('/ask'));assert.equal(ask.body.post,f.state.rows[0].id);assert.equal(f.state.rows[0].posts[0].assets.length,1);const source=f.state.sources.at(-1);source.emit('text',{item:'a',delta:'讲解内容'});assert.match(f.board().textContent,/讲解内容/);const row=f.state.rows[0];row.active_job=null;Object.assign(row.posts.at(-1),{text:'最终讲解',html:'<p>最终讲解</p>',status:'completed'});source.emit('done',{status:'completed'});await settle();assert.match(f.board().textContent,/最终讲解/);assert.match(f.board().textContent,/AI 回复已保存/);}finally{f.close();}});
test('legacy local note draft migrates and menu stays unified inside discussion text',async()=>{const id='a'.repeat(32),old='book-assistant:comment:draft:sample:ch.html';const f=fixture({stored:{[old]:JSON.stringify({note:{id,anchor,revision:null},text:'旧便签草稿'})}});try{await settle();assert.equal(f.board().querySelector('textarea').value,'旧便签草稿');assert.equal(f.w.localStorage.getItem(old),null);f.find('保存纸条').click();await settle();const content=f.board().querySelector('.ba-discussion-content'),r=f.w.document.createRange();r.selectNodeContents(content);f.w.getSelection().addRange(r);f.right(content,260,230);assert.equal(f.w.document.getElementById('ba-read-menu').hidden,false);assert.equal(f.w.document.getElementById('ba-read-here').disabled,true);assert.equal(f.w.document.getElementById('ba-read-comment').disabled,true);assert.equal(f.w.document.getElementById('ba-read-copy').disabled,false);}finally{f.close();}});

test('new paper defaults to Typst; preview and save reuse cache and editing preserves the source',async()=>{
 const f=fixture();try{await settle();f.create();assert.equal(f.board().querySelector('select').value,'typst');const source='= 我的推导\n$ sum_(i=1)^n i = n(n+1)/2 $';f.input(source);f.find('预览').click();await settle();assert.equal(f.board().querySelector('textarea').hidden,true);assert.ok(f.board().querySelector('.ba-discussion-preview img'));f.find('继续编辑').click();assert.equal(f.board().querySelector('textarea').value,source);f.find('保存纸条').click();await settle();assert.equal(f.state.rows[0].posts[0].kind,'typst');assert.ok(f.board().querySelector('.ba-discussion-paper img.ba-discussion-typst-page'));assert.equal(f.requests.filter(r=>r.url.endsWith('/notebooks/typst')).length,1);f.find('编辑').click();assert.equal(f.board().querySelector('select').value,'typst');assert.equal(f.board().querySelector('textarea').value,source);}finally{f.close();}
});
test('Markdown choice persists when editing; switching source format does not rewrite text',async()=>{
 const f=fixture();try{await settle();f.create();f.input('**旧语法** $a_b$');chooseFormat(f,'markdown');f.find('保存纸条').click();await settle();assert.equal(f.state.rows[0].posts[0].kind,'markdown');assert.equal(f.requests.filter(r=>r.url.endsWith('/notebooks/typst')).length,0);f.find('编辑').click();assert.equal(f.board().querySelector('select').value,'markdown');chooseFormat(f,'typst');assert.equal(f.board().querySelector('textarea').value,'**旧语法** $a_b$');}finally{f.close();}
});
test('render failure retains a saved Typst paper and source for later retry',async()=>{
 const f=fixture();try{await settle();f.create();f.input('= 未连接渲染服务');f.state.renderFail=true;f.find('保存纸条').click();await settle();assert.equal(f.state.rows.length,1);assert.equal(f.state.rows[0].posts[0].kind,'typst');assert.match(f.board().textContent,/渲染服务暂不可用/);assert.match(f.board().textContent,/内容仍保留/);f.state.renderFail=false;f.find('重新渲染').click();await settle();assert.ok(f.board().querySelector('.ba-discussion-typst-page'));f.find('编辑').click();assert.equal(f.board().querySelector('textarea').value,'= 未连接渲染服务');}finally{f.close();}
});


test('single-entry delete and restore keep the board and other replies',async()=>{
 const f=fixture();try{
  await settle();f.create();f.input('原纸条');f.find('保存纸条').click();await settle();
  const row=f.state.rows[0],original=row.posts[0],reply={...structuredClone(original),id:'b'.repeat(32),role:'assistant',kind:'markdown',text:'失败的 AI 回复',html:'<p>失败的 AI 回复</p>',status:'failed'};
  row.posts.push(reply);f.find('刷新讨论').click();await settle();
  const card=()=>f.board().querySelector('[data-post-id="'+reply.id+'"]');
  assert.ok(card().querySelector('.ba-discussion-paper-head .ba-discussion-post-delete'));
  f.w.confirm=()=>false;card().querySelector('.ba-discussion-post-delete').click();await settle();assert.equal(row.posts.length,2);
  f.w.confirm=()=>true;card().querySelector('.ba-discussion-post-delete').click();await settle();
  assert.equal(card(),null);assert.equal(row.posts.length,1);assert.equal(row.posts[0].id,original.id);assert.equal(row.deleted,false);
  assert.equal(f.board().querySelector('.ba-discussion-post-trash').open,false);
  const request=f.requests.find(r=>r.url.endsWith('/posts/'+reply.id+'/state'));assert.deepEqual(request.body,{revision:1,deleted:true});
  f.find('恢复条目').click();await settle();assert.ok(card());assert.equal(card().querySelector('.ba-discussion-content').textContent,'失败的 AI 回复');
  assert.equal(row.posts.length,2);assert.equal(f.board().querySelector('.ba-discussion-post-trash'),null);
 }finally{f.close();}
});
test('deletion keeps drafts and failed mutations intact and disables running reply deletion',async()=>{
 const f=fixture();try{
  await settle();f.create();f.input('原纸条');f.find('保存纸条').click();await settle();const row=f.state.rows[0];
  f.find('编辑').click();f.input('尚未保存');f.find('删除条目').click();await settle();assert.match(f.board().textContent,/请先保存或取消/);
  assert.equal(f.requests.some(r=>r.url.includes('/posts/')&&r.url.endsWith('/state')),false);assert.equal(row.posts[0].text,'原纸条');
  f.find('保存修改').click();await settle();f.state.fail=true;f.find('删除条目').click();await settle();assert.equal(row.posts.length,1);assert.match(f.board().textContent,/其他页面已修改/);
  f.state.fail=false;row.posts.push({...structuredClone(row.posts[0]),id:'b'.repeat(32),role:'assistant',status:'running',text:''});f.find('刷新讨论').click();await settle();
  assert.equal(f.board().querySelector('[data-post-id="'+'b'.repeat(32)+'"] .ba-discussion-post-delete').disabled,true);
 }finally{f.close();}
});

test('real Typst paper editor survives preview and format changes without losing text',async()=>{
 const f=fixture({realEditor:true});try{await settle();f.create();await settle();assert.ok(f.board().querySelector('.cm-editor'));f.input('#let radius = 3\n$ radius^2 $');await settle();assert.match(f.board().querySelector('.cm-content').textContent,/radius/);f.find('预览').click();await settle();assert.equal(f.board().querySelector('.ba-discussion-source').hidden,true);f.find('继续编辑').click();await settle();assert.equal(f.board().querySelector('.ba-discussion-source').hidden,false);const format=f.board().querySelector('.ba-discussion-format-bar select');format.value='markdown';format.dispatchEvent(new f.w.Event('change'));await settle();assert.equal(f.board().querySelector('.cm-editor'),null);assert.match(f.board().querySelector('textarea').value,/radius/);format.value='typst';format.dispatchEvent(new f.w.Event('change'));await settle();assert.ok(f.board().querySelector('.cm-editor'));f.find('保存纸条').click();await settle();assert.equal(f.state.rows[0].posts[0].text,'#let radius = 3\n$ radius^2 $');assert.equal(f.board().querySelector('.cm-editor'),null);
 }finally{f.close();}
});
