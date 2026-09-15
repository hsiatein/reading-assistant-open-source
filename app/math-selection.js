(() => {
  'use strict';
  const scopeSelector = 'main, #ba-messages';
  const selector = 'mjx-container[data-ba-math]';
  const marked = new Set();

  // CHTML draws glyphs in CSS pseudo-elements; they contain no selectable text.
  // Keep the exact input as an invisible, atomic text layer over each expression.
  function install(scope = document.body) {
    const doc = window.MathJax?.startup?.document;
    if (!doc?.getMathItemsWithin) return;
    for (const item of doc.getMathItemsWithin([scope])) {
      const root = item.typesetRoot;
      if (!root?.matches?.('mjx-container') || !root.closest(scopeSelector)) continue;
      if (item.inputJax?.name !== 'TeX' || !item.math) continue;
      const delimiter = item.display ? '$$' : '$';
      const text = delimiter + item.math + delimiter;
      root.dataset.baMath = text;
      let layer = root.querySelector(':scope > .ba-math-source');
      if (!layer) {
        layer = document.createElement('span');
        layer.className = 'ba-math-source tex2jax_ignore';
        layer.setAttribute('aria-hidden', 'true');
        layer.title = '拖选以复制公式或引用提问';
        root.append(layer);
      }
      if (layer.textContent !== text) layer.textContent = text;
    }
  }

  function selectionRoot(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return element?.closest(scopeSelector);
  }

  // Expand partial formula ranges before serializing. This also supports selections
  // made through keyboard navigation or MathJax's accessible representation.
  function selectedText(limit = 20000) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return '';
    const owner = selectionRoot(selection.anchorNode);
    if (!owner || selectionRoot(selection.focusNode) !== owner) return '';
    const range = selection.getRangeAt(0).cloneRange();
    for (const edge of ['start', 'end']) {
      const node = range[edge + 'Container'];
      const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
      const math = element?.closest(selector);
      if (math) {
        if (edge === 'start') range.setStartBefore(math);
        else range.setEndAfter(math);
      }
    }
    const fragment = range.cloneContents();
    for (const math of fragment.querySelectorAll(selector)) {
      math.replaceWith(document.createTextNode(math.dataset.baMath));
    }
    for (const hidden of fragment.querySelectorAll('script,style,mjx-assistive-mml,[aria-hidden="true"]')) hidden.remove();
    for (const br of fragment.querySelectorAll('br')) br.replaceWith(document.createTextNode('\n'));
    for (const block of fragment.querySelectorAll('p,div,li,h1,h2,h3,h4,blockquote,tr,pre')) block.append('\n');
    return fragment.textContent.trim().slice(0, limit);
  }

  function highlight() {
    for (const root of marked) root.classList.remove('ba-math-selected');
    marked.clear();
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const owner = selectionRoot(selection.anchorNode);
    if (!owner || selectionRoot(selection.focusNode) !== owner) return;
    const range = selection.getRangeAt(0);
    for (const root of owner.querySelectorAll(selector)) {
      if (range.intersectsNode(root)) {
        root.classList.add('ba-math-selected');
        marked.add(root);
      }
    }
  }

  document.addEventListener('selectionchange', highlight);
  document.addEventListener('copy', event => {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || !marked.size || !event.clipboardData) return;
    const text = selectedText(Infinity);
    if (!text) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  });

  window.BookAssistantMath = {install, selectedText};
  async function ready() {
    try {
      if (window.MathJax?.startup?.promise) await window.MathJax.startup.promise;
      install();
    } catch { /* Reading remains available if the book's typesetter fails. */ }
  }
  if (document.readyState === 'complete') ready();
  else window.addEventListener('load', ready, {once: true});
})();
