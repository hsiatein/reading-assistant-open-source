'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {TYPE, BROWSER, LABELS, uid, validId, cellData, documentFromCells, clone} = require('./model');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

class NotebookStore {
  constructor(api, storage) {
    this.api=api; this.storage=storage; this.entries=new Map(); this.newIds=new WeakMap();
    this.authority=crypto.createHash('sha256').update(api.url).digest('hex').slice(0,16);
    this.changed=new vscode.EventEmitter(); this.onDidChangeFile=this.changed.event;
  }
  uri(id) { if (!validId(id)) throw Error('习题 ID 无效。'); return vscode.Uri.from({scheme:'ba-exercise',authority:this.authority,path:'/'+id+'/习题工作台.baexercise'}); }
  id(uri) {
    const id=uri.path.split('/')[1];
    if (uri.authority!==this.authority || !validId(id) || uri.path!=='/'+id+'/习题工作台.baexercise') throw vscode.FileSystemError.FileNotFound(uri);
    return id;
  }
  watch() { return new vscode.Disposable(()=>{}); }
  stat(uri) { this.id(uri); return {type:vscode.FileType.File,ctime:0,mtime:this.entries.get(this.id(uri))?.mtime || 0,size:0}; }
  readDirectory() { return []; }
  createDirectory() { throw vscode.FileSystemError.NoPermissions(); }
  delete() { throw vscode.FileSystemError.NoPermissions('请在阅读页管理习题。'); }
  rename() { throw vscode.FileSystemError.NoPermissions('习题标题固定。'); }
  draft(id) { return path.join(this.storage, this.authority, id+'.json'); }
  async stash(row) {
    const file=this.draft(row.id); await fs.mkdir(path.dirname(file),{recursive:true});
    const temp=file+'.'+uid()+'.tmp'; await fs.writeFile(temp,JSON.stringify(row)); await fs.rename(temp,file);
  }
  async readFile(uri) {
    const id=this.id(uri);
    if (this.entries.has(id)) return Buffer.from(JSON.stringify(this.entries.get(id).row));
    let draft; try { draft=JSON.parse(await fs.readFile(this.draft(id),'utf8')); } catch {}
    let row,pendingDraft=false;
    try { row=await this.api.request('/_assist/notebooks/'+id); }
    catch (error) { if (!draft) throw error; }
    if (draft && (!row || JSON.stringify(draft.document)!==JSON.stringify(row.document))) {
      row=draft; pendingDraft=true; void vscode.window.showWarningMessage('已恢复本机习题草稿。保存时会检查服务器版本，可使用“对比服务器版本”合并。');
    }
    this.entries.set(id,{row,mtime:Date.now(),pendingDraft});
    return Buffer.from(JSON.stringify(row));
  }
  async writeFile(uri, bytes) {
    const id=this.id(uri), entry=this.entries.get(id), value=JSON.parse(Buffer.from(bytes).toString());
    if (!entry || value.id!==id) throw Error('请重新打开对应习题。');
    const row={...entry.row,document:value.document};
    await this.stash(row);
    const saved=await this.api.request('/_assist/notebooks/'+id,{revision:entry.row.revision,document:row.document});
    entry.row={...row,revision:saved.revision,updated:saved.updated}; entry.mtime=Date.now();entry.pendingDraft=false;
    const draft=JSON.parse(await fs.readFile(this.draft(id),'utf8').catch(()=>'null'));
    if(draft && JSON.stringify(draft.document)===JSON.stringify(row.document))await fs.rm(this.draft(id),{force:true});
    else if(draft && draft.revision===row.revision)await this.stash({...draft,revision:saved.revision});
    this.changed.fire([{type:vscode.FileChangeType.Changed,uri}]);
  }
  cell(cell) {
    let id=cell.metadata?.ba?.id;
    if (!validId(id)) { id=this.newIds.get(cell.document); if (!id) {id=uid();this.newIds.set(cell.document,id);} }
    return {kind:cell.kind,language:cell.document.languageId,value:cell.document.getText(),metadata:{...cell.metadata,ba:{...cell.metadata?.ba,id}}};
  }
  snapshot(notebook) {
    const id=this.id(notebook.uri), entry=this.entries.get(id);
    if (!entry) throw Error('习题尚未载入。');
    const base={...entry.row.document,prompt:notebook.metadata?.ba?.prompt ?? entry.row.document.prompt};
    return {...entry.row,document:documentFromCells(base,notebook.getCells().map(c=>this.cell(c)))};
  }
  serializer() {
    return {
      deserializeNotebook: bytes => {
        const row=JSON.parse(Buffer.from(bytes).toString());
        const cells=row.document.cells.map(c=> {
          const x=cellData(c), data=new vscode.NotebookCellData(x.kind,x.value,x.language);
          data.metadata=x.metadata;
          const run=row.outputs?.[c.id];
          if (run && run.source===c.source) { data.outputs=outputs(run.result); if(run.result?.count) data.executionSummary={executionOrder:run.result.count,success:run.status==='finished'}; }
          return data;
        });
        const data=new vscode.NotebookData(cells);data.metadata={ba:{id:row.id,prompt:row.document.prompt,book:row.book,chapter:row.chapter}};return data;
      },
      serializeNotebook: data => {
        const id=data.metadata?.ba?.id, entry=this.entries.get(id);
        if (!entry) throw Error('请从阅读助手书库打开习题。');
        const live=vscode.workspace.notebookDocuments.find(n=>n.notebookType===TYPE&&n.metadata?.ba?.id===id);
        const cells=data.cells.map((c,i)=>({kind:c.kind,language:c.languageId,value:c.value,metadata:c.metadata?.ba?.id?c.metadata:live?.cellAt(i)?this.cell(live.cellAt(i)).metadata:c.metadata}));
        const document=documentFromCells({...entry.row.document,prompt:data.metadata.ba.prompt},cells);
        return Buffer.from(JSON.stringify({...entry.row,document}));
      }
    };
  }
  async stableIds(notebook) {
    let needed=false; const seen=new Set();
    for (const cell of notebook.getCells()) {
      let id=this.cell(cell).metadata.ba.id;
      if (seen.has(id)) {id=uid(); this.newIds.set(cell.document,id);}
      seen.add(id);
      if(cell.metadata?.ba?.id!==id) needed=true;
    }
    // Notebook edits have their own API and preserve source/outputs/selections.
    if (needed) {
      const edits=[];const used=new Set();
      for (const cell of notebook.getCells()) {
        let id=this.newIds.get(cell.document)||cell.metadata?.ba?.id||uid();
        if(used.has(id)) id=uid();used.add(id);
        if(cell.metadata?.ba?.id!==id) edits.push(vscode.NotebookEdit.updateCellMetadata(cell.index,{...cell.metadata,ba:{...cell.metadata?.ba,id}}));
      }
      const change=new vscode.WorkspaceEdit();change.set(notebook.uri,edits);await vscode.workspace.applyEdit(change);
    }
  }
}
function outputs(result) {
  const list=[];
  for (const output of result?.outputs || []) {
    const items=[];
    if (output.type==='stream') items.push(vscode.NotebookCellOutputItem.text(output.text || '',output.name==='stderr'?'application/vnd.code.notebook.stderr':'application/vnd.code.notebook.stdout'));
    else if (output.type==='error') items.push(vscode.NotebookCellOutputItem.error({name:output.ename || 'ExecutionError',message:output.text || output.evalue || '',stack:Array.isArray(output.traceback)?output.traceback.join('\n'):''}));
    else for(const [mime,value] of Object.entries(output.data || {})) {
      if(['image/png','image/jpeg'].includes(mime)) items.push(new vscode.NotebookCellOutputItem(Buffer.from(value,'base64'),mime));
      else if(['text/plain','text/html','image/svg+xml','application/json'].includes(mime)) items.push(vscode.NotebookCellOutputItem.text(typeof value==='string'?value:JSON.stringify(value,null,2),mime));
    }
    if(items.length) list.push(new vscode.NotebookCellOutput(items));
  }
  if(!list.length && result?.detail) list.push(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(result.detail)]));
  return list;
}

class Executor {
  constructor(store, reader, refresh, log) {
    this.store=store;this.api=store.api;this.reader=reader;this.refresh=refresh;this.log=log;this.busy=new Set();
    this.controller=vscode.notebooks.createNotebookController('book-assistant-runtime',TYPE,'阅读助手 · 浏览器 / 本机');
    this.controller.supportedLanguages=['python','julia','rust','wolfram','javascript','typescript','c','cpp','verilog','modelica','plaintext','typst','json'];
    this.controller.supportsExecutionOrder=true;
    this.controller.description='使用已有运行服务与浏览器内核';
    this.controller.executeHandler=(cells,notebook)=>this.run(cells,notebook).catch(e=>vscode.window.showErrorMessage(e.message));
  }
  async save(notebook) {
    await this.store.stableIds(notebook);
    if(notebook.isDirty && !await notebook.save()) throw Error('请先处理保存提示，再运行或批改。');
    const entry=this.store.entries.get(this.store.id(notebook.uri));
    if(entry.pendingDraft)await this.store.writeFile(notebook.uri,Buffer.from(JSON.stringify(this.store.snapshot(notebook))));
    return entry.row;
  }
  async pull(notebook) {
    const id=this.store.id(notebook.uri),entry=this.store.entries.get(id),version=notebook.version;
    if(!entry||notebook.isDirty||this.busy.has(id)||entry.pendingDraft)return;
    const row=await this.api.request('/_assist/notebooks/'+id);
    if(notebook.isClosed||notebook.isDirty||notebook.version!==version||this.busy.has(id)||row.revision===entry.row.revision)return;
    const data=this.store.serializer().deserializeNotebook(Buffer.from(JSON.stringify(row)));
    const edit=new vscode.WorkspaceEdit();edit.set(notebook.uri,[vscode.NotebookEdit.replaceCells(new vscode.NotebookRange(0,notebook.cellCount),data.cells),vscode.NotebookEdit.updateNotebookMetadata(data.metadata)]);
    if(await vscode.workspace.applyEdit(edit)){
      entry.row=row;entry.mtime=Date.now();await notebook.save();
    }
  }
  async run(cells, notebook) {
    if(!vscode.workspace.isTrusted) {await vscode.workspace.requestWorkspaceTrust(); if(!vscode.workspace.isTrusted) return;}
    const id=this.store.id(notebook.uri);if(this.busy.has(id)) throw Error('本工作台正在运行，请等待或点击停止。');
    this.busy.add(id);
    const executions=[]; let cancelled=false;
    const stop=()=>{cancelled=true;void this.api.request('/_assist/notebooks/'+id+'/stop',{}).catch(()=>{});this.reader.stop(id);};
    try {
      const row=await this.save(notebook);
      for (const cell of cells) {const execution=this.controller.createNotebookCellExecution(cell);executions.push({cell,execution});execution.token.onCancellationRequested(stop);}
      for (const {cell,execution} of executions) {
        if(cancelled){execution.end(undefined);continue;}
        execution.start(Date.now());
        try {
          const saved=row.document.cells.find(c=>c.id===cell.metadata.ba.id);
          if(!saved) throw Error('单元格已更新，请再次运行。');
          let result;
          if(saved.kind==='typst') {
            const rendered=await this.api.request('/_assist/notebooks/typst',{text:saved.source},{timeout:120000});
            const images=await Promise.all(rendered.pages.map(p=>this.api.request(p,undefined,{bytes:true})));
            await execution.replaceOutput(images.map(buffer=>new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(buffer,'image/svg+xml')])));
            execution.end(true,Date.now());continue;
          }
          if(saved.kind==='jsxgraph'||saved.language==='circuitjs') {await this.reader.open('/b/'+encodeURIComponent(row.book)+'/'+row.chapter+'#exercise-'+id);throw Error('数学画板与电路交互已在阅读页打开。');}
          if(!saved.source.trim()) {await execution.clearOutput();execution.end(true,Date.now());continue;}
          if(BROWSER.has(saved.language)) {
            const caps=await this.api.request('/_assist/code/capabilities');
            if(caps.languages[saved.language]?.ready!==true) throw Error(caps.languages[saved.language]?.detail || '运行资源准备中。');
            result=await this.reader.execute(id,saved);
            if(cancelled) result={...result,status:'interrupted'};
            const payload={status:result.status,outputs:result.outputs || [],detail:result.detail || '',count:Math.max(1,result.count||1),generation:result.generation};
            await this.api.request('/_assist/notebooks/'+id+'/browser-runs',{id:uid(),revision:row.revision,cell:saved.id,result:payload});
          } else {
            const start=await this.api.request('/_assist/notebooks/'+id+'/run',{revision:row.revision,mode:'cell',cell:saved.id});
            const until=Date.now()+360000; let done=false;
            while(Date.now()<until) {
              if(cancelled) {await this.api.request('/_assist/notebooks/'+id+'/stop',{}); break;}
              const state=await this.api.request('/_assist/notebooks/'+id);
              if(state.batch?.id!==start.id) throw Error('运行队列已切换，请在阅读页检查运行记录。');
              const run=state.outputs[saved.id];
              if(run && run.source===saved.source) {result=run.result;await execution.replaceOutput(outputs(result));if(result.count)execution.executionOrder=result.count;}
              if(!['queued','running'].includes(state.batch.status)) {done=true;result ||= {status:state.batch.status,detail:state.batch.detail};break;}
              await wait(450);
            }
            if(!done && !cancelled) {stop();throw Error('等待运行结果超时，已发出停止请求。');}
          }
          if(result?.count)execution.executionOrder=result.count;
          await execution.replaceOutput(outputs(result));
          execution.end(!cancelled&&result?.status==='finished',Date.now());
          if(cancelled || result?.status!=='finished') cancelled=true;
        } catch(error) {
          await execution.replaceOutput([new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.error(error)])]);
          execution.end(false,Date.now());cancelled=true;this.log.appendLine(error.stack||error.message);
        }
      }
    } finally {this.busy.delete(id);void this.refresh();}
  }
  dispose(){this.controller.dispose();}
}
module.exports={NotebookStore,Executor,outputs};
