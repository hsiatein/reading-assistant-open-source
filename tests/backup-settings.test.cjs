const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
async function fixture(){
 const dom=new JSDOM(fs.readFileSync('app/settings.html','utf8'),{url:'http://reader.test/settings',runScripts:'outside-only'}),w=dom.window,calls=[];
 let state={enabled:true,retain:100,count:4,total_bytes:2097152,latest:{created:1700000000},next_backup:1900000000,running:false,directory:'/data/automatic-backups',recent:[]},error=false;
 w.setTimeout=()=>1;w.clearTimeout=()=>{};
 w.fetch=async(url,opts={})=>{calls.push({url,opts});if(error)throw Error('连接失败');
  if(url.endsWith('/settings'))state={...state,...JSON.parse(opts.body)};
  if(url.endsWith('/run'))state.running=true;
  return {ok:true,json:async()=>({...state})};};
 w.eval(fs.readFileSync('app/backup-settings.js','utf8'));await settle();
 return {w,calls,$:id=>w.document.getElementById('ba-backup-'+id),update:data=>Object.assign(state,data),fail:()=>error=true,close:()=>w.close()};
}
test('settings show real count and archive bytes, persist policy, and start a protected manual backup',async()=>{
 const f=await fixture();try{
  assert.equal(f.$('count').textContent,'4 份');assert.equal(f.$('bytes').textContent,'2.00 MiB');
  f.$('retain').value='20';f.$('retain').dispatchEvent(new f.w.Event('input'));
  f.$('form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();
  let call=f.calls.at(-1);assert.equal(call.url,'/_assist/backups/settings');assert.equal(JSON.parse(call.opts.body).retain,20);assert.equal(call.opts.headers['X-Book-Assistant'],'1');
  f.$('run').click();await settle();assert.equal(f.calls.at(-1).url,'/_assist/backups/run');assert.equal(f.$('fields').disabled,true);
  f.update({running:false,count:5,total_bytes:3145728});f.$('refresh').click();await settle();
  assert.equal(f.$('count').textContent,'5 份');assert.equal(f.$('fields').disabled,false);
 }finally{f.close();}
});
test('status refresh preserves edits, displays failures as text and never reports a failed save as saved',async()=>{
 const f=await fixture();try{
  f.$('retain').value='30';f.$('retain').dispatchEvent(new f.w.Event('input'));
  f.update({error:'<b>磁盘已满</b>',count:7});f.$('refresh').click();await settle();
  assert.equal(f.$('retain').value,'30');assert.equal(f.$('count').textContent,'7 份');assert.equal(f.$('status').querySelector('b'),null);assert.match(f.$('status').textContent,/磁盘已满/);
  f.fail();f.$('form').dispatchEvent(new f.w.Event('submit',{cancelable:true}));await settle();assert.match(f.$('status').textContent,/连接失败/);
 }finally{f.close();}
});
