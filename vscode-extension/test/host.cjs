const vscode=require('vscode'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const report=[];const output=process.env.BA_TEST_REPORT;
 try{
  const ext=vscode.extensions.getExtension('reading-assistant.book-assistant');assert.ok(ext);
  const app=await ext.activate();report.push('activate/discovery');
  const n=await app.openNotebook('a'.repeat(32));assert.equal(n.cellCount,1);
  await vscode.commands.executeCommand('notebook.selectKernel',{extension:'reading-assistant.book-assistant',id:'book-assistant-runtime'});
  const text=new vscode.WorkspaceEdit();text.replace(n.cellAt(0).document.uri,new vscode.Range(0,0,1,0),'print(42)\n');assert.ok(await vscode.workspace.applyEdit(text));assert.ok(await n.save());
  let row=await app.api.request('/_assist/notebooks/'+'a'.repeat(32));assert.equal(row.document.cells[0].source,n.cellAt(0).document.getText());report.push('native notebook edit/save/identity');
  await app.executor.run([n.cellAt(0)],n);await pause(100);
  assert.match(Buffer.from(n.cellAt(0).outputs[0].items[0].data).toString(),/42/);report.push('controller execute/output/order');
  await app.reader.open('/b/test-book/chapter.html');
  const anchor=await app.reader.operation('reader',{op:'anchor'},20000);assert.equal(anchor.context.book,'test-book');assert.equal(anchor.anchor.block_id,'p');report.push('real Webview iframe bridge');
  const result=await app.reader.execute('a'.repeat(32),{id:'b'.repeat(32),language:'javascript',source:'42'});assert.equal(result.status,'finished');assert.equal(result.outputs[0].text,'browser bridge OK');report.push('browser runtime handshake and result');
  await vscode.window.showNotebookDocument(n);await vscode.commands.executeCommand('bookAssistant.addTypst');await app.executor.run([n.cellAt(1)],n);assert.equal(n.cellAt(1).outputs[0].items[0].mime,'image/svg+xml');report.push('Typst native output');
  await vscode.commands.executeCommand('bookAssistant.grade');row=await app.api.request('/_assist/notebooks/'+'a'.repeat(32));assert.equal(row.grades[0].status,'completed');report.push('AI grading snapshot endpoint');
  await app.api.request('/test/remote-edit',{});await app.executor.pull(n);assert.equal(n.metadata.ba.prompt,'来自网页的新编辑');assert.equal(n.isDirty,false);report.push('clean notebook pulls browser revision');
  const edit2=new vscode.WorkspaceEdit();edit2.replace(n.cellAt(0).document.uri,new vscode.Range(0,0,1,0),'print(99)\n');await vscode.workspace.applyEdit(edit2);
  await app.api.request('/test/remote-edit',{});await app.executor.pull(n);assert.match(n.cellAt(0).document.getText(),/99/);assert.equal(n.isDirty,true);report.push('dirty notebook retains local edits');
  const uri=n.uri;await app.api.request('/test/remote-edit',{});
  const copy=app.store.snapshot(n);copy.document.prompt='本机草稿';
  await assert.rejects(()=>app.store.writeFile(uri,Buffer.from(JSON.stringify(copy))),e=>e.status===409);
  const draft=JSON.parse(await fs.readFile(app.store.draft(copy.id),'utf8'));assert.equal(draft.document.prompt,'本机草稿');
  row=await app.api.request('/_assist/notebooks/'+copy.id);assert.equal(row.document.prompt,'来自网页的新编辑');report.push('conflict 409 retains both versions');
  if(output)await fs.writeFile(output,JSON.stringify({ok:true,checks:report},null,2));
 }catch(e){if(output)await fs.writeFile(output,JSON.stringify({ok:false,checks:report,error:e.stack},null,2));throw e;}
}
module.exports={run};
