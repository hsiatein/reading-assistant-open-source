import {isolateHistory} from '@codemirror/commands';

// Insert the original immediately. Only replace its tracked, unedited range later.
export function asyncPaste(options) {
  const pending = new Set();
  function cancel(task) { pending.delete(task); task.controller.abort(); }
  return {
    paste(event, view) {
      if (view.state.readOnly) return false;
      if (options.onPaste?.(event)) return true;
      if (!options.transformPaste || !event.clipboardData) return false;
      const original = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
      const range = view.state.selection.main, controller = new AbortController();
      const result = options.transformPaste(original, {doc:view.state.doc.toString(), from:range.from, to:range.to, signal:controller.signal});
      if (!result) return false;
      event.preventDefault();
      view.dispatch({changes:{from:range.from, to:range.to, insert:original}, selection:{anchor:range.from + original.length}, userEvent:'input.paste', annotations:isolateHistory.of('full')});
      const task = {from:range.from, to:range.from + original.length, original, controller};
      pending.add(task);
      Promise.resolve(result).then(text => {
        if (!pending.has(task)) return;
        pending.delete(task);
        if (view.state.readOnly || view.state.sliceDoc(task.from, task.to) !== original) return;
        if (typeof text === 'string' && text !== original) {
          view.dispatch({changes:{from:task.from, to:task.to, insert:text}, userEvent:'input.paste.convert', annotations:isolateHistory.of('full')});
          options.onPasteStatus?.('LaTeX 已转为 Typst · Ctrl+Z 可还原粘贴的原文');
        }
      }, error => {
        if (!pending.has(task)) return;
        pending.delete(task);
        if (error.name !== 'AbortError') options.onPasteStatus?.('LaTeX 未能转换，已保留原文：' + error.message);
      });
      return true;
    },
    update(update) {
      if (!update.docChanged) return;
      for (const task of pending) {
        let touched = false;
        update.changes.iterChangedRanges((from, to) => {
          if (from < task.to && to > task.from || from === to && from > task.from && from < task.to) touched = true;
        });
        if (touched) { cancel(task); continue; }
        task.from = update.changes.mapPos(task.from, 1);
        task.to = update.changes.mapPos(task.to, -1);
      }
    },
    cancel() { for (const task of pending) cancel(task); }
  };
}
