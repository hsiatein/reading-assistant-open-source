/* Narrated Manim video, with browser speech retained for silent legacy lessons. */
(function () {
  'use strict';
  function init() {
    const root = document.getElementById('ba-lesson');
    if (!root || root.dataset.ready) return;
    root.dataset.ready = '1';
    const $ = id => document.getElementById('ba-lesson-' + id);
    const video = $('video'), play = $('play'), select = $('select'), voiceToggle = $('voice');
    const cues = JSON.parse($('cues').textContent), synth = window.speechSynthesis;
    const embedded = root.dataset.narration === 'embedded';
    let index = 0, playing = false, speaking = false, waiting = false, token = 0, timer = null, utterance = null;
    video.controls = false; root.querySelector('.ba-lesson-controls').hidden = false;
    if (embedded) { video.muted = !voiceToggle.checked; $('settings').hidden = true; }
    const report = text => { $('status').textContent = text; };
    function cancelSpeech() {
      token++; clearTimeout(timer); timer = null;
      if (utterance) synth?.cancel();
      speaking = false; utterance = null;
    }
    function display() {
      select.value = String(index); $('cue-title').textContent = cues[index].title;
      $('caption').textContent = cues[index].text;
      play.textContent = playing ? '暂停' : '播放动画';
    }
    function pause(message = embedded ? '已暂停；点击播放从暂停处继续。' : '已暂停；继续时重播当前小节。') {
      playing = false; waiting = false; video.pause(); cancelSpeech(); display(); report(message);
    }
    function complete() {
      pause('动画已结束。可以跳转重看，或展开讲解全文与思考题。');
      index = 0; play.textContent = '从头播放';
    }
    function next() {
      if (!playing) return;
      if (index === cues.length - 1) { complete(); return; }
      index++; start();
    }
    function voiceFailure(message) {
      cancelSpeech(); report(message + ' 当前继续播放画面与文字讲解。');
      if (waiting) next();
    }
    function narrate() {
      if (embedded) { video.muted = !voiceToggle.checked; return; }
      if (!voiceToggle.checked) return;
      const options = window.BookAssistantSpeech?.options();
      if (!synth || !window.SpeechSynthesisUtterance || !options?.voice) {
        report('未发现可用音色。可在“音色与语速”中选择；当前播放画面与文字讲解。'); return;
      }
      const id = token, u = new SpeechSynthesisUtterance(cues[index].text);
      utterance = u; speaking = true;
      u.voice = options.voice; u.lang = options.voice.lang || 'zh-CN'; u.rate = options.rate;
      u.onstart = () => {
        if (id !== token) return;
        clearTimeout(timer);
        timer = setTimeout(() => { if (id === token) voiceFailure('语音服务响应超时。'); }, 180000);
      };
      u.onend = () => {
        if (id !== token || !playing) return;
        clearTimeout(timer); timer = null; speaking = false; utterance = null;
        if (waiting) next();
      };
      u.onerror = e => { if (id === token) voiceFailure(`语音暂不可用（${e.error || '未知错误'}）。`); };
      timer = setTimeout(() => { if (id === token) voiceFailure('音色没有开始发声。'); }, 12000);
      try { synth.speak(u); } catch { voiceFailure('无法启动语音。'); }
    }
    function start(restart = true) {
      cancelSpeech(); waiting = false; playing = true;
      document.dispatchEvent(new CustomEvent('book-assistant:speech-owner', {detail: 'animation'}));
      if (restart) video.currentTime = cues[index].start;
      display(); report(`第 ${index + 1} / ${cues.length} 节 · ${voiceToggle.checked ? (embedded ? 'GPT-SoVITS配音' : '使用阅读助手的音色与语速') : '文字讲解'}`);
      narrate();
      const current = token;
      Promise.resolve(video.play()).catch(() => { if (current === token) pause('视频未能播放，请重试或使用下载链接。'); });
    }
    play.addEventListener('click', () => playing ? pause() : start(!embedded || video.ended));
    $('replay').addEventListener('click', () => start());
    select.addEventListener('change', () => {
      const resume = playing, target = Number(select.value); pause('已跳转；点击播放开始这一节。');
      index = target; video.currentTime = cues[index].start; display();
      if (resume) start();
    });
    // Stop precisely at a cue boundary if its narration has not finished yet.
    function boundary() {
      if (!playing || waiting || video.currentTime < cues[index].end - .045) return;
      if (embedded) {
        // Keep the baked soundtrack continuous instead of seeking at every cut.
        if (index === cues.length - 1) { if (video.ended) complete(); return; }
        while (index < cues.length - 1 && video.currentTime >= cues[index].end - .045) index++;
        display(); report(`第 ${index + 1} / ${cues.length} 节 · ${voiceToggle.checked ? 'GPT-SoVITS配音' : '文字讲解'}`);
        return;
      }
      if (speaking) {
        waiting = true; video.pause(); video.currentTime = Math.max(cues[index].start, cues[index].end - .07);
        report('画面已到本节末尾，等待语音讲解结束…');
      } else next();
    }
    video.addEventListener('timeupdate', boundary);
    video.addEventListener('ended', boundary);
    video.addEventListener('error', () => pause('视频加载失败，请刷新重试或使用下载链接。'));
    voiceToggle.addEventListener('change', () => {
      if (embedded) { video.muted = !voiceToggle.checked; report(voiceToggle.checked ? '已开启 视频内置配音。' : '已静音，继续显示文字讲解。'); return; }
      if (playing && voiceToggle.checked) start();
      else { cancelSpeech(); if (waiting) next(); else report('已关闭语音，继续显示文字讲解。'); }
    });
    $('rate')?.addEventListener('change', () => {
      const rate = Number($('rate').value);
      if (embedded && [.75,1,1.25,1.5].includes(rate)) { video.playbackRate = rate; video.preservesPitch = true; }
    });
    $('settings').addEventListener('click', async () => {
      if (playing) pause();
      if (document.fullscreenElement === root) {
        try { await document.exitFullscreen(); }
        catch { report('请先退出全屏，再打开音色与语速设置。'); return; }
      }
      document.dispatchEvent(new CustomEvent('book-assistant:open', {detail: {feature: 'read'}}));
    });
    $('fullscreen').addEventListener('click', async () => {
      try { if (document.fullscreenElement) await document.exitFullscreen(); else await root.requestFullscreen(); }
      catch { report('此浏览器未提供全屏；可使用浏览器的全屏模式。'); }
    });
    document.addEventListener('fullscreenchange', () => {
      $('fullscreen').textContent = document.fullscreenElement === root ? '退出全屏' : '全屏';
    });
    document.addEventListener('book-assistant:speech-owner', e => {
      if (e.detail !== 'animation' && playing) pause('已暂停动画，正在使用正文朗读。');
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden && playing) pause('页面已隐藏，动画与配音已暂停。'); });
    window.addEventListener('pagehide', () => { playing = false; video.pause(); cancelSpeech(); });
    root.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' && playing) pause();
    });
    display();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once: true}); else init();
})();
