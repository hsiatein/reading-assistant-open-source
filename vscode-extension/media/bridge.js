/* Runs inside the proxied reader, with a deliberately narrow parent bridge. */
(() => {
  'use strict';
  const channel = document.currentScript.dataset.channel;
  let parentOrigin = '', active = false, heartbeat = 0;
  const kernels = new Map();
  const send = data => { if (parentOrigin) parent.postMessage({channel, ...data}, parentOrigin); };
  const host = window.BookAssistantHost = {
    managesFocusTime: true,
    get active() { return active && Date.now() - heartbeat < 4500; },
    openNotebook(id) { if (/^[a-f0-9]{32}$/.test(id)) send({type:'openNotebook', id}); }
  };
  const info = () => {
    let context = null;
    try { context = JSON.parse(document.getElementById('book-assistant-context')?.textContent || 'null'); } catch {}
    return {path:location.pathname + location.search + location.hash, title:document.title, context};
  };
  async function operation(message) {
    if(message.op==='context')return info();
    if(message.op==='exercise'){
      if(!/^[a-f0-9]{32}$/.test(message.id))throw Error('习题编号无效。');
      const end=Date.now()+15000;let node;
      while(!(node=document.getElementById('exercise-'+message.id))&&Date.now()<end)await new Promise(r=>setTimeout(r,100));
      if(!node)throw Error('本页习题尚未载入，请稍后重试。');
      const heading=node.querySelector('.ba-nb-heading');if(heading?.getAttribute('aria-expanded')==='false')heading.click();
      node.scrollIntoView({block:'start'});return {opened:message.id};
    }
    if (message.op === 'feature') {
      if (!['ai','read','lecture','python','hardware','ocr','comments','history'].includes(message.feature)) throw Error('功能名称无效。');
      if (!document.getElementById('ba-panel')) throw Error('请先打开正文章节。');
      if(message.feature==='read')window.BookAssistantSpeech?.useBook();
      document.dispatchEvent(new CustomEvent('book-assistant:open',{detail:{feature:message.feature}}));
      return {opened:message.feature};
    }
    if (message.op === 'prepareAI') {
      if(!window.BookAssistantAI?.prepare)throw Error('请更新阅读助手后端以接收编辑器选区。');
      return window.BookAssistantAI.prepare({text:message.text,question:message.question});
    }
    if (message.op === 'readText') {
      if(!window.BookAssistantSpeech?.readText)throw Error('请更新阅读助手后端以朗读编辑器选区。');
      return window.BookAssistantSpeech.readText(message.text);
    }
    if (message.op === 'stopSpeech') {window.BookAssistantSpeech?.stop();window.BookVoiceChat?.stop();return {stopped:true};}
    if (message.op === 'compose') {
      if(!window.BookAssistantDiscussions?.compose)throw Error('请更新阅读助手后端以接收讨论草稿。');
      return window.BookAssistantDiscussions.compose({text:message.text,kind:message.kind});
    }
    if (message.op === 'prepareCode') {
      if(!window.BookAssistantCode?.prepare)throw Error('请更新阅读助手后端以接收代码。');
      return window.BookAssistantCode.prepare({code:message.code,language:message.language});
    }
    if (message.op === 'ocrImage') {
      if(!window.BookAssistantFormulaOCR?.importImage)throw Error('请更新阅读助手后端以导入图片。');
      await window.BookAssistantFormulaOCR.importImage(message.image);return {imported:true};
    }
    if (message.op === 'formula') {
      if(!window.BookAssistantFormulaOCR?.values)throw Error('请更新阅读助手后端以获取公式结果。');
      return window.BookAssistantFormulaOCR.values();
    }
    if (message.op === 'convertTypst') {
      if(typeof message.text!=='string'||message.text.length>24000||typeof message.doc!=='string'||message.doc.length>60000||!Number.isInteger(message.from)||!Number.isInteger(message.to)||message.from<0||message.to<message.from||message.to>message.doc.length)throw Error('公式转换参数无效。');
      if(!window.BookTypstPaste)await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src='/__ba_host/typst-paste.js';s.onload=resolve;s.onerror=()=>reject(Error('公式转换组件加载失败。'));document.head.append(s);});
      return {text:await window.BookTypstPaste.transform(message.text,{doc:message.doc,from:message.from,to:message.to,signal:new AbortController().signal})};
    }
    if (message.op === 'anchor') {
      const {context} = info();
      if (!context || !window.BookAssistantAnchors) throw Error('请先打开正文章节。');
      const selection = getSelection()?.toString().slice(0, 30000) || '';
      const rect = document.querySelector('main').getBoundingClientRect();
      return {context, prompt:selection || '正上方该题', anchor:window.BookAssistantAnchors.pick(Math.max(10, rect.left + Math.min(rect.width / 2, 250)), Math.min(innerHeight - 30, Math.max(80, rect.top + 120)))};
    }
    if (message.op === 'stop') { for (const [key, kernel] of kernels) if (key.startsWith(message.notebook + ':')) kernel.stop(); return {}; }
    if (message.op === 'execute') {
      const {cell, notebook} = message;
      if (!/^[a-f0-9]{32}$/.test(notebook) || !['pyodide','javascript','typescript','c','cpp','rustwasm'].includes(cell?.language)) throw Error('浏览器运行参数无效。');
      if (!window.BookCodeCapabilities) {
        await new Promise((resolve, reject) => { const s = document.createElement('script'); s.src = '/__ba_host/capabilities.js'; s.onload=resolve; s.onerror=reject; document.head.append(s); });
      }
      const key = notebook + ':' + cell.language;
      if (!kernels.has(key)) {
        const engine = await window.BookCodeCapabilities.engine(cell.language);
        kernels.set(key, engine.create({onProgress:text => send({type:'runtimeProgress', text:String(text).slice(0, 300)})}));
      }
      return await kernels.get(key).run(cell.source, {cellId:cell.id, stdin:cell.stdin || ''});
    }
    throw Error('未知阅读操作。');
  }
  addEventListener('message', event => {
    const m = event.data;
    if (event.source !== parent || m?.channel !== channel) return;
    if (parentOrigin && event.origin !== parentOrigin) return;
    parentOrigin = event.origin;
    if (m.type === 'focus') {
      const changed = active !== !!m.active;
      active = !!m.active; heartbeat = Date.now();
      if (changed) dispatchEvent(new Event('book-assistant-host-focus'));
      if (m.hello) send({type:'page', ...info()});
    }
    if (m.type === 'operation') operation(m).then(value => send({type:'result', request:m.request, value}), e => send({type:'result', request:m.request, error:String(e.message || e)}));
  });
  document.addEventListener('DOMContentLoaded', () => {
    send({type:'page', ...info()});
    const ocr=document.getElementById('ba-feature-ocr');
    if(ocr){const insert=document.createElement('button');insert.type='button';insert.textContent='插入编辑器…';insert.className='ba-secondary';insert.onclick=()=>send({type:'insertFormula'});ocr.prepend(insert);}
    // Route new-window links through the same reader; external links are delegated.
    document.addEventListener('click', e => {
      const a = e.target.closest?.('a[href]'); if (!a || e.defaultPrevented) return;
      const url = new URL(a.href, location.href);
      if (!['http:', 'https:'].includes(url.protocol)) { e.preventDefault(); return; }
      if (url.origin !== location.origin) { e.preventDefault(); send({type:'external', url:url.href}); }
      else if (a.target === '_blank') { e.preventDefault(); location.href = url.href; }
    });
  });
  addEventListener('hashchange', () => send({type:'page', ...info()}));
  addEventListener('pagehide', () => { active=false; for (const k of kernels.values()) k.stop(); send({type:'leaving'}); });
})();
