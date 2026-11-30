const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
test('editor discussion imports preserve existing drafts and save only after explicit submit',async()=>{
 const f=await fixture();try{
  f.find('引用回复').click();f.input.value='已有草稿';f.input.dispatchEvent(new f.w.Event('input'));
  const result=f.w.BookAssistantDiscussions.compose({text:'$ x^2 $',kind:'typst'});await settle();
  const drafts=JSON.parse(f.w.localStorage.getItem('book-assistant:discussion:drafts:test:index.html'));
  assert.equal(drafts[f.board].text,'已有草稿');assert.equal(drafts[result.id].text,'$ x^2 $');assert.equal(drafts[result.id].kind,'typst');
  assert.equal(f.requests.some(r=>r.body),false);assert.throws(()=>f.w.BookAssistantDiscussions.compose({text:'',kind:'html'}),/无效/);
 }finally{f.close();}
});
async function fixture(){
 const board='a'.repeat(32),first='b'.repeat(32),second='c'.repeat(32);
 const dom=new JSDOM('<main><p id="anchor">原文</p></main><script id="book-assistant-context" type="application/json">{"book":"test","chapter":"index.html"}</script><div id="ba-comments-list"></div><input id="ba-comments-deleted" type="checkbox"><span id="ba-comments-status"></span><button id="ba-comments-new"></button><button id="ba-comments-refresh"></button><div id="ba-comment-placement"></div><button id="ba-comment-placement-cancel"></button>',{url:'http://reader.test',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,scrolls=[],focuses=[],requests=[];
 w.HTMLElement.prototype.scrollIntoView=function(options){scrolls.push({node:this,options});};
 const focus=w.HTMLElement.prototype.focus;w.HTMLElement.prototype.focus=function(options){focuses.push({node:this,options});return focus.call(this,options);};
 const row={id:board,revision:1,anchor:{block_id:'anchor',quote:'原文',edge:'after',index:0},count:2,posts:[{id:first,role:'user',kind:'markdown',text:'很长的讨论。'.repeat(1000),assets:[],revision:1,status:'completed',created:1},{id:second,role:'assistant',kind:'markdown',text:'目标回复',assets:[],revision:1,status:'completed',created:2}]};
 w.localStorage.setItem('book-assistant:discussion:open:test:index.html',JSON.stringify([board]));
 w.BookDiscussionText={render:async(target,p)=>{target.textContent=p.text;},cancel(){}};
 w.fetch=async(url,options={})=>{requests.push({url,body:options.body?JSON.parse(options.body):null});return {ok:true,json:async()=>structuredClone(url.includes('deleted=true')?[]:url.includes('discussions?')?[row]:row)};};
 w.eval(fs.readFileSync('app/discussions.js','utf8'));await settle();scrolls.length=focuses.length=0;
 const form=w.document.querySelector('.ba-discussion-composer'),input=form.querySelector('textarea');
 return {w,board,first,second,form,input,scrolls,focuses,requests,find:(text,root=w.document)=>[...root.querySelectorAll('button')].find(b=>b.textContent===text),draft:()=>JSON.parse(w.localStorage.getItem('book-assistant:discussion:drafts:test:index.html'))[board],close:()=>w.close()};
}
test('quoting a reply in a long board reveals the composer and focuses without a second scroll',async()=>{
 const f=await fixture();try{
  const paper=f.w.document.querySelector('[data-post-id="'+f.second+'"]');f.find('引用回复',paper).click();await settle();
  assert.equal(f.form.hidden,false);assert.equal(f.draft().reply_to,f.second);assert.equal(f.w.document.activeElement,f.input);
  assert.equal(f.scrolls.length,1);assert.equal(f.scrolls[0].node,f.form);assert.equal(f.scrolls[0].options.block,'start');
  assert.equal(f.focuses.at(-1).options.preventScroll,true);assert.equal(f.requests.some(x=>x.body),false);
 }finally{f.close();}
});
test('quoting with an unsaved preview returns to that draft without replacing text or its reference',async()=>{
 const f=await fixture();try{
  f.find('引用回复',f.w.document.querySelector('[data-post-id="'+f.second+'"]')).click();f.input.value='我的未保存推导';f.input.dispatchEvent(new f.w.Event('input'));
  f.find('预览',f.form).click();await settle();assert.equal(f.input.closest('.ba-discussion-source').hidden,true);
  f.scrolls.length=0;f.find('引用回复',f.w.document.querySelector('[data-post-id="'+f.first+'"]')).click();await settle();
  assert.equal(f.draft().text,'我的未保存推导');assert.equal(f.draft().reply_to,f.second);assert.equal(f.input.closest('.ba-discussion-source').hidden,false);
  assert.equal(f.scrolls.length,1);assert.equal(f.scrolls[0].node,f.form);assert.equal(f.w.document.activeElement,f.input);
 }finally{f.close();}
});
test('sidebar resumes a draft at the composer while ordinary board navigation keeps its target',async()=>{
 const f=await fixture();try{
  f.find('引用回复').click();f.scrolls.length=0;f.find('继续未保存的草稿').click();assert.equal(f.scrolls.at(-1).node,f.form);
  f.find('取消修改',f.form).click();f.scrolls.length=0;
  f.w.document.querySelector('#ba-comments-list .ba-comments-item').click();await settle();
  assert.equal(f.scrolls[0].node,f.w.document.querySelector('.ba-discussion'));assert.equal(f.form.hidden,true);
 }finally{f.close();}
});
