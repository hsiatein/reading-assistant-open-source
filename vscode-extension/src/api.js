'use strict';
const {endpoint} = require('./model');
class Api {
  constructor(url) { this.url = endpoint(url); }
  async request(path, body, options = {}) {
    if (!path.startsWith('/') || path.startsWith('//')) throw Error('接口路径格式无效。');
    const timeout=AbortSignal.timeout(options.timeout || 30000);
    const response = await fetch(this.url + path, {method: body === undefined ? 'GET' : 'POST', headers:body === undefined ? {} : {'Content-Type':'application/json','X-Book-Assistant':'1'}, body:body === undefined ? undefined : JSON.stringify(body), signal:options.signal ? AbortSignal.any([options.signal,timeout]) : timeout, redirect:'error'});
    if (options.bytes && response.ok) return Buffer.from(await response.arrayBuffer());
    const data = await response.json().catch(() => ({detail:'服务返回格式异常（HTTP ' + response.status + '）'}));
    if (!response.ok) { const e = Error(typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)); e.status = response.status; throw e; }
    return data;
  }
}
module.exports = {Api};
