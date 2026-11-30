const test=require('node:test'),assert=require('node:assert/strict');
const {FocusTracker}=require('../src/focus-tracker');
const settle=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));};
async function fixture(focused=true){
 let ms=0,fail=false,hold=null;const calls=[];
 const api={request:async(path,body)=>{
  if(path.endsWith('/progress'))return{server_time:1800000000+ms/1000};
  calls.push(JSON.parse(JSON.stringify(body)));if(hold)await hold;if(fail)throw Error('offline');return{added_ms:0};
 }};
 const tracker=new FocusTracker(api,{focused,now:()=>ms});await tracker.initialize();
 return{tracker,calls,tick(n=1){for(let i=0;i<n;i++){ms+=1000;tracker.sample();}},jump(n){ms+=n;tracker.sample();},fail(v){fail=v;},hold(v){hold=v;}};
}
const seconds=f=>f.calls.flatMap(x=>x.intervals).reduce((n,i)=>n+i.end-i.start,0);
test('whole-window focus counts with zero books or Webviews; switching application pauses',async()=>{
 const f=await fixture();
 f.tick(4);await f.tracker.flush();assert.equal(seconds(f),4);
 // There are no dependencies on the active editor, terminal, Notebook or reader.
 f.tick(6);f.tracker.setFocused(false);await settle();assert.equal(seconds(f),10);
 f.tick(20);await f.tracker.flush();assert.equal(seconds(f),10);
 f.tracker.setFocused(true);f.tick(3);await f.tracker.dispose();assert.equal(seconds(f),13);
});
test('background launch and suspend gaps do not create reading time',async()=>{
 const f=await fixture(false);f.tick(8);await f.tracker.flush();assert.equal(seconds(f),0);
 f.tracker.setFocused(true);f.tick(2);f.jump(60000);f.tick(3);await f.tracker.flush();assert.equal(seconds(f),5);
 await f.tracker.dispose();
});
test('retries preserve interval identity and new time accumulates during a slow request',async()=>{
 const f=await fixture();f.tick(4);f.fail(true);await f.tracker.flush();
 f.fail(false);await f.tracker.flush();assert.deepEqual(f.calls[0],f.calls[1]);
 let release;f.hold(new Promise(r=>release=r));f.tick(3);const sending=f.tracker.flush();
 f.tick(2);f.tracker.setFocused(false);release();await sending;f.hold(null);await f.tracker.flush();
 assert.equal(f.calls.at(-1).intervals[0].end-f.calls.at(-1).intervals[0].start,2);
 await f.tracker.dispose();
});
test('shutdown sends its final interval after an in-flight request and expired retries stay bounded',async()=>{
 const f=await fixture();let release;f.hold(new Promise(r=>release=r));f.tick(3);void f.tracker.flush();f.tick(2);
 const closing=f.tracker.dispose();release();await closing;assert.equal(seconds(f),5);
 const g=await fixture();g.tick(5);g.fail(true);await g.tracker.flush();g.fail(false);g.jump(120000);g.tick(2);await g.tracker.flush();
 assert.equal(g.calls.at(-1).intervals.length,1);assert.equal(g.calls.at(-1).intervals[0].end-g.calls.at(-1).intervals[0].start,2);await g.tracker.dispose();
});
