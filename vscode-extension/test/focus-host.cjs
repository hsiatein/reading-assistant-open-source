const vscode=require('vscode'),assert=require('node:assert/strict'),fs=require('node:fs/promises');
async function run(){
 const checks=[],file=process.env.BA_TEST_REPORT;
 try{
  const app=await vscode.extensions.getExtension('reading-assistant.book-assistant').activate();
  const tracker=app.focusTracker;await tracker.initialize();
  assert.equal(tracker.focused,vscode.window.state.focused);assert.equal(app.reader.panels.size,0);
  checks.push('extension activation binds VS Code window focus with no reader panels');
  // Exercise the real extension-host service against an isolated HTTP backend.
  let time=0;tracker.now=()=>time;tracker.ready=false;tracker.queue=[];await tracker.initialize();
  tracker.setFocused(true);
  for(let i=0;i<3;i++){time+=1000;tracker.sample();}await tracker.flush();
  const rows=await app.api.request('/test/focus-requests');assert.ok(rows.some(x=>x.intervals.some(i=>i.end-i.start===3)));
  assert.deepEqual(Object.keys(rows.at(-1)),['intervals']);checks.push('focused host uploads time without book or chapter');
  const count=rows.length;tracker.setFocused(false);for(let i=0;i<20;i++){time+=1000;tracker.sample();}await tracker.flush();
  assert.equal((await app.api.request('/test/focus-requests')).length,count);checks.push('background host pauses uploads');
  tracker.setFocused(true);time+=1000;tracker.sample();await tracker.dispose();
  assert.equal((await app.api.request('/test/focus-requests')).length,count+1);checks.push('shutdown flushes final focused interval');
  await fs.writeFile(file,JSON.stringify({ok:true,checks},null,2));
 }catch(error){await fs.writeFile(file,JSON.stringify({ok:false,checks,error:error.stack},null,2));throw error;}
}
module.exports={run};
