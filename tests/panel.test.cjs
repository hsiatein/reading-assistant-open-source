const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
async function settle(){for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));}
function fixture(ready=true){
  const panel=fs.readFileSync(path.join(root,'app/panel.html'),'utf8');
  const dom=new JSDOM(`<main><h1>样条</h1></main>${panel}<script id="book-assistant-context" type="application/json">{"book":"sample","bookTitle":"样条","chapter":"ch.html"}</script>`,{url:'http://reader.test/b/sample/ch.html',runScripts:'outside-only'});
  const w=dom.window,requests=[],state={ready};
  w.EventSource=class {constructor(url){requests.push({url});}addEventListener(){}close(){}};
  w.fetch=async(url,options={})=>{
    requests.push({url,body:options.body&&JSON.parse(options.body)});let status=200,data;
    if(url.endsWith('/status')){status=state.ready?200:503;data=state.ready?{ready:true,model:'Test model'}:{detail:'Codex 暂时不可用'};}
    else if(url.includes('/conversations?'))data=[{id:'legacy',title:'旧对话'}];
    else if(url.endsWith('/conversations/legacy'))data={id:'legacy',messages:[{role:'user',text:'先前的问题',images:[]}]};
    else if(url.endsWith('/ask'))data={conversation:'new',job:'job',images:[]};
    else throw Error('Unexpected request: '+url);
    return {ok:status===200,status,json:async()=>data};
  };
  w.eval(fs.readFileSync(path.join(root,'app/panel.js'),'utf8'));
  return {w,state,requests,$:id=>w.document.getElementById('ba-'+id),close:()=>w.close()};
}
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
