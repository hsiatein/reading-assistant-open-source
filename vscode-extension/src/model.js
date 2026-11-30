'use strict';
const crypto = require('node:crypto');
const TYPE = 'book-assistant-exercise';
const BROWSER = new Set(['pyodide', 'javascript', 'typescript', 'c', 'cpp', 'rustwasm']);
const LABELS = {pyodide:'Python · 浏览器', python:'Python · 本机', julia:'Julia · 本机', rust:'Rust · 本机', wolfram:'Wolfram · 本机', javascript:'JavaScript · 浏览器', typescript:'TypeScript · 浏览器', c:'C · 浏览器', cpp:'C++ · 浏览器', rustwasm:'Rust · 浏览器', verilator:'Verilog · Verilator', modelica:'Modelica', renode:'C · Renode', circuitjs:'CircuitJS'};
const LANGUAGE = {pyodide:'python', rustwasm:'rust', verilator:'verilog', renode:'c', circuitjs:'plaintext', jsxgraph:'json'};
const uid = () => crypto.randomBytes(16).toString('hex');
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const clone = x => JSON.parse(JSON.stringify(x));
function endpoint(value) {
  const u = new URL(value);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw Error('请输入 HTTP(S) 服务器地址。');
  return u.href.replace(/\/+$/, '');
}
function cellData(cell) {
  return {kind: cell.kind === 'markdown' ? 1 : 2, language: cell.kind === 'typst' ? 'typst' : cell.kind === 'markdown' ? 'markdown' : cell.kind === 'jsxgraph' ? 'json' : LANGUAGE[cell.language] || cell.language,
    value: cell.source, metadata: {ba: clone(cell)}};
}
function documentFromCells(base, cells, idForNew = uid) {
  const ids = new Set();
  const result = {...clone(base), title:'习题工作台', cells: cells.map(cell => {
    const previous = clone(cell.metadata?.ba || {});
    if (!validId(previous.id) || ids.has(previous.id)) previous.id = idForNew();
    ids.add(previous.id);
    const language = cell.language;
    const kind = cell.kind === 1 ? 'markdown' : language === 'typst' ? 'typst' : previous.kind === 'jsxgraph' && language === 'json' ? 'jsxgraph' : 'code';
    const mapped = previous.language && (LANGUAGE[previous.language] || previous.language);
    const runtime = kind !== 'code' ? previous.language || 'python' : mapped === language ? previous.language : ({python:'pyodide',verilog:'verilator'}[language] || language);
    if (kind === 'code' && !Object.hasOwn(LABELS, runtime)) throw Error('请选择阅读助手支持的运行环境：' + language);
    return {id:previous.id, kind, language: runtime, source:cell.value, stdin:previous.stdin || '', folded:previous.folded || false, preview:previous.preview || false};
  })};
  return result;
}
function amount(s) { return s.id === 'reading' ? (s.value / 3600).toFixed(1) + ' 小时' : s.id === 'sections' ? s.value.toFixed(2) + ' 单元' : s.value + ' ' + s.unit; }
function progressChanges(before, after) {
  if (!before) return [];
  return after.series.flatMap(s => {
    const old = before.series.find(x => x.id === s.id); if (!old) return [];
    const quantum = s.id === 'reading' ? 600 : 1;
    return s.level > old.level || Math.floor(s.value / quantum) > Math.floor(old.value / quantum) ? [{...s, upgraded:s.level > old.level}] : [];
  });
}
module.exports = {TYPE, BROWSER, LABELS, LANGUAGE, uid, validId, clone, endpoint, cellData, documentFromCells, amount, progressChanges};
