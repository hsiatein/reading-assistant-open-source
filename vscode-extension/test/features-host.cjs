const vscode=require('vscode'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const checks=[],out=process.env.BA_TEST_REPORT;
 try{
  const ext=vscode.extensions.getExtension('reading-assistant.book-assistant'),app=await ext.activate();
  const names=await vscode.commands.getCommands(true);for(const n of ['openSettings','openHistory','explainSelection','readSelection','ocrFile','ocrText','insertFormula','convertTypst','openLecture','openHardware','createGraph','voiceChat','fullExercise'])assert.ok(names.includes('bookAssistant.'+n),n);checks.push('native toolbox and contextual commands registered');
  const history=await app.toolset.refreshHistory();assert.equal(history[0].percent,50);checks.push('native reading history uses existing backend positions');
  await app.reader.open('/b/test-book/chapter.html');
  for(const feature of ['ai','read','lecture','python','hardware','ocr','comments','history'])assert.equal((await app.toolset.operation({op:'feature',feature})).opened,feature);checks.push('eight assistant features open through real Webview bridge');
  const doc=await vscode.workspace.openTextDocument({content:'selected explanation',language:'plaintext'}),editor=await vscode.window.showTextDocument(doc);editor.selection=new vscode.Selection(0,0,0,doc.getText().length);
  await vscode.commands.executeCommand('bookAssistant.explainSelection');await pause(200);
  const observed=await app.api.request('/test/observed');assert.equal(observed.at(-1).quote,'selected explanation');assert.match(observed.at(-1).question,/解释/);checks.push('native selection reaches actual AI composer without automatic submission');
  const draft=await app.toolset.operation({op:'compose',text:'$ x^2 $',kind:'typst'});assert.equal(draft.draft,true);assert.match(draft.id,/^[a-f0-9]{32}$/);checks.push('discussion draft created through real board implementation');
  const image=path.join(path.dirname(out),'formula.png');await fs.writeFile(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));
  await vscode.window.showTextDocument(doc);editor.selection=new vscode.Selection(0,0,0,doc.getText().length);
  await vscode.commands.executeCommand('bookAssistant.ocrFile',vscode.Uri.file(image));
  let value;for(let i=0;i<60;i++){value=await app.reader.operation('reader',{op:'formula'},10000);if(!value.busy&&value.typst)break;await pause(100);}
  assert.equal(value.latex,'x^2');assert.equal(value.typst,'$ x^2 $');assert.equal(value.busy,false);
  await app.toolset.insertFormula('typst');assert.equal(doc.getText(),'$ x^2 $');checks.push('image import, OCR, real converter worker and guarded native insertion');
  const conversion=await vscode.workspace.openTextDocument({content:'\\frac{1}{2}',language:'typst'}),ce=await vscode.window.showTextDocument(conversion);ce.selection=new vscode.Selection(0,0,0,conversion.getText().length);
  await vscode.commands.executeCommand('bookAssistant.convertTypst');assert.doesNotMatch(conversion.getText(),/\\frac/);assert.match(conversion.getText(),/\$/);checks.push('native LaTeX selection converts in browser Worker and replaces selection');
  const n=await app.openNotebook('a'.repeat(32));await vscode.commands.executeCommand('bookAssistant.addTypst');
  const typst=n.cellAt(n.cellCount-1).document,e=new vscode.WorkspaceEdit();e.insert(typst.uri,new vscode.Position(0,0),'#tab');await vscode.workspace.applyEdit(e);
  const complete=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',typst.uri,new vscode.Position(0,4));assert.ok(complete.items.some(i=>i.label==='table'));checks.push('native Typst Notebook completion uses PC analysis endpoint');
  const a=await vscode.workspace.openTextDocument({content:'keep draft',language:'plaintext'}),ae=await vscode.window.showTextDocument(a);ae.selection=new vscode.Selection(0,0,0,10);
  await vscode.commands.executeCommand('bookAssistant.openOCR');
  const change=new vscode.WorkspaceEdit();change.insert(a.uri,new vscode.Position(0,0),'new ');await vscode.workspace.applyEdit(change);
  const insertion=await app.toolset.insertFormula('latex');assert.equal(insertion.inserted,false);assert.equal(a.getText(),'new keep draft');checks.push('document changed during OCR remains intact; result opens separately');
  if(out)await fs.writeFile(out,JSON.stringify({ok:true,checks},null,2));
 }catch(error){if(out)await fs.writeFile(out,JSON.stringify({ok:false,checks,error:error.stack},null,2));throw error;}
}
module.exports={run};
