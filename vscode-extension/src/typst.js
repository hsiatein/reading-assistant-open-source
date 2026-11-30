'use strict';
const vscode=require('vscode');
const {TYPE}=require('./model');

// Backend positions use Unicode code points; VS Code positions use UTF-16.
const column=(line,utf16)=>Array.from(line.slice(0,utf16)).length;
const character=(line,points)=>Array.from(line).slice(0,points).join('').length;
function installTypst(context,api,log){
  const selector={language:'typst',notebookType:TYPE};
  const enabled=()=>vscode.workspace.isTrusted&&vscode.workspace.getConfiguration('bookAssistant').get('typstIntelliSense',true);
  const point=(doc,p)=>new vscode.Position(Math.max(0,p.line-1),character(doc.lineAt(Math.min(doc.lineCount-1,Math.max(0,p.line-1))).text,p.column));
  async function request(kind,doc,pos,token){
    if(!enabled()||doc.getText().length>60000)return null;
    const controller=new AbortController(),sub=token?.onCancellationRequested(()=>controller.abort()),version=doc.version;
    if(token?.isCancellationRequested){sub?.dispose();return null;}
    try{
      const result=await api.request('/_assist/typst/analysis',{kind,code:doc.getText(),line:pos.line+1,column:column(doc.lineAt(pos.line).text,pos.character)},{signal:controller.signal,timeout:12000});
      if(doc.version!==version||token?.isCancellationRequested||result.unavailable)return null;return result;
    }catch(e){if(!controller.signal.aborted)log.appendLine('Typst：'+e.message);return null;}finally{sub?.dispose();}
  }
  context.subscriptions.push(vscode.languages.registerCompletionItemProvider(selector,{
    async provideCompletionItems(doc,pos,token){const result=await request('complete',doc,pos,token);return result?.items?.map(v=>{
      const item=new vscode.CompletionItem(v.label,{function:vscode.CompletionItemKind.Function,snippet:vscode.CompletionItemKind.Snippet,keyword:vscode.CompletionItemKind.Keyword}[v.type]||vscode.CompletionItemKind.Variable);
      item.detail=v.detail;item.documentation=v.doc;item.insertText=v.snippet?new vscode.SnippetString(v.insertText):v.insertText;
      if(v.range)item.range=new vscode.Range(point(doc,v.range.from),point(doc,v.range.to));return item;
    });}
  },'#','.','@'),vscode.languages.registerHoverProvider(selector,{
    async provideHover(doc,pos,token){const data=await request('hover',doc,pos,token);if(data?.info?.length)return new vscode.Hover(data.info.map(i=>{const text=new vscode.MarkdownString();text.appendText(i.label+'\n\n'+i.doc);return text;}));}
  }),vscode.languages.registerDefinitionProvider(selector,{
    async provideDefinition(doc,pos,token){const data=await request('definition',doc,pos,token);return data?.targets?.map(t=>new vscode.Location(doc.uri,point(doc,t)));}
  }),vscode.languages.registerSignatureHelpProvider(selector,{
    async provideSignatureHelp(doc,pos,token){const data=await request('signature',doc,pos,token);if(!data?.signatures?.length)return;
      const help=new vscode.SignatureHelp();help.activeSignature=0;help.activeParameter=data.signatures[0].active||0;
      help.signatures=data.signatures.map(s=>{const result=new vscode.SignatureInformation(s.label,s.doc);result.parameters=s.parameters.map(p=>new vscode.ParameterInformation(p));return result;});return help;
    }
  },'(',',',':'));
  const diagnostics=vscode.languages.createDiagnosticCollection('book-assistant-typst');
  let timer,activeController;
  const eligible=doc=>doc?.languageId==='typst'&&vscode.workspace.notebookDocuments.some(n=>n.notebookType===TYPE&&n.getCells().some(c=>c.document===doc));
  function schedule(doc){
    if(!eligible(doc))return;clearTimeout(timer);activeController?.cancel();
    timer=setTimeout(async()=>{
      if(doc.isClosed||!enabled()){diagnostics.delete(doc.uri);return;}
      const source=new vscode.CancellationTokenSource();activeController=source;
      try{const data=await request('diagnostics',doc,new vscode.Position(0,0),source.token);if(data&&!doc.isClosed)diagnostics.set(doc.uri,(data.diagnostics||[]).map(d=>new vscode.Diagnostic(new vscode.Range(point(doc,d),point(doc,{line:d.end_line||d.line,column:d.end_column??d.column})),d.message,d.severity==='error'?vscode.DiagnosticSeverity.Error:vscode.DiagnosticSeverity.Warning)));}
      finally{source.dispose();if(activeController===source)activeController=null;}
    },1200);
  }
  context.subscriptions.push(diagnostics,vscode.workspace.onDidChangeTextDocument(e=>schedule(e.document)),vscode.window.onDidChangeActiveTextEditor(e=>schedule(e?.document)),vscode.workspace.onDidCloseTextDocument(doc=>diagnostics.delete(doc.uri)),{dispose(){clearTimeout(timer);activeController?.cancel();}});
  return {request};
}
module.exports={installTypst,column,character};
