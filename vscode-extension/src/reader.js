'use strict';
const vscode=require('vscode');
const {uid,validId}=require('./model');
const {webviewHtml}=require('./proxy');
class Reader {
  constructor(proxy,onPage,onNotebook,log) {
    this.proxy=proxy;this.onPage=onPage;this.onNotebook=onNotebook;this.log=log;this.panels=new Map();this.pending=new Map();this.current=null;
    this.focusListener=vscode.window.onDidChangeWindowState(()=>this.focus());
  }
  focus() {for(const item of this.panels.values()) void item.panel.webview.postMessage({channel:this.proxy.channel,host:true,type:'focus',active:item.panel.active&&item.panel.visible&&vscode.window.state.focused});}
  async open(path='/',key='reader',preserveFocus=false) {
    let item=this.panels.get(key);
    if(!item) {
      const panel=vscode.window.createWebviewPanel('bookAssistant.reader',key==='runtime'?'浏览器内核':'阅读助手',{viewColumn:vscode.ViewColumn.One,preserveFocus},{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[],portMapping:[{webviewPort:this.proxy.port,extensionHostPort:this.proxy.port}]});
      item={panel,path,ready:false};this.panels.set(key,item);
      panel.onDidChangeViewState(()=>this.focus());
      panel.onDidDispose(()=>{this.panels.delete(key);this.rejectPending(key,'阅读标签页已关闭，浏览器运行已结束。');this.focus();});
      panel.webview.onDidReceiveMessage(message=>{
        if(message?.type==='ready') {this.focus();return;}
        if(message?.channel!==this.proxy.channel) return;
        if(message.type==='page') {
          item.ready=true;item.path=message.path;
          if(key==='reader') {this.current=message;this.onPage(message);panel.title=String(message.title||'阅读助手').slice(0,60);}
          this.focus();return;
        }
        if(message.type==='leaving') {item.ready=false;this.rejectPending(key,'页面正在切换，请在新页面就绪后继续。');return;}
        if(message.type==='openNotebook'&&validId(message.id)) void this.onNotebook(message.id);
        if(message.type==='insertFormula'&&key==='reader')void this.onInsertFormula?.();
        if(message.type==='result') {
          const p=this.pending.get(message.request);if(!p||p.key!==key)return;
          this.pending.delete(message.request);clearTimeout(p.timer);message.error?p.reject(Error(message.error)):p.resolve(message.value);
        }
        if(message.type==='external') {
          try{const url=vscode.Uri.parse(message.url);if(['http','https'].includes(url.scheme))void vscode.env.openExternal(url);}catch{}
        }
        if(message.type==='runtimeProgress')this.log.appendLine(String(message.text));
      });
      panel.webview.html=webviewHtml(this.proxy,path);
    } else {
      item.panel.reveal(key==='runtime'?undefined:vscode.ViewColumn.One,preserveFocus);
      if(path!==item.path) {this.rejectPending(key,'阅读页已切换。');item.ready=false;item.path=path;item.panel.webview.html=webviewHtml(this.proxy,path);}
    }
    this.focus();return item;
  }
  rejectPending(key,message) {for(const [id,p]of this.pending)if(p.key===key){clearTimeout(p.timer);this.pending.delete(id);p.reject(Error(message));}}
  async operation(key,data,timeout=180000) {
    const item=this.panels.get(key);if(!item)throw Error('请先打开书页。');
    const until=Date.now()+20000;while(!item.ready&&Date.now()<until&&this.panels.has(key))await new Promise(r=>setTimeout(r,100));
    if(!item.ready)throw Error('阅读页正在连接，请检查服务器设置。');
    const request=uid();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(request);reject(Error('浏览器操作等待超时。'));},timeout);
      this.pending.set(request,{key,resolve,reject,timer});
      void item.panel.webview.postMessage({channel:this.proxy.channel,host:true,type:'operation',request,...data}).then(sent=>{if(!sent){clearTimeout(timer);this.pending.delete(request);reject(Error('阅读页已关闭。'));}});
    });
  }
  async execute(notebook,cell) {await this.open('/__ba_runtime','runtime',true);return this.operation('runtime',{op:'execute',notebook,cell},240000);}
  stop(notebook) {if(this.panels.has('runtime'))void this.operation('runtime',{op:'stop',notebook},5000).catch(()=>{});}
  dispose() {this.focusListener.dispose();for(const p of this.panels.values())p.panel.dispose();}
}
module.exports={Reader};
