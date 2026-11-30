'use strict';
const vscode=require('vscode');
const fs=require('node:fs/promises');
const path=require('node:path');
const {Api}=require('./api');
const {TYPE,LABELS,uid,validId,amount,progressChanges,endpoint}=require('./model');
const {NotebookStore,Executor}=require('./notebook');
const {startProxy}=require('./proxy');
const {Reader}=require('./reader');
const {FocusTracker}=require('./focus-tracker');
const {installTools}=require('./tools');
const {installTypst}=require('./typst');
let focusTracker;

class Tree {
  constructor(children){this.children=children;this.changed=new vscode.EventEmitter();this.onDidChangeTreeData=this.changed.event;}
  getTreeItem(item){return item;}
  getChildren(item){return this.children(item);}
  refresh(){this.changed.fire();}
}
const item=(label,description,command,collapsible=false)=>{
  const node=new vscode.TreeItem(label,collapsible?vscode.TreeItemCollapsibleState.Collapsed:vscode.TreeItemCollapsibleState.None);
  node.description=description;node.command=command;return node;
};
const command=(name,...args)=>({command:'bookAssistant.'+name,title:name,arguments:args});
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function activate(context) {
  const log=vscode.window.createOutputChannel('阅读助手');context.subscriptions.push(log);
  const api=new Api(vscode.workspace.getConfiguration('bookAssistant').get('serverUrl'));
  focusTracker=new FocusTracker(api,{focused:vscode.window.state.focused,log:message=>log.appendLine('专注计时：'+message)});
  context.subscriptions.push(vscode.window.onDidChangeWindowState(state=>focusTracker.setFocused(state.focused)),focusTracker);
  focusTracker.start();
  const proxy=await startProxy(api.url,context.extensionPath);context.subscriptions.push(proxy);
  const store=new NotebookStore(api,context.globalStorageUri.fsPath);
  context.subscriptions.push(vscode.workspace.registerFileSystemProvider('ba-exercise',store,{isCaseSensitive:true}),store.changed);
  context.subscriptions.push(vscode.workspace.registerNotebookSerializer(TYPE,store.serializer(),{transientOutputs:true,transientCellMetadata:{},transientDocumentMetadata:{}}));
  let books=[],progress=null,page=null,exercises=[],error='',refreshing=false;
  const watchedGrades=new Set(),feedbackPanels=new Map();
  const status=vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left,15);status.command='bookAssistant.openAchievements';status.name='阅读助手成就';context.subscriptions.push(status);
  const openNotebook=async id=>{
    if(!validId(id))throw Error('请选择有效习题。');
    const notebook=await vscode.workspace.openNotebookDocument(store.uri(id));
    await vscode.window.showNotebookDocument(notebook,{viewColumn:vscode.ViewColumn.Two});
    return notebook;
  };
  const reader=new Reader(proxy,info=>{
    page=info.context?.book&&info.context?.chapter?info.context:null;
    if(page)void refreshExercises();else {exercises=[];exerciseTree.refresh();}
  },id=>openNotebook(id).catch(report),log);context.subscriptions.push(reader);
  const executor=new Executor(store,reader,()=>refresh(),log);context.subscriptions.push(executor);
  function report(e){log.appendLine(e.stack||String(e));void vscode.window.showErrorMessage('阅读助手：'+e.message);}
  const library=new Tree(async parent=>{
    if(parent?.book){try{
      const outline=await api.request('/_assist/client/outline?book='+encodeURIComponent(parent.book));
      return outline.chapters.map(c=>item(c.title,'',command('openBook',{url:'/b/'+encodeURIComponent(parent.book)+'/'+c.chapter,title:c.title})));
    }catch(e){return[item('目录连接失败',e.message,command('refresh'))];}}
    if(!books.length)return[item(error?'连接设置':'正在连接书库…',error,command('configure'))];
    return books.map(book=>{const node=item(book.title,book.position?.percent!=null?book.position.percent+'%':'',command('openBook',book),true);node.book=book.id;node.iconPath=new vscode.ThemeIcon('book');node.tooltip=book.position?'上次阅读：'+(book.position.title||book.position.chapter):book.title;return node;});
  });
  const exerciseTree=new Tree(()=>exercises.length?exercises.map(row=>{
    const grade=row.grades?.[0];const label=row.document.prompt==='正上方该题'?'习题工作台':row.document.prompt.slice(0,60);
    const node=item(label,grade?.feedback?.verdict==='correct'?'✓ 已答对':grade?.status==='completed'?'已批改':grade?.status==='running'||grade?.status==='verifying'?'批改中':'v'+row.revision,command('openNotebook',row.id));node.iconPath=new vscode.ThemeIcon('notebook');return node;
  }):[item(page?'本章可新建习题':'打开书页后显示习题','',command(page?'createNotebook':'openLibrary'))]);
  const achievementTree=new Tree(()=>progress?[item('总等级 Lv.'+progress.user_level,progress.username||'',command('openAchievements')),...progress.series.map(s=>{
    const node=item(s.name+' · Lv.'+s.level,amount(s)+' · '+Math.floor(s.fraction*100)+'%',command('openAchievements'));node.tooltip=s.rule+'\n下一级目标：'+(s.id==='reading'?s.next_target/3600:s.next_target)+' '+s.unit;node.iconPath=new vscode.ThemeIcon('star-full');return node;
  })]:[item('连接后同步成就',error,command('refresh'))]);
  for(const [id,tree] of [['library',library],['exercises',exerciseTree],['achievements',achievementTree]])context.subscriptions.push(vscode.window.registerTreeDataProvider('bookAssistant.'+id,tree),tree.changed);
  async function refreshExercises(){if(!page)return;const current=page;try{const rows=await api.request('/_assist/notebooks?'+new URLSearchParams({book:current.book,chapter:current.chapter}));if(page===current){exercises=rows;exerciseTree.refresh();}}catch(e){log.appendLine(e.message);}}
  async function refresh(){
    if(refreshing)return;refreshing=true;
    try{
      const results=await Promise.allSettled([api.request('/_assist/client/catalog'),api.request('/_assist/achievements/progress')]);
      if(results[0].status==='fulfilled'){books=results[0].value.books;error='';}else{error=results[0].reason.message;log.appendLine('书库：'+error);}
      if(results[1].status==='fulfilled'){
        const next=results[1].value,changes=progressChanges(progress,next);progress=next;
        status.text='$(star-full) Lv.'+progress.user_level;status.tooltip=progress.series.map(s=>s.name+'：'+amount(s)+' · Lv.'+s.level).join('\n');status.show();
        if(vscode.workspace.getConfiguration('bookAssistant').get('progressNotifications'))for(const change of changes){
          if(change.upgraded)void vscode.window.showInformationMessage(change.name+' · Lv.'+change.level+'，累计 '+amount(change));
          else {status.text='$(star-full) '+change.name+' '+amount(change)+' · Lv.'+progress.user_level;}
        }
      }else log.appendLine('成就：'+results[1].reason.message);
      library.refresh();achievementTree.refresh();await refreshExercises();
    }finally{refreshing=false;}
  }
  function currentNotebook(){const n=vscode.window.activeNotebookEditor?.notebook;if(n?.notebookType!==TYPE)throw Error('请先选中阅读助手习题。');return n;}
  function currentCell(arg){const cell=arg?.cell||arg;if(cell?.notebook?.notebookType===TYPE)return cell;const editor=vscode.window.activeNotebookEditor;if(editor?.notebook.notebookType!==TYPE)throw Error('请先选中习题单元格。');return editor.notebook.cellAt(editor.selection.start);}
  const register=(name,fn)=>context.subscriptions.push(vscode.commands.registerCommand('bookAssistant.'+name,(...args)=>Promise.resolve().then(()=>fn(...args)).catch(report)));
  const toolset=installTools({context,api,reader,register,report,treeItem:item,command,Tree,getBooks:()=>books});
  installTypst(context,api,log);
  register('configure',async()=>{const value=await vscode.window.showInputBox({title:'阅读助手服务器',value:api.url,prompt:'本机入口或局域网服务器的阅读助手地址，例如 http://localhost:9540',validateInput:v=>{try{endpoint(v);}catch(e){return e.message;}}});if(value){await vscode.workspace.getConfiguration('bookAssistant').update('serverUrl',endpoint(value),vscode.ConfigurationTarget.Global);if(await vscode.window.showInformationMessage('服务器地址已保存，重新加载窗口后生效。','重新加载')==='重新加载')await vscode.commands.executeCommand('workbench.action.reloadWindow');}});
  register('refresh',refresh);
  register('openLibrary',()=>reader.open('/'));
  register('openBook',book=>reader.open(book.url||'/'));
  register('openAchievements',()=>reader.open('/achievements','achievements'));
  register('openNotebook',openNotebook);
  register('fullExercise',async()=>{
    const n=currentNotebook(),row=await executor.save(n);
    await reader.open('/b/'+encodeURIComponent(row.book)+'/'+row.chapter+'#exercise-'+row.id);
    return reader.operation('reader',{op:'exercise',id:row.id},25000);
  });
  register('createNotebook',async()=>{
    const selected=await reader.operation('reader',{op:'anchor'},20000);
    const row=await api.request('/_assist/notebooks',{id:uid(),book:selected.context.book,chapter:selected.context.chapter,document:{title:'习题工作台',prompt:selected.prompt,anchor:selected.anchor,cells:[{id:uid(),kind:'typst',language:'python',source:''},{id:uid(),kind:'code',language:'pyodide',source:''}]}});
    await refreshExercises();return openNotebook(row.id);
  });
  register('prompt',async()=>{const n=currentNotebook(),value=await vscode.window.showInputBox({title:'题目 / 要解决的问题',value:n.metadata.ba.prompt});if(value!==undefined){const edit=new vscode.WorkspaceEdit();edit.set(n.uri,[vscode.NotebookEdit.updateNotebookMetadata({...n.metadata,ba:{...n.metadata.ba,prompt:value}})]);await vscode.workspace.applyEdit(edit);}});
  register('addTypst',async()=>{const n=currentNotebook(),cell=new vscode.NotebookCellData(vscode.NotebookCellKind.Code,'','typst');cell.metadata={ba:{id:uid(),kind:'typst',language:'python'}};const edit=new vscode.WorkspaceEdit();edit.set(n.uri,[vscode.NotebookEdit.insertCells(n.cellCount,[cell])]);await vscode.workspace.applyEdit(edit);});
  register('runtime',async arg=>{
    const cell=currentCell(arg),caps=await api.request('/_assist/code/capabilities');
    const chosen=await vscode.window.showQuickPick(Object.entries(LABELS).map(([id,label])=>({id,label,description:caps.languages[id]?.ready?'可用':caps.languages[id]?.detail||'等待服务',ready:caps.languages[id]?.ready===true})),{title:'单元格运行环境'});
    if(!chosen)return;if(!chosen.ready){void vscode.window.showInformationMessage(chosen.description);return;}
    const language=({pyodide:'python',rustwasm:'rust',verilator:'verilog',renode:'c',circuitjs:'plaintext'})[chosen.id]||chosen.id;
    const edit=new vscode.WorkspaceEdit();edit.set(cell.notebook.uri,[vscode.NotebookEdit.updateCellMetadata(cell.index,{...cell.metadata,ba:{...cell.metadata.ba,id:cell.metadata.ba?.id||uid(),kind:'code',language:chosen.id}})]);await vscode.workspace.applyEdit(edit);await vscode.languages.setTextDocumentLanguage(cell.document,language);
  });
  async function showFeedback(id){
    let panel=feedbackPanels.get(id);
    if(!panel){panel=vscode.window.createWebviewPanel('bookAssistant.feedback','AI 批改与追问',vscode.ViewColumn.Beside,{enableScripts:true,localResourceRoots:[]});feedbackPanels.set(id,panel);panel.onDidDispose(()=>feedbackPanels.delete(id));
      panel.webview.onDidReceiveMessage(async m=>{try{
        if(m.type==='reply'&&validId(m.grade)&&typeof m.question==='string'&&m.question.trim()){
          if(!vscode.workspace.isTrusted)throw Error('请先信任工作区。');
          await api.request('/_assist/notebooks/'+id+'/grades/'+m.grade+'/reply',{question:m.question.trim(),cell_id:m.cell||null});watchedGrades.add(id);await updateFeedback(id);
        }
      }catch(e){void panel.webview.postMessage({type:'replyError',error:e.message});report(e);}});
    }else panel.reveal();
    await updateFeedback(id);
  }
  async function updateFeedback(id){
    const panel=feedbackPanels.get(id);if(!panel)return;
    const row=await api.request('/_assist/notebooks/'+id),nonce=uid();
    const cellLabel=id=>{const at=row.document.cells.findIndex(c=>c.id===id);return at>=0?'第 '+(at+1)+' 格':'历史单元格 '+id.slice(0,8);};
    const cards=row.grades.map((g,i)=>`<details ${i===0?'open':''}><summary>${escape(g.status)} · v${g.revision} · ${new Date(g.created*1000).toLocaleString()}</summary><pre>${escape(g.feedback?.summary||g.answer||'正在批改…')}</pre>${(g.feedback?.cells||[]).map(c=>'<details><summary>'+escape(cellLabel(c.cell_id))+'</summary><pre>'+escape(c.feedback)+'</pre>'+(c.proposal?'<pre>'+escape(c.proposal)+'</pre>':'')+'</details>').join('')}${g.status==='completed'?'<label>回复对象 <select data-cell="'+g.id+'"><option value="">整体批改</option>'+(g.feedback?.cells||[]).map(c=>'<option value="'+escape(c.cell_id)+'">'+escape(cellLabel(c.cell_id))+'</option>').join('')+'</select></label><textarea data-question="'+g.id+'" placeholder="回复／指出批改问题"></textarea><button data-grade="'+g.id+'">回复这次批改</button>':''}</details>`).join('');
    panel.webview.html=`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}';"><style nonce="${nonce}">body{font:14px/1.7 var(--vscode-font-family);padding:20px}details{padding:12px 0;border-bottom:1px solid var(--vscode-panel-border)}pre{white-space:pre-wrap;font:inherit}textarea{box-sizing:border-box;width:100%;min-height:80px;color:var(--vscode-input-foreground);background:var(--vscode-input-background)}button{margin-top:8px;padding:6px 14px;color:var(--vscode-button-foreground);background:var(--vscode-button-background);border:0}</style></head><body><h2>AI 批改与追问</h2>${cards||'<p>提交批改后将在这里显示结果。</p>'}<p id="error" role="status"></p><script nonce="${nonce}">const api=acquireVsCodeApi();document.addEventListener('click',e=>{const b=e.target.closest('[data-grade]');if(b){const question=document.querySelector('[data-question="'+b.dataset.grade+'"]').value,cell=document.querySelector('[data-cell="'+b.dataset.grade+'"]').value;if(question.trim()){api.postMessage({type:'reply',grade:b.dataset.grade,question,cell});b.disabled=true;}}});addEventListener('message',e=>{if(e.data?.type==='replyError'){document.getElementById('error').textContent=e.data.error;document.querySelectorAll('[data-grade]').forEach(b=>b.disabled=false);}});</script></body></html>`;
  }
  register('feedback',()=>showFeedback(store.id(currentNotebook().uri)));
  register('grade',async()=>{
    if(!vscode.workspace.isTrusted){await vscode.workspace.requestWorkspaceTrust();if(!vscode.workspace.isTrusted)return;}
    const n=currentNotebook(),row=await executor.save(n);
    await api.request('/_assist/notebooks/'+row.id+'/grade',{revision:row.revision,verify:true,solution:false,question:''});
    watchedGrades.add(row.id);await refresh();await showFeedback(row.id);
  });
  register('reconcile',async()=>{
    const n=currentNotebook(),local=store.snapshot(n),remote=await api.request('/_assist/notebooks/'+local.id);
    const folder=path.dirname(store.draft(local.id));await fs.mkdir(folder,{recursive:true});
    const base=path.join(folder,local.id+'-'+Date.now()),localUri=vscode.Uri.file(base+'-draft.json'),remoteUri=vscode.Uri.file(base+'-server.json');
    await fs.writeFile(localUri.fsPath,JSON.stringify(local.document,null,2));await fs.writeFile(remoteUri.fsPath,JSON.stringify(remote.document,null,2));
    await vscode.commands.executeCommand('vscode.diff',localUri,remoteUri,'本机草稿 ↔ 服务器 v'+remote.revision);
    const choice=await vscode.window.showInformationMessage('左右两份快照已保存。可复制合并；也可保留草稿快照并载入服务器版本。','载入服务器版本');
    if(choice==='载入服务器版本'){
      await fs.rm(store.draft(local.id),{force:true});store.entries.set(local.id,{row:remote,mtime:Date.now()});
      const data=store.serializer().deserializeNotebook(Buffer.from(JSON.stringify(remote))),edit=new vscode.WorkspaceEdit();
      edit.set(n.uri,[vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0,n.cellCount),data.cells),vscode.NotebookEdit.updateNotebookMetadata(data.metadata)]);await vscode.workspace.applyEdit(edit);await n.save();
    }
  });
  // Save a local recovery copy while editing, independently of explicit Ctrl+S.
  const drafts=new Map(),writing=new Map();
  function draftLater(n){if(n.notebookType!==TYPE||n.uri.authority!==store.authority)return;clearTimeout(drafts.get(n.uri.toString()));drafts.set(n.uri.toString(),setTimeout(()=>{
    if(n.isClosed||!n.isDirty)return;const id=store.id(n.uri);const previous=writing.get(id)||Promise.resolve();
    const next=previous.catch(()=>{}).then(()=>{if(!n.isClosed&&n.isDirty)return store.stash(store.snapshot(n));}).catch(e=>log.appendLine('草稿：'+e.message));writing.set(id,next);
  },500));}
  context.subscriptions.push(vscode.workspace.onDidChangeNotebookDocument(e=>draftLater(e.notebook)),vscode.workspace.onDidChangeTextDocument(e=>{for(const n of vscode.workspace.notebookDocuments)if(n.notebookType===TYPE&&n.getCells().some(c=>c.document===e.document))draftLater(n);}));
  let polling=false;
  const timer=setInterval(()=>void refresh(),30000);
  let pulling=false;
  const syncTimer=setInterval(async()=>{
    const n=vscode.window.activeNotebookEditor?.notebook;if(pulling||n?.notebookType!==TYPE)return;
    pulling=true;try{await executor.pull(n);}catch(e){log.appendLine('同步：'+e.message);}finally{pulling=false;}
  },5000);
  const gradeTimer=setInterval(async()=>{
    if(polling||!watchedGrades.size)return;polling=true;
    try{for(const id of watchedGrades){const row=await api.request('/_assist/notebooks/'+id);if(!row.grades.some(g=>['running','verifying'].includes(g.status))){watchedGrades.delete(id);await updateFeedback(id);await refresh();void vscode.window.showInformationMessage('习题批改已更新。');}}}catch(e){log.appendLine(e.message);}finally{polling=false;}
  },2500);
  context.subscriptions.push(vscode.workspace.onDidCloseNotebookDocument(n=>{if(n.notebookType===TYPE&&n.uri.authority===store.authority)store.entries.delete(store.id(n.uri));}));
  context.subscriptions.push({dispose(){clearInterval(timer);clearInterval(gradeTimer);clearInterval(syncTimer);for(const t of drafts.values())clearTimeout(t);for(const p of feedbackPanels.values())p.dispose();}});
  await refresh();
  // Explicit exports are used by the isolated extension-host integration suite.
  return {api,store,reader,executor,refresh,openNotebook,focusTracker,toolset};
}
module.exports={activate,deactivate:()=>focusTracker?.dispose()};
