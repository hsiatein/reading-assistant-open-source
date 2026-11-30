const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
async function settle(){for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));}
function fixture(format='interactive'){
 const dom=new JSDOM('<details class="ba-discussion" open></details>',{url:'http://reader.test',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,calls=[];let refreshes=0;
 w.fetch=async(url,options={})=>{calls.push({url,body:options.body?JSON.parse(options.body):null});const data=url.endsWith('/revise')?{id:'b'.repeat(32)}:url.includes('artifact-preview')?{html:'<p>Preview</p>'}:{title:'交互测试',source:'<canvas></canvas>',format,width:640,height:360};return {ok:true,json:async()=>data};};
 w.eval(fs.readFileSync(path.join(__dirname,'../app/artifacts.js'),'utf8'));const a={id:'a'.repeat(32),title:'交互测试',format,width:640,height:360};const card=w.BookAssistantArtifacts.render(a,{revision:7},async()=>{refreshes++;},s=>calls.push({reply:s}));w.document.querySelector('details').append(card);
 return {w,card,calls,find:s=>[...card.querySelectorAll('button')].find(n=>n.textContent===s),get refreshes(){return refreshes;},close:()=>w.close()};
}
test('interactive artifact runs on click in a sandbox; reset, stop and collapse release it',async()=>{const f=fixture();try{assert.equal(f.card.querySelector('iframe'),null);assert.ok(f.card.querySelector('img'));f.find('运行交互').click();let frame=f.card.querySelector('iframe');assert.equal(frame.getAttribute('sandbox'),'allow-scripts');assert.equal(frame.getAttribute('referrerpolicy'),'no-referrer');assert.match(frame.src,/\/preview\?token=[a-f0-9]{32}$/);f.find('重置').click();assert.notEqual(f.card.querySelector('iframe'),frame);f.find('停止').click();assert.equal(f.card.querySelector('iframe'),null);f.find('运行交互').click();const board=f.w.document.querySelector('.ba-discussion');board.open=false;board.dispatchEvent(new f.w.Event('toggle'));assert.equal(f.card.querySelector('iframe'),null);f.find('请 AI 修改').click();assert.match(f.calls.at(-1).reply,/artifact_id: a+/);}finally{f.close();}});
test('source editing keeps drafts, previews without publishing and saves with paper revision',async()=>{const f=fixture();try{const editor=f.card.querySelector('.ba-artifact-editor');editor.open=true;editor.dispatchEvent(new f.w.Event('toggle'));await settle();const source=editor.querySelector('textarea');assert.equal(source.value,'<canvas></canvas>');source.value='<h1>Changed</h1>';source.dispatchEvent(new f.w.Event('input'));assert.equal(f.w.localStorage.getItem('book-assistant:artifact:source:'+'a'.repeat(32)),source.value);f.find('预览草稿').click();await settle();assert.match(f.calls.at(-1).url,/^\/_assist\/artifact-preview\?token=[a-f0-9]{32}$/);assert.equal(f.refreshes,0);assert.equal(f.card.querySelector('iframe').srcdoc,'<p>Preview</p>');f.find('保存新版本').click();await settle();assert.equal(f.calls.at(-1).body.post_revision,7);assert.equal(f.calls.at(-1).body.source,source.value);assert.equal(f.refreshes,1);}finally{f.close();}});
test('video artifacts expose native controls and never autoplay',()=>{const f=fixture('video');try{const video=f.card.querySelector('video');assert.ok(video.controls);assert.equal(video.autoplay,false);assert.equal(video.preload,'metadata');assert.equal(f.card.querySelector('iframe'),null);}finally{f.close();}});

test('ready is source/token bound; runtime failure is visible, persistent and included in AI repair',async()=>{
 const f=fixture();try{
  const reports=[];f.w.BookVisualDelivery={report:async d=>reports.push(d)};
  f.find('运行交互').click();const frame=f.card.querySelector('iframe'),token=new URL(frame.src).searchParams.get('token');
  const send=(kind,extra={},over={})=>f.w.dispatchEvent(new f.w.MessageEvent('message',{origin:'null',source:frame.contentWindow,data:{channel:'book-visual-runtime',kind,token,...extra},...over}));
  assert.match(f.card.querySelector('.ba-artifact-status').textContent,/等待首帧/);
  send('ready',{}, {source:f.w});send('ready',{token:'forged'});assert.match(f.card.querySelector('.ba-artifact-status').textContent,/等待首帧/);
  send('ready');await settle();assert.equal(reports[0].state,'ready');assert.match(f.card.querySelector('.ba-artifact-status').textContent,/首帧已就绪/);
  send('error',{message:'late frame failure'});send('ready');await settle();assert.equal(reports.at(-1).state,'error');assert.match(f.card.textContent,/late frame failure/);
  f.find('请 AI 修改').click();assert.match(f.calls.at(-1).reply,/late frame failure/);
  f.find('停止').click();send('error',{message:'stale event'});assert.doesNotMatch(f.card.textContent,/stale event/);
 }finally{f.close();}
});
