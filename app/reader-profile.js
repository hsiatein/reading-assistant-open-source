(() => {
  'use strict';
  const root = document.querySelector('[data-ba-reader-profile]');
  if (!root || root.dataset.ready) return;
  root.dataset.ready = '1'; root.classList.add('ba-reader-profile');
  const el = (tag, text) => { const n = document.createElement(tag); if (text) n.textContent = text; return n; };
  const form = el('form'), label = el('label', '用户名 / 希望祥子怎么称呼你'), row = el('div'), input = el('input');
  input.id = 'ba-reader-name'; input.type = 'text'; input.maxLength = 24; input.autocomplete = 'nickname';
  input.placeholder = '例如：小羽（留空使用原来的称呼）'; input.disabled = true; label.htmlFor = input.id;
  const save = el('button', '保存用户名'), reload = el('button', '重新读取'), message = el('p');
  save.type = 'submit'; save.disabled = true; reload.type = 'button'; message.setAttribute('role', 'status');
  const help = el('small', '最多 24 字，保存在助手服务器，所有书籍共用；欢迎、陪读和 AI 讲解可以用这个名字称呼你。');
  row.className = 'ba-reader-profile-row'; row.append(input, save, reload); form.append(label, row, help, message); root.append(form);
  let profile = null, dirty = false, busy = false, editVersion = 0;
  const storageKey = 'book-assistant:profile-changed';
  async function request(body) {
    const response = await fetch('/_assist/profile', {method: body ? 'POST' : 'GET', cache: 'no-store', credentials: 'same-origin',
      headers: body ? {'Content-Type': 'application/json', 'X-Book-Assistant': '1'} : {}, body: body ? JSON.stringify(body) : undefined});
    const value = await response.json();
    if (!response.ok) throw Error(typeof value.detail === 'string' ? value.detail : '用户名须为 24 字以内的单行文字，不能包含尖括号。');
    return value;
  }
  function announce(value) { document.dispatchEvent(new CustomEvent('book-assistant:profile-changed', {detail: value})); }
  async function load() {
    if (busy) return;
    busy = true; const at = editVersion; reload.disabled = true;
    try {
      const value = await request();
      if (at !== editVersion) return;
      const changed = profile && profile.revision !== value.revision;
      profile = value; input.value = value.username; dirty = false; input.disabled = false; save.disabled = false;
      message.textContent = value.username ? '当前称呼：' + value.username : '尚未设置用户名，沿用原来的称呼。';
      if (changed) announce(value);
    } catch (error) { message.textContent = error.message; }
    finally { busy = false; reload.disabled = false; }
  }
  input.addEventListener('input', () => { dirty = true; editVersion++; message.textContent = '有未保存的修改。'; });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy || !profile) return;
    busy = true; input.disabled = save.disabled = reload.disabled = true;
    try {
      profile = await request({username: input.value, revision: profile.revision});
      input.value = profile.username; dirty = false;
      message.textContent = profile.username ? '已保存，下次欢迎和新生成的陪读会称呼你为“' + profile.username + '”。' : '已清除用户名，恢复原来的称呼。';
      announce(profile);
      try { localStorage.setItem(storageKey, String(Date.now())); } catch {}
    } catch (error) { message.textContent = error.message; }
    finally { busy = false; input.disabled = save.disabled = reload.disabled = false; }
  });
  reload.onclick = () => { void load(); };
  addEventListener('focus', () => { if (!dirty) void load(); });
  addEventListener('storage', event => { if (event.key === storageKey && !dirty) void load(); });
  void load();
})();
