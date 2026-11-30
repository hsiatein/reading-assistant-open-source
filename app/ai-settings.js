(() => {
  'use strict';
  const $ = id => document.getElementById('ba-ai-' + id);
  if (!$('settings')) return;
  let settings = null, features = {}, busy = false, dirty = false;
  let draftRevision = 0, editVersion = 0, storedVersion = 0, draftTimer = 0, draftSaving = null;
  const catalogs = new Map();
  const modelRefreshers = new Map();
  let fieldId = 0;
  const status = message => {
    $('settings-status').textContent = message;
    for (const node of document.querySelectorAll('[data-ba-ai-status]')) node.textContent = message;
  };
  const lock = value => {
    $('fields').disabled = value;
    for (const fieldset of document.querySelectorAll('[data-ba-ai-routing-fields]')) fieldset.disabled = value;
  };
  const el = (tag, text, cls) => { const node = document.createElement(tag); if (text) node.textContent = text; if (cls) node.className = cls; return node; };
  async function api(path, body, keepalive = false) {
    const response = await fetch('/_assist/ai/' + path, {method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin',
      headers: body === undefined ? {} : {'Content-Type': 'application/json', 'X-Book-Assistant': '1'}, body: body === undefined ? undefined : JSON.stringify(body), keepalive});
    const data = await response.json();
    if (!response.ok) throw Error(typeof data.detail === 'string' ? data.detail : 'AI 设置请求失败。');
    return data;
  }
  function payload() {
    const value = JSON.parse(JSON.stringify(settings));
    for (const p of value.providers) delete p.has_key;
    return value;
  }
  function changed() {
    dirty = true; editVersion++; status('正在自动保存草稿…应用后对新请求生效。');
    for (const button of $('providers').querySelectorAll('[data-test]')) button.disabled = true;
    clearTimeout(draftTimer); draftTimer = setTimeout(() => { void persistDraft().catch(() => {}); }, 650);
  }
  async function persistDraft() {
    if (draftSaving) return draftSaving;
    if (!settings || storedVersion >= editVersion) return;
    draftSaving = (async () => {
      try {
        while (storedVersion < editVersion) {
          const at = editVersion, value = {...payload(), draft_revision: draftRevision};
          const keepalive = new TextEncoder().encode(JSON.stringify(value)).length < 60000;
          const data = await api('draft', value, keepalive);
          draftRevision = data.draft.draft_revision; storedVersion = at;
        }
        status('草稿已自动保存到服务器；点击“保存并应用 AI 设置”后生效。');
      } catch (error) { status('草稿暂未同步：' + error.message + ' 请保留本页。'); throw error; }
      finally { draftSaving = null; }
    })();
    return draftSaving;
  }
  function field(parent, title, value, update, type = 'text', placeholder = '') {
    const label = el('label', title), input = document.createElement('input');
    input.type = type; input.autocomplete = type === 'password' ? 'new-password' : 'off'; input.spellcheck = false;
    if (type === 'checkbox') { input.checked = !!value; label.prepend(input); label.className = 'ba-ai-check'; }
    else { input.value = value || ''; input.placeholder = placeholder; label.append(input); input.maxLength = type === 'password' ? 4096 : 1000; }
    input.addEventListener('input', () => { update(type === 'checkbox' ? input.checked : input.value); changed(); });
    parent.append(label); return input;
  }
  function button(parent, text, action, disabled = false) {
    const node = el('button', text); node.type = 'button'; node.disabled = disabled; node.onclick = action; parent.append(node); return node;
  }
  function modelField(parent, p, feature, emptyText) {
    const title = '模型';
    const input = field(parent, title, featureValue(feature, p).model, value => { updateFeature(feature, p, 'model', value); }, 'text', emptyText);
    input.maxLength = 200; input.setAttribute('aria-label', title + ' · 手动填写');
    const label = input.parentElement, select = el('select');
    select.id = 'ba-ai-model-choice-' + (++fieldId); select.dataset.modelField = feature;
    label.htmlFor = select.id; label.insertBefore(select, input);
    const custom = '__ba_manual_model__';
    function refresh() {
      const models = catalogs.get(p.id)?.models || [];
      select.replaceChildren(new Option(emptyText, ''));
      for (const model of models) {
        const title = model.name && model.name !== model.id ? `${model.name} · ${model.id}` : model.id;
        select.add(new Option(title + (model.is_default ? '（服务推荐）' : ''), model.id));
      }
      select.add(new Option('手动填写模型 ID…', custom));
      select.hidden = !models.length;
      const value = featureValue(feature, p).model;
      input.value = value;
      const known = models.some(model => model.id === value);
      select.value = value ? known ? value : custom : '';
      input.hidden = models.length > 0 && select.value !== custom;
      label.htmlFor = select.hidden ? '' : select.id;
    }
    select.onchange = () => {
      input.hidden = select.value !== custom;
      if (input.hidden) { input.value = select.value; updateFeature(feature, p, 'model', select.value); changed(); }
      else input.focus();
    };
    refresh(); return refresh;
  }
  function featureValue(id, p) {
    const values = settings.feature_settings || {};
    return values[id]?.[p.id] || (id === 'voice' && !settings.preferred.voice && values.ai?.[p.id]) || {
      model: id === 'companion' ? p.companion_model || (p.kind === 'codex' ? 'gpt-5.6-luna' : p.model) : p.model,
      images: p.images, tools: p.tools, timeout: p.timeout,
    };
  }
  function updateFeature(id, p, key, value) {
    settings.feature_settings ||= {};
    settings.feature_settings[id] ||= {};
    settings.feature_settings[id][p.id] = {...featureValue(id, p), [key]: value};
    routingNotes();
    if (id === 'ai') modelRefreshers.get('voice')?.();
  }
  function selectedProvider(id) {
    const preferred = settings.preferred[id] || (id === 'voice' ? settings.preferred.ai : '');
    return settings.providers.find(p => p.id === preferred) || settings.providers.find(p => p.enabled);
  }
  function modelStatus(p, message) {
    for (const node of document.querySelectorAll('[data-model-status]')) if (node.dataset.modelStatus === p.id) node.textContent = message;
  }
  async function discoverModels(p) {
    if (busy) return;
    busy = true; lock(true); modelStatus(p, '正在获取模型…');
    const value = {...p}; delete value.has_key;
    try {
      const data = await api('models', value); catalogs.set(p.id, data);
      for (const refresh of modelRefreshers.values()) refresh();
      modelStatus(p, data.detail);
    } catch (error) { modelStatus(p, error.message); }
    finally { busy = false; lock(false); }
  }
  function modelActions(parent, p) {
    const actions = el('div', '', 'ba-ai-model-actions');
    const discover = button(actions, '获取可用模型', () => discoverModels(p)); discover.dataset.models = p.id;
    const note = el('p', catalogs.get(p.id)?.detail || '', 'ba-ai-model-status');
    note.dataset.modelStatus = p.id; note.setAttribute('role', 'status');
    actions.append(note); parent.append(actions);
  }
  const featureDescriptions = {
    ai: '阅读时提问、解释选中文字或图片。',
    discussion: '讨论板中的 AI 回复、上下文查找和可视化作品。',
    grade: '批改习题、回复批改结果，以及后续复核。',
    lecture: '阅读本节内容，生成适合听讲的讲稿。',
    voice: '唤醒祥子后，由这里选择的 AI 回答语音问题。',
  };
  function routingNotes() {
    for (const node of document.querySelectorAll('[data-ba-ai-route-note]')) {
      const id = node.dataset.baAiRouteNote;
      const preferred = settings.preferred[id] || (id === 'voice' ? settings.preferred.ai : '');
      const selected = settings.providers.find(p => p.id === preferred);
      const provider = selected?.enabled ? selected : settings.providers.find(p => p.enabled);
      const model = provider && featureValue(id, provider).model;
      node.textContent = (selected && !selected.enabled ? '所选供应商已停用；暂按默认顺序。' : '') +
        (provider ? provider.kind === 'openai' && !model ? '请为此功能选择模型；未配置的兼容 API 会跳过。' : '优先使用：' + (provider.name || '未命名服务') + (model ? ' · ' + model : '') : '请先启用一个 AI 供应商。');
    }
  }
  function routing() {
    modelRefreshers.clear();
    $('preferences').replaceChildren();
    for (const slot of document.querySelectorAll('[data-ba-ai-feature]')) slot.replaceChildren();
    for (const [id, name] of Object.entries(features)) {
      const slot = Array.from(document.querySelectorAll('[data-ba-ai-feature]')).find(n => n.dataset.baAiFeature === id);
      const card = el('div', '', 'ba-ai-feature'); card.dataset.feature = id;
      if (!slot) {
        card.append(el('h3', name));
        if (featureDescriptions[id]) card.append(el('p', featureDescriptions[id], 'ba-ai-feature-description'));
      }
      const label = el('label', 'AI 供应商'), select = document.createElement('select');
      select.id = 'ba-ai-feature-provider-' + id; select.dataset.featureProvider = id;
      label.htmlFor = select.id;
      select.setAttribute('aria-label', name + ' · AI 供应商');
      select.add(new Option(id === 'voice' ? '跟随 AI 讲解' : '跟随默认顺序', ''));
      for (const p of settings.providers) {
        if (!p.enabled && settings.preferred[id] !== p.id) continue;
        const option = new Option((p.name || '未命名服务') + (p.enabled ? '' : '（已停用）'), p.id);
        option.disabled = !p.enabled; select.add(option);
      }
      select.value = settings.preferred[id] || '';
      select.onchange = () => { if (busy) return; settings.preferred[id] = select.value; routing(); changed(); };
      const note = el('small'); note.dataset.baAiRouteNote = id;
      label.append(select); card.append(label, note); (slot || $('preferences')).append(card);
      const p = selectedProvider(id);
      if (p) {
        const fields = el('div', '', 'ba-ai-feature-fields');
        const refreshModel = modelField(fields, p, id, p.kind === 'codex' ? '使用 Codex 配置' : '请选择或填写模型 ID');
        modelActions(fields, p);
        const advanced = el('details', '', 'ba-ai-feature-advanced'); advanced.append(el('summary', '能力与超时'));
        const config = featureValue(id, p);
        const capabilities = {};
        if (p.kind === 'openai') {
          capabilities.images = field(advanced, '模型支持图片输入', config.images, value => updateFeature(id, p, 'images', value), 'checkbox');
          capabilities.tools = field(advanced, '模型支持工具调用', config.tools, value => updateFeature(id, p, 'tools', value), 'checkbox');
        }
        const timeout = field(advanced, p.kind === 'codex' ? '连接与请求确认上限（秒）' : '响应等待上限（秒）', config.timeout, value => updateFeature(id, p, 'timeout', Number(value)), 'number');
        timeout.min = 10; timeout.max = 180;
        modelRefreshers.set(id, () => {
          refreshModel(); const current = featureValue(id, p); timeout.value = current.timeout;
          for (const [key, input] of Object.entries(capabilities)) input.checked = current[key];
        });
        fields.append(advanced); card.append(fields);
      }
    }
    routingNotes();
  }
  function render() {
    $('providers').replaceChildren(); $('fallback').checked = settings.fallback;
    settings.providers.forEach((p, index) => {
      const card = el('section', '', 'ba-ai-provider'), head = el('div', '', 'ba-ai-provider-head');
      head.append(el('strong', `${index + 1}. ${p.name}`), el('small', p.kind === 'codex' ? 'Codex app-server' : 'Chat Completions'));
      card.append(head);
      const controls = el('div', '', 'ba-ai-provider-actions');
      field(controls, '启用', p.enabled, value => { p.enabled = value; routing(); }, 'checkbox');
      const move = offset => { const other = settings.providers[index + offset]; settings.providers[index + offset] = p; settings.providers[index] = other; changed(); render(); };
      button(controls, '上移', () => move(-1), index === 0);
      button(controls, '下移', () => move(1), index === settings.providers.length - 1);
      if (p.kind !== 'codex') button(controls, '删除', () => {
        settings.providers.splice(index, 1);
        for (const id of Object.keys(settings.preferred)) if (settings.preferred[id] === p.id) settings.preferred[id] = '';
        for (const choices of Object.values(settings.feature_settings || {})) delete choices[p.id];
        changed(); render();
      });
      card.append(controls);
      const fields = el('div', '', 'ba-ai-fields');
      const invalidateModels = () => {
        catalogs.delete(p.id); for (const refresh of modelRefreshers.values()) refresh();
        modelStatus(p, '连接配置已改变，请重新获取可用模型。');
      };
      field(fields, '服务名称', p.name, value => { p.name = value; routing(); });
      if (p.kind === 'openai') {
        field(fields, 'Base URL（含 /v1 等路径前缀）', p.base_url, value => { p.base_url = value; invalidateModels(); }, 'url', 'https://api.example.com/v1');
        field(fields, 'API Key', p.api_key, value => { p.api_key = value; invalidateModels(); }, 'password', p.has_key ? '已保存 · 留空保持原密钥' : '本地服务无需密钥时可留空');
        field(fields, '清除已保存的密钥', p.clear_key, value => { p.clear_key = value; invalidateModels(); }, 'checkbox');
      }
      modelActions(fields, p);
      card.append(fields);
      const test = button(card, '测试连接', async () => {
        if (busy || dirty) return;
        busy = true; lock(true); test.disabled = true; status('正在测试 ' + p.name + '…');
        try { const data = await api('providers/' + encodeURIComponent(p.id) + '/test', {}); status(data.detail); }
        catch (error) { status(error.message); }
        finally { busy = false; lock(false); test.disabled = dirty; }
      }, dirty); test.dataset.test = p.id;
      $('providers').append(card);
    });
    routing(); lock(busy);
  }
  async function load() {
    if (busy || draftSaving) return;
    clearTimeout(draftTimer);
    busy = true; lock(true); status('正在读取 AI 服务配置…');
    try {
      const data = await api('settings'); settings = data.draft?.settings || data.settings; features = data.features;
      dirty = !!data.draft; draftRevision = data.draft?.draft_revision || 0; editVersion = storedVersion = 0; catalogs.clear();
      render(); status(dirty ? '已恢复自动保存的草稿；密钥已保留且不回显，应用后对新请求生效。' : '当前配置已应用。修改会自动保存草稿；API 密钥保存在服务器，页面不会回读。');
    } catch (error) { status(error.message); }
    finally { busy = false; lock(!settings); }
  }
  $('settings').addEventListener('toggle', () => { if ($('settings').open && !settings) void load(); });
  $('reload').onclick = () => {
    if (busy || draftSaving) return;
    if (editVersion > storedVersion && !window.confirm('本页还有未同步的修改。重新读取会放弃这些修改，是否继续？')) return;
    void load();
  };
  $('add').onclick = () => {
    if (busy) return;
    if (!settings || settings.providers.length >= 12) { status('最多配置 12 个服务。'); return; }
    const id = 'api-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
    settings.providers.push({id, kind: 'openai', name: '兼容 API', enabled: true, base_url: '', model: '', companion_model: '', api_key: '', images: true, tools: true, timeout: 60});
    changed(); render();
  };
  $('fallback').onchange = () => { settings.fallback = $('fallback').checked; changed(); };
  async function apply() {
    if (busy || !settings) return;
    busy = true; lock(true);
    clearTimeout(draftTimer);
    try {
      await persistDraft();
      const data = await api('settings', payload()); settings = data.settings; features = data.features; dirty = false;
      draftRevision = editVersion = storedVersion = 0; render();
      status('AI 设置已保存并应用，将用于下一次请求。可点击测试连接。');
      document.dispatchEvent(new CustomEvent('book-assistant:ai-settings-changed'));
    } catch (error) { status(error.message); }
    finally { busy = false; lock(false); }
  }
  $('save').onclick = apply;
  for (const node of document.querySelectorAll('[data-ba-ai-apply]')) node.onclick = apply;
  void load();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void persistDraft().catch(() => {}); });
  addEventListener('pagehide', () => { void persistDraft().catch(() => {}); });
  addEventListener('beforeunload', event => {
    if (editVersion > storedVersion) { void persistDraft().catch(() => {}); event.preventDefault(); event.returnValue = ''; }
  });
})();
