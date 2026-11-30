const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
async function settle(){for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));}
test('editor selection prepares AI context and appends to a retained draft, with an explicit send',async()=>{
 const f=fixture();try{
  f.$('question').value='已有问题';
  assert.equal(f.w.BookAssistantAI.prepare({text:'x² + y²',question:'解释选区'}).prepared,true);await settle();
  assert.equal(f.$('question').value,'已有问题\n\n解释选区');assert.equal(f.$('quote-text').textContent,'x² + y²');
  assert.equal(f.requests.some(r=>r.url.endsWith('/ask')),false);
  f.$('ask-form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
  assert.equal(f.requests.find(r=>r.url.endsWith('/ask')).body.selection,'x² + y²');
  assert.throws(()=>f.w.BookAssistantAI.prepare({text:'下一选区'}),/正在生成/);
 }finally{f.close();}
});
function fixture(ready=true,saved={}){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const dom=new JSDOM(`<main><h1>样条</h1></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"样条","chapter":"ch.html"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only'});
  const w=dom.window,requests=[],state={ready};
  for(const [key,value] of Object.entries(saved))w.localStorage.setItem(key,value);
  w.EventSource=class {constructor(url){requests.push({url});state.source=this;this.handlers={};}addEventListener(name,fn){this.handlers[name]=fn;}emit(name,data){this.handlers[name]?.({data:JSON.stringify(data)});}close(){this.closed=true;}};
  w.fetch=async(url,options={})=>{
    requests.push({url,body:options.body&&JSON.parse(options.body)});let status=200,data;
    if(url.endsWith('/status')){status=state.ready?200:503;data=state.ready?{ready:true,model:'Test model'}:{detail:'Codex 暂时不可用'};}
    else if(url.includes('/conversations?'))data=[{id:'legacy',title:'旧对话'}];
    else if(url.endsWith('/conversations/legacy'))data={id:'legacy',messages:[{role:'user',text:'先前的问题',images:[]}]};
    else if(url.endsWith('/ask')){if(state.delayAsk)await state.delayAsk;data={conversation:'new',job:'job',images:[]};}
    else if(url.endsWith('/cancel'))data={ok:true};
    else throw Error('Unexpected request: '+url);
    return {ok:status===200,status,json:async()=>data};
  };
  w.eval(fs.readFileSync(path.join(root,'app/panel.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(root,'app/hardware-panel.js'),'utf8'));
  return {w,state,requests,$:id=>w.document.getElementById('ba-'+id),close:()=>w.close()};
}

test('Insert toggles the saved assistant feature from the page, focused tab and launcher',()=>{
  const f=fixture(true,{'book-assistant:feature:v1':'read'});try{
    const press=target=>{const e=new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true});target.dispatchEvent(e);return e;};
    assert.equal(f.$('panel').hidden,true);assert.equal(f.$('open').getAttribute('aria-keyshortcuts'),'Insert');
    assert.equal(press(f.w.document.body).defaultPrevented,true);
    assert.equal(f.$('panel').hidden,false);assert.equal(f.$('open').getAttribute('aria-expanded'),'true');
    assert.equal(f.$('feature-read').hidden,false);assert.equal(f.w.document.activeElement,f.$('tab-read'));
    f.w.document.activeElement.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Insert',repeat:true,bubbles:true,cancelable:true}));assert.equal(f.$('panel').hidden,false);
    assert.equal(press(f.w.document.activeElement).defaultPrevented,true);assert.equal(f.$('panel').hidden,true);
    assert.equal(f.$('open').getAttribute('aria-expanded'),'false');assert.equal(f.w.document.activeElement,f.$('open'));
    press(f.w.document.activeElement);assert.equal(f.$('panel').hidden,false);assert.equal(f.$('feature-read').hidden,false);
    f.$('close').focus();press(f.$('close'));assert.equal(f.$('panel').hidden,true);assert.equal(f.w.document.activeElement,f.$('open'));
    assert.equal(f.requests.length,0);
  }finally{f.close();}
});

test('Insert preserves typing, exercise widgets, paste combinations and IME input',()=>{
  const f=fixture();try{
    const doc=f.w.document;
    for(const markup of ['<input>','<textarea></textarea>','<select></select>','<div contenteditable="true"><span>text</span></div>','<div class="cm-editor"><span>code</span></div>','<div class="monaco-editor"><span>code</span></div>','<section class="ba-notebook"><button>cell</button></section>','<div role="menu"><button>item</button></div>','<div role="tablist"><button>tab</button></div>']){
      const box=doc.createElement('div');box.innerHTML=markup;doc.body.append(box);
      const target=box.querySelector('span,button')||box.firstElementChild;
      const e=new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true});target.dispatchEvent(e);
      assert.equal(e.defaultPrevented,false,markup);assert.equal(f.$('panel').hidden,true,markup);box.remove();
    }
    for(const option of [{ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true},{repeat:true},{isComposing:true},{keyCode:229}]){
      const e=new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true,...option});doc.body.dispatchEvent(e);
      assert.equal(e.defaultPrevented,false);assert.equal(f.$('panel').hidden,true);
    }
    const canceled=new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true});canceled.preventDefault();doc.body.dispatchEvent(canceled);assert.equal(f.$('panel').hidden,true);
    const input=doc.createElement('input');doc.body.append(input);input.focus();
    doc.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true}));assert.equal(f.$('panel').hidden,true);
    f.$('tab-read').click();f.$('open').click();f.$('question').focus();
    const typing=new f.w.KeyboardEvent('keydown',{key:'Insert',bubbles:true,cancelable:true});f.$('question').dispatchEvent(typing);
    assert.equal(typing.defaultPrevented,false);assert.equal(f.$('panel').hidden,false);
  }finally{f.close();}
});
test('AI opens without login, reads previous history and submits an anonymous question',async()=>{
  const f=fixture();try{
    f.$('open').click();await settle();assert.equal(f.$('workspace').hidden,false);
    assert.equal(f.w.document.querySelectorAll('input[type="password"]').length,0);
    f.$('history').value='legacy';f.$('history').dispatchEvent(new f.w.Event('change'));await settle();
    assert.match(f.$('messages').textContent,/先前的问题/);
    f.$('question').value='为什么连续？';f.$('ask-form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
    assert.equal(f.requests.find(r=>r.url.endsWith('/ask')).body.conversation,'legacy');
    assert.ok(f.requests.some(r=>r.url.endsWith('/events')));assert.equal(f.w.document.cookie,'');
    assert.ok(f.requests.every(r=>!r.url.endsWith('/login')));
  }finally{f.close();}
});
test('AI connection failure leaves the composer usable and a retry sends the retained draft once',async()=>{
  const f=fixture(false);try{
    f.$('open').click();await settle();assert.match(f.$('status').textContent,/暂时不可用/);
    assert.equal(f.$('workspace').hidden,false);f.$('question').value='保留这个问题';
    f.state.ready=true;f.$('ask-form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
    const asks=f.requests.filter(r=>r.url.endsWith('/ask'));assert.equal(asks.length,1);assert.equal(asks[0].body.question,'保留这个问题');
  }finally{f.close();}
});

test('one laboratory tab switches tools without replacing editors or reloading the hardware frame',async()=>{
  const f=fixture();try{
    f.$('tab-lab').click();f.$('open').click();await settle();
    assert.equal(f.$('feature-lab').hidden,false);assert.equal(f.$('feature-python').hidden,false);
    assert.equal(f.$('lab-kind').value,'python');assert.equal(f.$('hardware-frame').hasAttribute('src'),false);
    const editor=f.$('python-code'),frame=f.$('hardware-frame');editor.value='keep_this = 42';
    f.$('lab-kind').value='hardware';f.$('lab-kind').dispatchEvent(new f.w.Event('change'));
    assert.equal(f.$('feature-python').hidden,true);assert.equal(f.$('feature-hardware').hidden,false);
    assert.equal(f.$('tab-lab').getAttribute('aria-selected'),'true');assert.match(frame.src,/hardware\/lab\/index.html/);
    let reloads=0;const observer=new f.w.MutationObserver(rows=>reloads+=rows.filter(r=>r.attributeName==='src').length);observer.observe(frame,{attributes:true});
    f.$('tab-read').click();f.$('tab-lab').click();assert.equal(f.$('lab-kind').value,'hardware');
    f.$('lab-kind').value='python';f.$('lab-kind').dispatchEvent(new f.w.Event('change'));
    assert.equal(f.$('python-code'),editor);assert.equal(editor.value,'keep_this = 42');
    f.$('lab-kind').value='hardware';f.$('lab-kind').dispatchEvent(new f.w.Event('change'));await settle();
    assert.equal(f.$('hardware-frame'),frame);assert.equal(reloads,0);observer.disconnect();
    assert.equal(f.requests.length,0);
  }finally{f.close();}
});

test('legacy feature choices and direct code imports map to the laboratory and preserve tab navigation',async()=>{
  for(const kind of ['python','hardware']){
    const f=fixture(true,{'book-assistant:feature:v1':kind});try{
      f.$('open').click();assert.equal(f.$('lab-kind').value,kind);assert.equal(f.w.document.activeElement,f.$('tab-lab'));
      f.$('tab-lab').dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
      assert.equal(f.w.document.activeElement,f.$('tab-ocr'));assert.equal(f.$('feature-lab').hidden,true);
      f.w.document.dispatchEvent(new f.w.CustomEvent('book-assistant:open',{detail:{feature:'python'}}));
      assert.equal(f.$('feature-lab').hidden,false);assert.equal(f.$('lab-kind').value,'python');
      assert.equal(f.$('feature-python').hidden,false);assert.equal(f.$('feature-hardware').hidden,true);
      assert.equal(f.$('tab-lab').getAttribute('aria-selected'),'true');
    }finally{f.close();}
  }
});

test('voice asks use current book, section, quote and conversation without clearing the typed draft',async()=>{
  const f=fixture();try{
    f.$('open').click();await settle();f.$('history').value='legacy';f.$('history').dispatchEvent(new f.w.Event('change'));await settle();
    f.w.BookAssistantMath={selectedText:()=> '保留选中的公式'};f.w.document.dispatchEvent(new f.w.Event('selectionchange'));
    f.$('question').value='尚未写完的草稿';f.w.document.querySelector('main h1').id='current-section';
    let praise=0;f.w.BookCompanion={trigger:()=>praise++};
    const controller=new f.w.AbortController(),answer=f.w.BookAssistantAI.askVoice('语音问题',{signal:controller.signal});await settle();
    const body=f.requests.find(r=>r.url.endsWith('/ask')).body;
    assert.equal(body.book,'sample');assert.equal(body.chapter,'ch.html');assert.equal(body.selection,'保留选中的公式');assert.equal(body.section,'current-section');assert.equal(body.conversation,'legacy');assert.equal(body.voice,true);assert.deepEqual(body.images,[]);
    f.state.source.emit('done',{status:'completed',text:'语音回答',html:'<p>语音回答</p>'});assert.equal(await answer,'语音回答');
    assert.equal(f.$('question').value,'尚未写完的草稿');assert.equal(f.$('quote-text').textContent,'保留选中的公式');assert.equal(praise,0);
  }finally{f.close();}
});

test('canceling a voice question cancels its own job and never resolves audio after completion',async()=>{
  const f=fixture();try{
    const controller=new f.w.AbortController();const answer=f.w.BookAssistantAI.askVoice('停止这个问题',{signal:controller.signal});
    const rejection=assert.rejects(answer,{name:'AbortError'});await settle();controller.abort();await rejection;await settle();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/jobs/job/cancel')).length,1);
    f.state.source.emit('done',{status:'interrupted',text:'已停止',html:'<p>已停止</p>'});assert.equal(f.$('send').disabled,false);
  }finally{f.close();}
});

test('stop during POST still cancels the returned job and preserves the draft',async()=>{
  let release;const f=fixture();try{
    f.state.delayAsk=new Promise(r=>release=r);f.$('question').value='留住草稿';const controller=new f.w.AbortController();
    const answer=f.w.BookAssistantAI.askVoice('待取消问题',{signal:controller.signal}),rejection=assert.rejects(answer,{name:'AbortError'});await settle();controller.abort();release();await rejection;await settle();
    assert.ok(f.requests.some(r=>r.url.endsWith('/jobs/job/cancel')));assert.equal(f.$('question').value,'留住草稿');
    f.state.source.emit('done',{status:'interrupted',text:'停止',html:'停止'});
  }finally{f.close();}
});

test('voice does not interrupt an existing typed AI question',async()=>{
  const f=fixture();try{
    f.$('question').value='文字提问';f.$('ask-form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
    await assert.rejects(f.w.BookAssistantAI.askVoice('新语音问题'),/已有讲解/);
    assert.equal(f.requests.filter(r=>r.url.endsWith('/ask')).length,1);assert.equal(f.requests.filter(r=>r.url.endsWith('/cancel')).length,0);
  }finally{f.close();}
});

test('simultaneous voice and typed submission during connect reserve only one AI job',async()=>{
  const f=fixture();try{
    const answer=f.w.BookAssistantAI.askVoice('语音先发起');f.$('question').value='连接时仍在输入的草稿';f.$('ask-form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
    assert.equal(f.requests.filter(r=>r.url.endsWith('/ask')).length,1);assert.equal(f.$('question').value,'连接时仍在输入的草稿');
    f.state.source.emit('done',{status:'completed',text:'好了',html:'好了'});assert.equal(await answer,'好了');
  }finally{f.close();}
});
