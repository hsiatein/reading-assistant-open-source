'use strict';
const vscode=require('vscode');
const path=require('node:path');
const {startProxy}=require('./proxy');

const TOOLS=[
  ['openAI','AI 讲解','sparkle','选区提问、图片、上下文工具'],
  ['openRead','朗读','unmute','句级缓存、预取、暂停与继续'],
  ['openLecture','AI 讲课','mortar-board','讲稿、历史与配音'],
  ['openCodeLab','代码实验室','code','运行、断点、单步与变量'],
  ['openHardware','硬件实验室','circuit-board','电路、Verilog、Renode、Modelica'],
  ['openOCR','公式 OCR','symbol-operator','截图、LaTeX 与 Typst'],
  ['ocrFile','识别公式图片文件','file-media','选择图片并送入 OCR'],
  ['insertFormula','插入公式结果','insert','回填上次选中的编辑位置'],
  ['ocrText','普通 OCR','whole-word','文字识别或坐标结果'],
  ['convertTypst','LaTeX → Typst','symbol-text','转换选区或粘贴板公式'],
  ['openDiscussions','讨论板','comment-discussion','纸条、AI、图片、视频与交互作品'],
  ['createDiscussion','新建讨论纸条','comment','插入当前阅读位置，默认 Typst'],
  ['createGraph','新建数学画板','graph','JSXGraph 交互数学'],
  ['voiceChat','语音唤醒','mic','本机浏览器麦克风入口'],
  ['openHistory','阅读历史','history','继续上次位置'],
  ['openSettings','助手设置','settings-gear','供应商、配音、陪读、备份与外观']
];
const FEATURES={openAI:'ai',openRead:'read',openLecture:'lecture',openCodeLab:'python',openHardware:'hardware',openOCR:'ocr',openDiscussions:'comments'};

// Keep the exact document version and selection so asynchronous OCR/conversion
// can never overwrite edits made while the user waits for a service.
function capture(editor){
  if(!editor||editor.document.isClosed)return null;
  const document=editor.document,range=editor.selection;
  return {document,version:document.version,range,language:document.languageId,text:document.getText(range)};
}
function imageData(bytes,name){
  if(bytes.length>8*1024*1024)throw Error('图片请控制在 8 MB 内。');
  const b=Buffer.from(bytes);let mime='';
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mime='png';
  else if(b[0]===255&&b[1]===216&&b[2]===255)mime='jpeg';
  else if(b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP')mime='webp';
  if(!mime)throw Error(path.basename(name)+'：请选择 PNG、JPEG 或 WebP 图片。');
  return 'data:image/'+mime+';base64,'+b.toString('base64');
}
async function insert(snapshot,text,language='plaintext'){
  if(typeof text!=='string'||!text.trim())throw Error('请先完成识别或转换。');
  if(snapshot&&!snapshot.document.isClosed&&snapshot.document.version===snapshot.version){
    // The synchronous edit builder runs against the captured, validated version.
    const editor=await vscode.window.showTextDocument(snapshot.document,{preserveFocus:false});
    if(snapshot.document.version===snapshot.version){
      const applied=await editor.edit(edit=>edit.replace(snapshot.range,text),{undoStopBefore:true,undoStopAfter:true});
      if(applied)return {inserted:true};
    }
  }
  const doc=await vscode.workspace.openTextDocument({content:text,language});await vscode.window.showTextDocument(doc);
  if(snapshot)void vscode.window.showInformationMessage('原文已有更新，结果已保留在新的编辑页。');
  return {inserted:false};
}

function installTools({context,api,reader,register,report,treeItem,command,Tree,getBooks}){
  let lastEditor=vscode.window.activeTextEditor,ocrTarget=null,voiceProxy=null;
  context.subscriptions.push({dispose(){voiceProxy?.dispose();}});
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(editor=>{if(editor)lastEditor=editor;}));
  const snapshot=()=>capture(vscode.window.activeTextEditor||lastEditor);
  async function ensureReader(){
    const existing=reader.panels.get('reader');
    if(existing){
      const info=await reader.operation('reader',{op:'context'},25000);
      if(info.context?.book){await reader.open(existing.path);return true;}
    }
    let books=getBooks();if(!books.length)books=(await api.request('/_assist/client/catalog')).books;
    const selected=await vscode.window.showQuickPick(books.map(book=>({label:book.title,description:book.position?.title||'',book})),{title:'选择本次辅助学习使用的书籍'});
    if(!selected)return false;await reader.open(selected.book.url);
    // The operation handshake also waits for the full page to be ready.
    return true;
  }
  async function operation(data,timeout=30000){if(await ensureReader()===false)return;return reader.operation('reader',data,timeout);}
  async function requireSelection(){const target=snapshot();if(!target?.text.trim())throw Error('请先在编辑器或习题单元格中选择文字。');if(target.text.length>20000)throw Error('选区请控制在 20,000 字符内。');return target;}
  const toolbox=new Tree(()=>TOOLS.map(([name,label,icon,detail])=>{const node=treeItem(label,'',command(name));node.iconPath=new vscode.ThemeIcon(icon);node.tooltip=detail;return node;}));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('bookAssistant.tools',toolbox),toolbox.changed);
  let history=[];
  const historyTree=new Tree(()=>history.map(row=>{
    const node=treeItem(row.book_title||row.book,row.percent==null?'章节 '+Math.round(row.page_fraction*100)+'%':row.percent+'%',command('openBook',row));
    node.tooltip=(row.title||row.chapter)+'\n'+new Date(row.updated_at*1000).toLocaleString();node.iconPath=new vscode.ThemeIcon('history');return node;
  }));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('bookAssistant.history',historyTree),historyTree.changed);
  async function refreshHistory(){history=await api.request('/_assist/reading/history');historyTree.refresh();return history;}
  for(const [name,feature]of Object.entries(FEATURES))register(name,()=>{if(feature==='ocr')ocrTarget=snapshot();return operation({op:'feature',feature});});
  register('openSettings',()=>reader.open('/settings','settings'));
  register('openHistory',async()=>{
    const rows=await refreshHistory();
    if(!rows.length){void vscode.window.showInformationMessage('阅读书页后，这里会显示继续阅读的位置。');return;}
    const chosen=await vscode.window.showQuickPick(rows.map(row=>({label:row.book_title||row.book,description:row.percent==null?'':row.percent+'%',detail:row.title||row.chapter,row})),{title:'阅读历史 · 继续阅读'});
    if(chosen)await reader.open(chosen.row.url);
  });
  register('explainSelection',async()=>{
    const target=await requireSelection();
    const label=path.basename(target.document.uri.path);
    return operation({op:'prepareAI',text:target.text,question:'请结合当前章节解释这段内容（编辑器：'+label+'，语言：'+target.language+'）。'});
  });
  register('readSelection',async()=>{const target=await requireSelection();return operation({op:'readText',text:target.text});});
  register('stopSpeech',()=>reader.panels.has('reader')?reader.operation('reader',{op:'stopSpeech'},5000):undefined);
  register('createDiscussion',()=>operation({op:'compose',text:'',kind:'typst'}));
  register('createGraph',()=>operation({op:'compose',text:'',kind:'jsxgraph'}));
  register('discussSelection',async()=>{
    const target=await requireSelection();
    // Preserve source literally, including backticks, inside a safe fence.
    const count=Math.max(3,...(target.text.match(/`+/g)||[]).map(s=>s.length+1)),fence='`'.repeat(count);
    const text=target.language==='typst'||target.language==='markdown'?target.text:fence+target.language+'\n'+target.text+'\n'+fence;
    return operation({op:'compose',text,kind:target.language==='typst'?'typst':'markdown'});
  });
  register('sendCode',async()=>{
    const target=await requireSelection();const runtime={python:'pyodide',rust:'rust',julia:'julia',wolfram:'wolfram',javascript:'javascript',typescript:'typescript',c:'c',cpp:'cpp'}[target.language];
    if(!runtime)throw Error('请在 Python、Julia、Rust、Wolfram、JS、TS 或 C/C++ 编辑器中选择代码。');
    return operation({op:'prepareCode',code:target.text,language:runtime});
  });
  async function fileImage(uri){
    if(!uri?.scheme){const selected=await vscode.window.showOpenDialog({canSelectMany:false,filters:{'图片':['png','jpg','jpeg','webp']},title:'选择待识别图片'});uri=selected?.[0];}
    if(!uri)return;const stat=await vscode.workspace.fs.stat(uri);if(stat.size>8*1024*1024)throw Error('图片请控制在 8 MB 内。');
    return imageData(await vscode.workspace.fs.readFile(uri),uri.path);
  }
  register('ocrFile',async uri=>{ocrTarget=snapshot();const image=await fileImage(uri);if(image)return operation({op:'ocrImage',image},180000);});
  async function insertFormula(format){
    const value=await reader.operation('reader',{op:'formula'},15000);
    if(value.busy)throw Error('公式正在识别或转换，请稍后插入。');
    if(value.error)throw Error(value.error+' 请在 OCR 面板核对结果。');
    if(!format){const first=ocrTarget?.language==='typst'?'typst':'latex';const picked=await vscode.window.showQuickPick([first,first==='typst'?'latex':'typst'].map(id=>({id,label:id==='typst'?'Typst':'LaTeX',detail:String(value[id]||'').slice(0,160)})),{title:'选择要插入的公式格式'});format=picked?.id;}
    if(!['latex','typst'].includes(format))return;
    const result=await insert(ocrTarget,value[format],format);ocrTarget=null;return result;
  }
  register('insertFormula',()=>insertFormula());
  reader.onInsertFormula=()=>insertFormula().catch(report);
  register('ocrText',async uri=>{
    const image=await fileImage(uri);if(!image)return;
    const mode=await vscode.window.showQuickPick([{label:'提取文字',route:'/_assist/ocr/recognize',coordinates:false},{label:'文字与坐标（JSON）',route:'/_assist/ocr/spotting',coordinates:true}],{title:'普通 OCR'});if(!mode)return;
    return vscode.window.withProgress({location:vscode.ProgressLocation.Notification,title:'正在识别图片',cancellable:true},async(_,token)=>{
      const controller=new AbortController(),sub=token.onCancellationRequested(()=>controller.abort());
      try{const data=await api.request(mode.route,{image},{timeout:180000,signal:controller.signal});const text=mode.coordinates?JSON.stringify(data,null,2):String(data.text??data.result??'');
        if(!text.trim())throw Error('本次返回的文字为空，请检查图片或选择坐标模式。');
        await insert(null,text,mode.coordinates?'json':'plaintext');
      }finally{sub.dispose();}
    });
  });
  register('convertTypst',async()=>{
    const target=snapshot();if(!target)throw Error('请先打开目标编辑器。');
    const text=target.text||await vscode.env.clipboard.readText();if(!text.trim())return;
    await reader.open('/__ba_runtime','runtime',true);
    const doc=target.document.getText(),result=await reader.operation('runtime',{op:'convertTypst',text,doc:target.language==='typst'?doc:'',from:target.language==='typst'?target.document.offsetAt(target.range.start):0,to:target.language==='typst'?target.document.offsetAt(target.range.end):0},15000);
    if(result.text==null){void vscode.window.showInformationMessage('选区保留原文；转换器适用于 LaTeX 公式。');return;}
    return insert(target,result.text,'typst');
  });
  register('voiceChat',async()=>{
    if(await ensureReader()===false)return;
    const page=reader.panels.get('reader');
    // OS browser grants microphone permission directly to the secure localhost
    // origin. The extension's loopback proxy forwards the same NAS/ASR APIs.
    if(!voiceProxy)voiceProxy=await startProxy(api.url,context.extensionPath,{standalone:true});
    const url=new URL(page.path,'http://127.0.0.1:'+voiceProxy.port);url.hash='ba-voice';
    await vscode.env.openExternal(vscode.Uri.parse(url.href));
  });
  const timer=setInterval(()=>void refreshHistory().catch(e=>reader.log.appendLine('阅读历史：'+e.message)),30000);
  context.subscriptions.push({dispose(){clearInterval(timer);}});
  void refreshHistory().catch(e=>reader.log.appendLine('阅读历史：'+e.message));
  return {ensureReader,operation,refreshHistory,insertFormula,capture:snapshot};
}
module.exports={installTools,TOOLS,capture,imageData,insert};
