/* Reading Assistant narration: server-composed controls, sentence cache, opt-in playback.
 * Speech chunking and position mapping adapted from mathbook-core read-aloud v1. */
(function () {
  "use strict";
  const BLOCKS = /^(P|H[1-6]|LI|DT|DD|BLOCKQUOTE|DIV|SECTION|ARTICLE|DETAILS|SUMMARY|FIGCAPTION)$/;
  const IGNORE = "script,style,noscript,button,input,select,textarea,nav,form,mathbook-python,.bookforge-quiz,[data-read-aloud=ignore],.footnote-backref";
  const MATH = 'mjx-container,math,.MathJax,.MathJax_Display,.math';

  function wordStart(text, offset) {
    let at = Math.max(0, Math.min(offset, text.length));
    // Chinese keeps the exact character; Latin words include internal apostrophes.
    if (/[A-Za-z0-9]/.test(text[at] || "")) {
      while (at > 0 && /[A-Za-z0-9'’\-]/.test(text[at - 1])) at--;
    }
    if (at > 0 && /[\uDC00-\uDFFF]/.test(text[at] || "")) at--;
    return at;
  }

  function sentenceRanges(text) {
    const ranges = [];
    const sentence = /[。！？!?]+[”’」』）》】"']*|\.(?=\s|$)/g;
    let start = 0, match;
    const add = (begin, end) => {
      // Only exceptionally long sentences split at clause boundaries, never arbitrary characters.
      while (end - begin > 450) {
        const prefix = text.slice(begin, begin + 450);
        const cuts = [...prefix.matchAll(/[，,；;：:]/g)];
        if (!cuts.length) break;
        const cut = begin + cuts.at(-1).index + 1;
        ranges.push({start:begin, end:cut}); begin = cut;
      }
      if (text.slice(begin,end).trim()) ranges.push({start:begin, end});
      else if (ranges.length) ranges.at(-1).end = end;
    };
    while ((match = sentence.exec(text))) { add(start, sentence.lastIndex); start = sentence.lastIndex; }
    if (start < text.length) add(start, text.length);
    return ranges;
  }
  function sentenceStart(text, offset) {
    const ranges = sentenceRanges(text);
    return (ranges.find(r => r.end > offset) || ranges.at(-1))?.start || 0;
  }
  function chunkEnd(text, start) {
    return sentenceRanges(text).find(r => r.end > start)?.end || text.length;
  }

  function speechText(text) {
    return text
      .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, "，公式请看页面，")
      .replace(/(?<![A-Za-z])\$(?!\s*\d[\d,.]*(?:\s|[，。；]|$))([^$\n]+)\$/g, "，公式，")
      .replace(/\\\([^]*?\\\)/g, "，公式，")
      .replace(/\b(\d{1,3}(?:,\d{3})+)(\.\d+)?\b/g, (s) => s.replaceAll(",", ""))
      .replace(/(-?\d+(?:\.\d+)?)\s*[%％]/g, "百分之$1")
      .replace(/C\$\s*(\d+(?:\.\d+)?)/g, "$1加元")
      .replace(/US\$\s*(\d+(?:\.\d+)?)/g, "$1美元")
      .replace(/\$\s*(\d+(?:\.\d+)?)/g, "$1元")
      .replace(/(\d{4})\s*年/g, (_, n) => [...n].map(c => "零一二三四五六七八九"[+c]).join("") + "年")
      .replace(/\b(CAPM|CFA|ETF|GDP|NPV|IRR|IPO|EPS|ROE|ROA|RRSP|TFSA)\b/g, s => s.split("").join(" "))
      .replace(/\s+/g, " ").trim();
  }

  function collectBlocks(main) {
    const blocks = [];
    let current = null;
    const flush = () => {
      if (current && current.text.trim()) blocks.push(current);
      current = null;
    };
    const add = (text, node, owner) => {
      if (!current) current = { element: owner, text: "", pieces: [] };
      current.pieces.push({ node, start: current.text.length, length: text.length });
      current.text += text;
    };
    const walk = (node, owner) => {
      if (node.nodeType === 3) { add(node.nodeValue, node, owner); return; }
      if (node.nodeType !== 1) return;
      if (node.matches(IGNORE) || node.hidden || node.getAttribute("aria-hidden") === "true") return;
      if (node.tagName === "DETAILS" && !node.open) return;
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return;
      if (node.matches(MATH)) { add("，公式请看页面，", node, owner); return; }
      if (node.matches("table,pre,figure")) {
        flush();
        const name = node.tagName === "TABLE" ? "表格" : node.tagName === "PRE" ? "代码" : "图示";
        add(`${name}请看页面。`, node, node); flush(); return;
      }
      if (node.tagName === "IMG" || node.tagName === "SVG") { add("，图示请看页面，", node, owner); return; }
      if (node.tagName === "BR") { add("\n", node, owner); return; }
      const boundary = BLOCKS.test(node.tagName);
      if (boundary) flush();
      for (const child of node.childNodes) walk(child, boundary ? node : owner);
      if (boundary) flush();
    };
    walk(main, main); flush();
    return blocks;
  }

  function locate(blocks, node, offset) {
    for (let i = 0; i < blocks.length; i++) {
      const piece = blocks[i].pieces.find(p => p.node === node);
      if (piece) return { index: i, offset: sentenceStart(blocks[i].text, piece.start + Math.min(offset, piece.length)) };
    }
    return null;
  }

  function locateSelection(blocks, node, offset) {
    const exact = locate(blocks, node, offset);
    if (exact) return exact;
    // Native selection can begin at an element boundary, or inside a formula's
    // selectable TeX layer; narration treats that formula as one placeholder.
    for (let i = 0; i < blocks.length; i++) {
      for (const piece of blocks[i].pieces) {
        if (piece.node.nodeType === 1 && piece.node.contains(node)) return {index: i, offset: sentenceStart(blocks[i].text, piece.start)};
      }
    }
    if (node.nodeType === 1) {
      for (const child of [...node.childNodes].slice(offset)) {
        for (let i = 0; i < blocks.length; i++) {
          const piece = blocks[i].pieces.find(p => child === p.node || child.contains(p.node));
          if (piece) return {index: i, offset: sentenceStart(blocks[i].text, piece.start)};
        }
      }
    }
    return null;
  }

  // Unit tests load only the pure helpers in a VM; production never exposes internals.
  if (typeof module === "object" && module.exports) {
    module.exports = { wordStart, sentenceRanges, sentenceStart, chunkEnd, speechText, collectBlocks, locate, locateSelection }; return;
  }
  window.BookAssistantSpeechText = {sentenceRanges,speechText};

  function init() {
    const main = document.querySelector("main");
    if (!main || !document.getElementById("ba-feature-read") || /\/(print|toc|404)\.html$/.test(location.pathname)) return;
    const synth = window.speechSynthesis;
    const browserSupported = !!(synth && window.SpeechSynthesisUtterance);
    const key = "mathbook-read-aloud:v1:" + location.pathname;
    const prefsKey = "mathbook-read-aloud:prefs:v1";
    const storageGet = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
    const storageSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* Reading works without storage. */ } };
    const prefs = storageGet(prefsKey) || {};
    const saved = storageGet(key);
    let blocks = [], index = 0, offset = 0, generation = 0, phase = "idle";
    let externalBlocks = null, bookPosition = null;
    let activeUtterance = null, timer = null, marked = null, selectionPoint = null;
    let voice = null, voices = [];
    const audio = document.createElement('audio'); audio.preload = 'auto';
    audio.setAttribute('data-read-aloud','ignore');
    audio.hidden = true; document.getElementById('ba-feature-read').append(audio);
    const session = 'read-' + (crypto.randomUUID?.() || Date.now()+'-'+Math.random().toString(36).slice(2));
    let sequence = 0, controller = null, remoteActive = false, prefetched = [];
    const cfg = JSON.parse(document.getElementById('book-assistant-context')?.textContent || '{}');
    let engine = prefs.engine === 'browser' || cfg.speechConfigured === false ? 'browser' : 'sovits';
    let fallbackNotice = '';
    const supported = () => engine === 'sovits' || browserSupported;
    let chunkStart = 0, rawChunk = "", spokenChunk = "", endOffset = 0;

    const $ = id => document.getElementById("ba-read-" + id);
    const panel = document.getElementById("ba-feature-read");
    const play = $("play"), status = $("status"), preview = $("preview");
    const progress = $("progress"), fromSelection = $("from-selection");
    const rate = $("rate"), voiceSelect = $("voice");
    const follow = $("follow"), online = $("online");
    const engineSelect = $('engine'), sentenceSelect = $('sentences'), cacheStatus = $('cache');
    const returnToBook=document.createElement('button');returnToBook.type='button';returnToBook.textContent='切回书页正文';returnToBook.hidden=true;
    returnToBook.onclick=()=>{useBook();reveal();};panel.prepend(returnToBook);
    engineSelect.value = engine;
    $('sentence-previous').onclick = () => moveSentence(-1);
    $('sentence-next').onclick = () => moveSentence(1);
    $('paragraph-start').onclick = () => startAt({index,offset:0});
    sentenceSelect.onchange = () => startAt({index, offset:+sentenceSelect.value});
    const element = (tag, text) => { const el = document.createElement(tag); el.textContent = text; return el; };
    rate.value = [...rate.options].some(o => +o.value === +prefs.rate) ? prefs.rate : 1;
    follow.checked = prefs.follow !== false; online.checked = prefs.online === true;
    play.onclick = () => phase === "playing" ? pause() : resume();
    $("stop").onclick = stop;
    $("previous").onclick = () => move(-1); $("next").onclick = () => move(1);
    $("beginning").onclick = () => startAt({index: 0, offset: 0});
    fromSelection.onclick = () => { const point=selectionPoint;if(point){useBook();startAt(point);} };
    fromSelection.addEventListener("pointerdown", e => e.preventDefault());
    status.textContent = '选定起点，或点击开始朗读。';
    function updateEngine() {
      const local = engine === 'browser';
      $('browser-settings').hidden = !local;
      cacheStatus.hidden = local;
      play.disabled = !supported();
      if (!supported()) status.textContent = '此浏览器不支持浏览器音色；可切换 GPT-SoVITS。';
      else if (phase !== 'playing') status.textContent = '从完整句子开始朗读；可切换到所在段的第一句。';
    }
    updateEngine();
    function reveal() { document.dispatchEvent(new CustomEvent("book-assistant:open", {detail: {feature: "read"}})); }
    function savePrefs() { storageSet(prefsKey, { engine, rate: +rate.value, voice: voice?.voiceURI, online: online.checked, follow: follow.checked }); }
    function save() {
      if(externalBlocks)return;
      if (blocks[index]) storageSet(key, { index, offset, signature: blocks[index].text.slice(0, 90) });
    }
    function refresh() {
      blocks = externalBlocks || collectBlocks(main);
      index = Math.min(index, Math.max(0, blocks.length - 1));
    }
    function clearAudio() {
      generation++; clearTimeout(timer); timer = null;
      if (synth) synth.cancel(); activeUtterance = null;
      controller?.abort(); controller = null;
      audio.onended = audio.onerror = audio.onplaying = null;
      if (audio.hasAttribute('src')) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
      if (remoteActive) {
        remoteActive = false;
        fetch('/_assist/speech/release', {method:'POST',headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},
          body:JSON.stringify({session,sequence:++sequence}),keepalive:true}).catch(()=>{});
      }
    }
    function clearMark() {
      marked?.classList.remove('ba-read-current'); marked = null;
      window.CSS?.highlights?.delete('ba-read-sentence');
    }
    function positionLabel() {
      const ranges = sentenceRanges(blocks[index]?.text || '');
      const current = Math.max(0,ranges.findIndex(r => r.end > offset));
      return `第 ${index + 1} / ${blocks.length} 段 · 第 ${current + 1} / ${ranges.length} 句`;
    }
    function highlightSentence(block) {
      if (!window.CSS?.highlights || !window.Highlight) return;
      const end = chunkEnd(block.text, offset), range = document.createRange();
      const first = block.pieces.find(p => p.start+p.length > offset);
      const last = [...block.pieces].reverse().find(p => p.start < end);
      if (!first || !last) return;
      try {
        if (first.node.nodeType === 3) range.setStart(first.node, Math.max(0,offset-first.start));
        else range.setStartBefore(first.node);
        if (last.node.nodeType === 3) range.setEnd(last.node, Math.min(last.length,end-last.start));
        else range.setEndAfter(last.node);
        window.CSS.highlights.set('ba-read-sentence',new Highlight(range));
      } catch { /* The sentence preview remains available while a renderer replaces nodes. */ }
    }
    function update(message) {
      panel.dataset.state = phase;
      play.textContent = phase === "playing" ? "暂停" : phase === "paused" ? "继续朗读" : "开始朗读";
      if (message) status.textContent = fallbackNotice + message;
      $("badge").hidden = phase !== "playing";
      progress.max = Math.max(1, blocks.length);
      progress.value = phase === "idle" && offset >= (blocks[index]?.text.length || Infinity) ? blocks.length : index;
      progress.setAttribute("aria-valuetext", positionLabel());
    }
    function draw(scroll = true) {
      clearMark();
      const block = blocks[index]; if (!block) return;
      marked = block.element; marked.classList.add("ba-read-current");
      preview.textContent = block.text.slice(offset, chunkEnd(block.text,offset)).trim();
      sentenceSelect.replaceChildren();
      for (const [i,r] of sentenceRanges(block.text).entries()) {
        const option = element('option', `${i+1}. ${block.text.slice(r.start,r.end).trim().slice(0,65)}`);
        option.value = r.start; sentenceSelect.append(option);
      }
      sentenceSelect.value = String(offset); highlightSentence(block);
      if (scroll && follow.checked && !externalBlocks) {
        const r = marked.getBoundingClientRect();
        const bottom = innerHeight - 50;
        if (r.top < 85 || r.top > bottom - 45) marked.scrollIntoView({ block: "start", behavior: "instant" });
      }
    }
    function chosenVoices() {
      voices = browserSupported ? synth.getVoices().filter(v => online.checked || v.localService) : [];
      voices.sort((a, b) => Number(/^zh\b/i.test(b.lang)) - Number(/^zh\b/i.test(a.lang)) || Number(b.localService) - Number(a.localService));
      const selected = voice?.voiceURI || prefs.voice;
      voiceSelect.replaceChildren();
      for (const v of voices) {
        const o = element("option", `${v.name} · ${v.lang} · ${v.localService ? "本地" : "联网"}`);
        o.value = v.voiceURI; voiceSelect.append(o);
      }
      voice = voices.find(v => v.voiceURI === selected) || voices.find(v => /^zh(-|_)CN$/i.test(v.lang)) || voices.find(v => /^zh\b/i.test(v.lang)) || null;
      if (voice) voiceSelect.value = voice.voiceURI;
      else if (!voices.length) { const o = element("option", "未发现可用音色"); o.value = ""; voiceSelect.append(o); }
      else { const o = element("option", "请选择音色（未发现中文）"); o.value = ""; voiceSelect.prepend(o); voiceSelect.value = ""; }
    }
    function fail(message) { clearAudio(); phase = "paused"; save(); update(message); reveal(); }
    function fallback(error) {
      if (error.name === 'NotAllowedError') { fail('浏览器暂未允许播放，请点击继续朗读。'); return; }
      clearAudio(); engine = 'browser'; engineSelect.value = engine; updateEngine(); chosenVoices();
      fallbackNotice = 'GPT-SoVITS 不可用，已切换系统配音。';
      if (!browserSupported || !voice) { fail('没有可用的系统音色。请安装中文语音包，或在朗读设置中允许联网音色。'); return; }
      phase = 'playing'; speak();
    }
    function speak() {
      if (phase !== "playing") return;
      // Re-check visibility just before each paragraph, never read a subsequently closed answer.
      while (blocks[index] && (offset >= blocks[index].text.length || !externalBlocks && (!blocks[index].element.isConnected || !blocks[index].element.getClientRects().length || blocks[index].element.closest("details:not([open]),[hidden]")))) { index++; offset = 0; }
      if (!blocks[index]) { clearAudio(); phase = "idle"; index = Math.max(0, blocks.length - 1); offset = blocks[index]?.text.length || 0; save(); clearMark(); update("本页已读完。翻页后可再次点击朗读。"); window.BookCompanion?.trigger('read_end','本页正文朗读结束',session); return; }
      draw(); save();
      chunkStart = offset; endOffset = chunkEnd(blocks[index].text, offset);
      rawChunk = blocks[index].text.slice(offset, endOffset); spokenChunk = speechText(rawChunk);
      if (!spokenChunk) { offset = endOffset; speak(); return; }
      if (engine === 'sovits') { speakRemote(generation); return; }
      const id = generation;
      const u = new SpeechSynthesisUtterance(spokenChunk); activeUtterance = u;
      u.voice = voice; u.lang = voice.lang || "zh-CN"; u.rate = +rate.value;
      u.onstart = () => { if (id === generation) { clearTimeout(timer); timer = null; update(`正在朗读 · ${positionLabel()}`); } };
      // Resume always repeats this complete sentence, regardless of reported word boundaries.
      u.onend = () => { if (id !== generation || phase !== "playing") return; clearTimeout(timer); offset = endOffset; activeUtterance = null; speak(); };
      u.onerror = e => { if (id === generation) fail(`朗读失败（${e.error || "语音服务不可用"}）。可更换音色后继续。`); };
      timer = setTimeout(() => { if (id === generation) fail("音色没有开始发声。请更换本地中文音色，或允许联网音色后重试。"); }, 12000);
      try { synth.speak(u); } catch { fail("无法启动朗读，请更换浏览器或音色。"); }
    }
    function lookAhead() {
      const texts = [];
      for (let i=index; i<blocks.length && texts.length<4; i++) {
        const block = blocks[i];
        if (!externalBlocks && (!block.element.isConnected || !block.element.getClientRects().length || block.element.closest('details:not([open]),[hidden]'))) continue;
        for (const range of sentenceRanges(block.text)) {
          if (i===index && range.start<offset) continue;
          const text = speechText(block.text.slice(range.start,range.end));
          if (text) texts.push(text);
          if (texts.length===4) break;
        }
      }
      return texts;
    }
    async function requestSpeech(url, signal, body) {
      const response = await fetch('/_assist/speech/'+url, body ? {method:'POST',signal,
        headers:{'Content-Type':'application/json','X-Book-Assistant':'1'},body:JSON.stringify(body)} : {signal});
      const data = await response.json();
      if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail : '语音请求失败，请重试。');
      return data;
    }
    function delay(ms, signal) {
      return new Promise(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort',done); resolve(); };
        timer = setTimeout(done,ms); signal.addEventListener('abort',done,{once:true});
        if (signal.aborted) done();
      });
    }
    async function speakRemote(id) {
      controller?.abort(); controller = new AbortController();
      const signal = controller.signal;
      const texts = lookAhead();
      if (texts[0]?.length>500) { fallback(Error('本句过长')); return; }
      // Never let an oversized future sentence prevent the current sentence from playing.
      const over = texts.findIndex(t => t.length>500); if (over>0) texts.splice(over);
      remoteActive = true;
      update(`准备本句 · ${positionLabel()}`); cacheStatus.textContent = '正在查找句级缓存…';
      try {
        const result = await requestSpeech('prepare',signal,{session,sequence:++sequence,texts});
        if (id!==generation || phase!=='playing') return;
        let item = result.items[0]; prefetched = result.items.slice(1);
        const hit = item.state==='ready';
        const deadline = Date.now()+360000;
        while (item.state !== 'ready') {
          if (item.state === 'error') throw Error(item.error);
          if (Date.now()>deadline) throw Error('语音生成等待超时，请检查电脑服务后继续。');
          update(`生成本句 · ${positionLabel()}`);
          await delay(450,signal);
          if (signal.aborted || id!==generation) return;
          item = await requestSpeech('jobs/'+item.key,signal);
        }
        if (id!==generation || phase!=='playing') return;
        cacheStatus.textContent = hit ? '本句命中缓存' : '本句已生成并缓存';
        audio.src = item.url; audio.playbackRate = +rate.value;
        audio.onplaying = () => { if (id===generation) update(`正在朗读 · ${positionLabel()}`); };
        audio.onended = () => { if (id!==generation || phase!=='playing') return; offset=endOffset; speak(); };
        audio.onerror = () => { if (id===generation) fallback(Error('音频加载失败')); };
        await audio.play();
        if (id!==generation) return;
        monitorPrefetch(id,signal,hit);
      } catch (error) {
        if (id===generation && !signal.aborted) fallback(error);
      }
    }
    async function monitorPrefetch(id,signal,hit) {
      try {
        while (id===generation && !signal.aborted && phase==='playing') {
          const items = await Promise.all(prefetched.map(item => requestSpeech('jobs/'+item.key,signal)));
          if (id!==generation || signal.aborted) return;
          const ready = items.filter(item => item.state==='ready').length;
          cacheStatus.textContent = `${hit ? '本句命中缓存' : '本句已缓存'} · 后续 ${ready} / ${items.length} 句已缓存`;
          if (items.every(item => ['ready','error'].includes(item.state))) return;
          await delay(1500,signal);
        }
      } catch { /* A jump may cancel the previous look-ahead queue. */ }
    }
    function startAt(point) {
      if (!supported()) return;
      document.dispatchEvent(new CustomEvent('book-assistant:speech-owner', {detail:'read'}));
      clearAudio(); refresh();
      index = Math.max(0, Math.min(point.index, blocks.length - 1));
      offset = sentenceStart(blocks[index]?.text || "", point.offset);
      reveal(); chosenVoices();
      if (engine === "browser" && !voice) { phase = "paused"; update("没有可用的中文音色。请安装系统中文语音包，或勾选“允许联网音色”后选择声音。"); return; }
      phase = "playing"; savePrefs(); update("正在启动朗读…"); speak();
    }
    function resume() {
      if (!blocks.length) refresh();
      if (phase === "idle" && offset >= (blocks[index]?.text.length || 0)) { index = 0; offset = 0; }
      startAt({ index, offset });
    }
    function pause() {
      clearAudio(); phase = "paused"; save(); update("已暂停；继续时从当前句的开头重读。");
    }
    function stop() { clearAudio(); phase = "idle"; save(); clearMark(); update("已停止，阅读位置已记住。"); }
    function useBook(){
      if(!externalBlocks)return;stop();externalBlocks=null;returnToBook.hidden=true;
      index=bookPosition?.index||0;offset=bookPosition?.offset||0;bookPosition=null;refresh();draw(false);
    }
    window.BookAssistantSpeech = {options() { chosenVoices(); return {voice, rate:+rate.value}; },stop,useBook,
      readText(text){
        if(typeof text!=='string'||!text.trim()||text.length>20000)throw Error('朗读选区请控制在 1 至 20,000 字符。');
        if(!externalBlocks)bookPosition={index,offset};clearAudio();clearMark();
        externalBlocks=text.split(/\n\s*\n|\r?\n/).filter(s=>s.trim()).map(text=>({text,element:preview,pieces:[]}));
        returnToBook.hidden=false;startAt({index:0,offset:0});return {started:true};
      }
    };
    document.addEventListener('book-assistant:speech-owner', e => {
      if (e.detail !== 'read' && phase === 'playing') pause();
    });
    function moveSentence(delta) {
      refresh(); const ranges = sentenceRanges(blocks[index]?.text || '');
      const at = Math.max(0,ranges.findIndex(r => r.end>offset));
      const next = at+delta;
      if (ranges[next]) startAt({index,offset:ranges[next].start});
      else if (delta>0 && blocks[index+1]) startAt({index:index+1,offset:0});
      else if (delta<0 && blocks[index-1]) startAt({index:index-1,offset:sentenceRanges(blocks[index-1].text).at(-1)?.start || 0});
    }
    function move(delta) {
      refresh(); const i = Math.max(0, Math.min(index + delta, blocks.length - 1));
      startAt({ index: i, offset: 0 });
    }
    function pointAt(x, y, sourceBlocks=blocks) {
      const caret = document.caretPositionFromPoint?.(x, y);
      let node = caret?.offsetNode, at = caret?.offset;
      if (!node) { const r = document.caretRangeFromPoint?.(x, y); node = r?.startContainer; at = r?.startOffset; }
      if (!node || node.nodeType !== 3 || !main.contains(node)) return null;
      // Caret APIs return the nearest gap. Choose the actual glyph under the pointer.
      for (const candidate of [at, at - 1]) {
        if (candidate < 0 || candidate >= node.length || !node.nodeValue[candidate].trim()) continue;
        const r = document.createRange(); r.setStart(node, candidate); r.setEnd(node, candidate + 1);
        if ([...r.getClientRects()].some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) { return locate(sourceBlocks, node, candidate); }
      }
      return null;
    }
    window.BookAssistantContextMenu?.register('read', {
      pick(context) {
        if(context.target.closest('.ba-discussion'))return null;
        if (!supported()) return null;
        refresh();
        const sourceBlocks=externalBlocks?collectBlocks(main):blocks;
        const special = context.target.closest(MATH+',pre,table,figure,img,svg');
        const point = context.range ? locateSelection(sourceBlocks,context.range.startContainer,context.range.startOffset)
          : special ? locateSelection(sourceBlocks,special,0) : pointAt(context.x,context.y,sourceBlocks);
        return point ? {...point,preview:sourceBlocks[point.index].text.slice(point.offset,chunkEnd(sourceBlocks[point.index].text,point.offset)).trim()} : null;
      },
      run: point=>{useBook();startAt(point);}
    });
    document.addEventListener('keydown', e => { if (e.key==='Escape' && !e.defaultPrevented && phase==='playing') pause(); });
    document.addEventListener("selectionchange", () => {
      const s = getSelection(); if (!s?.rangeCount || s.isCollapsed) return;
      const r = s.getRangeAt(0); if (!main.contains(r.startContainer)) return;
      refresh(); const sourceBlocks=externalBlocks?collectBlocks(main):blocks;selectionPoint = locateSelection(sourceBlocks, r.startContainer, r.startOffset);
      fromSelection.disabled = !supported() || !selectionPoint;
      $("selection-preview").textContent = selectionPoint ? sourceBlocks[selectionPoint.index].text.slice(selectionPoint.offset, selectionPoint.offset + 110).trim() : "请选中可朗读的正文。";
    });
    window.addEventListener("pagehide", () => { save(); clearAudio(); });
    window.addEventListener("beforeprint", stop);
    // Do not leave the UI in 'playing' after returning from the back-forward cache.
    window.addEventListener("pageshow", e => { if (e.persisted && phase === "playing") { phase = "paused"; update("已暂停，点击继续。"); } });
    rate.addEventListener('change', () => { savePrefs(); if (engine==='sovits') audio.playbackRate=+rate.value; else if (phase==='playing') startAt({index,offset}); });
    engineSelect.addEventListener('change', () => { if (phase==='playing') pause(); fallbackNotice=''; engine=engineSelect.value; updateEngine(); chosenVoices(); savePrefs(); fromSelection.disabled=!supported() || !selectionPoint; });
    voiceSelect.addEventListener("change", () => { voice = voices.find(v => v.voiceURI === voiceSelect.value) || null; prefs.voice = voice?.voiceURI; savePrefs(); if (phase === "playing") startAt({ index, offset }); });
    online.addEventListener("change", () => { if (phase === "playing") pause(); voice = null; chosenVoices(); savePrefs(); });
    follow.addEventListener("change", savePrefs);
    if (browserSupported) { chosenVoices(); synth.addEventListener("voiceschanged", chosenVoices); }
    refresh();
    if (saved && Number.isInteger(saved.index)) {
      const found = blocks.findIndex(b => b.text.slice(0, 90) === saved.signature);
      if (found >= 0) { index = found; offset = sentenceStart(blocks[index].text, saved.offset || 0); phase = "paused"; update("已找到上次的位置，点击继续。"); draw(false); }
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
