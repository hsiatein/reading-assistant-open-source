'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {endpoint} = require('./model');

// A loopback streaming proxy keeps existing same-origin APIs, SSE, assets and
// workers together. Only HTML is buffered to add the small host focus bridge.
async function startProxy(base, root, {standalone=false}={}) {
  const upstream = new URL(endpoint(base));
  const channel = crypto.randomBytes(24).toString('hex');
  const bridge = fs.readFileSync(path.join(root, 'media/bridge.js'));
  const capabilities = fs.readFileSync(path.join(root, 'media/capabilities.js'));
  const typstPaste = fs.readFileSync(path.join(root, 'media/typst-paste.js'));
  const server = http.createServer((req, res) => {
    const port = server.address().port;
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host)) { res.writeHead(403); res.end(); return; }
    if (!req.url.startsWith('/') || req.url.startsWith('//')) { res.writeHead(400); res.end(); return; }
    if(req.url==='/__ba_runtime') {
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
      res.end('<!doctype html><html><head><script src="/__ba_host/bridge.js" data-channel="'+channel+'"></script></head><body style="font:16px system-ui;padding:24px;background:#f4f3ef;color:#203536"><h2>阅读助手 · 浏览器内核</h2><p>此标签页为原生习题运行 Python、JavaScript 等浏览器语言。保持标签页打开可保留变量；关闭后再次运行会建立新内核。</p><script src="/__ba_host/capabilities.js"></script></body></html>');return;
    }
    if (req.url.startsWith('/__ba_host/')) {
      const asset = req.url === '/__ba_host/bridge.js' ? bridge : req.url === '/__ba_host/capabilities.js' ? capabilities : req.url === '/__ba_host/typst-paste.js' ? typstPaste : null;
      res.writeHead(asset ? 200 : 404, {'Content-Type':'text/javascript', 'Cache-Control':'no-store'}); res.end(asset || ''); return;
    }
    // Limit browser-origin mutations to this reader. The backend keeps its own guard.
    if (!['GET','HEAD'].includes(req.method) && req.headers.origin && !['http://127.0.0.1:' + port, 'http://localhost:' + port].includes(req.headers.origin)) { res.writeHead(403); res.end(); return; }
    const headers = {...req.headers, host:upstream.host, 'accept-encoding':'identity'};
    if(headers.origin)headers.origin=upstream.origin;
    for (const key of ['connection','proxy-connection','cookie','authorization']) delete headers[key];
    const remote = (upstream.protocol === 'https:' ? https : http).request({protocol:upstream.protocol, hostname:upstream.hostname, port:upstream.port || undefined, path:upstream.pathname.replace(/\/$/, '') + req.url, method:req.method, headers}, response => {
      const h = {...response.headers};
      for (const key of ['connection','transfer-encoding','set-cookie','x-frame-options']) delete h[key];
      if (h.location?.startsWith(endpoint(base) + '/')) h.location = h.location.slice(endpoint(base).length);
      if (String(h['content-type']).includes('text/html') && !h['content-encoding'] && !req.url.includes('/visual')) {
        // Preserve sandbox CSP for rendered user content. Only full reader pages
        // with a head receive the bridge; frame-ancestors is scoped to our parent.
        const chunks = []; let size=0;
        response.on('data', chunk => { size+=chunk.length; if (size > 32 * 1024 * 1024) { response.destroy(); res.destroy(); } else chunks.push(chunk); });
        response.on('end', () => {
          let html = Buffer.concat(chunks).toString('utf8');
          const reader = !standalone && !req.url.startsWith('/_assist/');
          if (reader) {
            html=html.replace(/<head(?:\s[^>]*)?>/i, match => match + '<script src="/__ba_host/bridge.js" data-channel="' + channel + '"></script>');
            delete h['content-security-policy'];
          }
          delete h['content-length']; delete h.etag;
          h['cache-control']='no-store'; res.writeHead(response.statusCode, h); res.end(html);
        });
        response.on('error', () => res.destroy());
      } else { res.writeHead(response.statusCode, h); response.pipe(res); }
    });
    remote.on('error', () => { if (!res.headersSent) res.writeHead(502, {'Content-Type':'text/plain; charset=utf-8'}); res.end('阅读助手连接失败，请检查服务器设置与网络。'); });
    req.on('aborted', () => remote.destroy());
    res.on('close', () => remote.destroy());
    req.pipe(remote);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {port:server.address().port, channel, dispose:() => { server.closeAllConnections(); server.close(); }};
}
function webviewHtml(proxy, pathName = '/') {
  if (!pathName.startsWith('/') || pathName.startsWith('//')) throw Error('阅读路径无效。');
  const origin = 'http://127.0.0.1:' + proxy.port;
  const nonce = crypto.randomBytes(16).toString('hex');
  const safeJson = data => JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';"><style nonce="${nonce}">html,body,iframe{margin:0;width:100%;height:100%;border:0;overflow:hidden}body{background:#f4f3ef}</style></head><body><iframe id="reader" title="阅读助手" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads" allow="autoplay; clipboard-read; clipboard-write"></iframe><script nonce="${nonce}">
  const vscode=acquireVsCodeApi(), frame=document.getElementById('reader'), origin=${safeJson(origin)},channel=${safeJson(proxy.channel)};
  let active=false;
  function focus(hello=false){frame.contentWindow.postMessage({channel,type:'focus',active:active&&document.hasFocus()&&!document.hidden,hello},origin);}
  addEventListener('message',e=>{
    if(e.source===frame.contentWindow&&e.origin===origin&&e.data?.channel===channel){vscode.postMessage(e.data);return;}
    if(e.data?.host!==true||e.data.channel!==channel)return;
    if(e.data.type==='focus'){active=e.data.active;focus();}
    if(e.data.type==='operation')frame.contentWindow.postMessage({...e.data,channel},origin);
  });
  frame.onload=()=>focus(true);frame.src=origin+${safeJson(pathName)};
  addEventListener('focus',()=>focus());addEventListener('blur',()=>focus());document.addEventListener('visibilitychange',()=>focus());setInterval(()=>focus(),1000);
  vscode.postMessage({type:'ready'});
  </script></body></html>`;
}
module.exports = {startProxy, webviewHtml};
