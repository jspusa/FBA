(function initSmartHandoff(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FBASmartHandoff = api;
})(typeof globalThis === 'object' ? globalThis : this, function createSmartHandoff() {
  'use strict';
  const keys = Object.freeze({
    incoming: 'fba-workspace:smart-inbound:v1',
    active: 'fba-workspace:smart-active:v1',
    context: 'fba-workspace:smart-context:v1',
    notification: 'fba-workspace:smart-notification:v1',
    exported: 'fba-workspace:smart-export:v1',
  });
  const header = 'SKU\t入庫計畫\t入庫包數\tEXPIRE';
  const clean = value => String(value ?? '').replace(/\r/g, '').trim();
  const positive = value => Number.isSafeInteger(value) && value > 0;
  const read = (storage, key) => { try { return JSON.parse(storage.getItem(key) || 'null'); } catch { return null; } };
  const samePart = (a, b) => Boolean(a && b && a.batchId === b.batchId && a.planId === b.planId && a.part === b.part && a.parts === b.parts);
  const receiptKey = item => `${keys.exported}:${item.planId}:${item.part}`;

  function validate(payload, batchId) {
    if (!payload || !batchId || payload.batchId !== batchId || typeof payload.planId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,128}$/.test(payload.planId) || !positive(payload.part)
      || !positive(payload.parts) || payload.part > payload.parts || !Number.isFinite(payload.updatedAt)
      || payload.updatedAt <= 0 || typeof payload.value !== 'string') throw new Error('智慧分批資料不屬於目前批次，請返回智慧區重新帶入。');
    const value = clean(payload.value), lines = value.split('\n');
    if (lines[0] !== header || lines.length < 2 || lines.slice(1).some(line => {
      const cells = line.split('\t');
      return cells.length !== 4 || !cells[0].trim() || !cells[3].trim()
        || !/^\d+$/.test(cells[1]) || !positive(Number(cells[1]))
        || !/^\d+$/.test(cells[2]) || !positive(Number(cells[2]));
    })) throw new Error('智慧分批資料不完整，請返回智慧區重新帶入。');
    return {...payload, value};
  }

  function notificationState(storage, batchId) {
    const context = read(storage, keys.context);
    if (!context || !batchId || context.batchId !== batchId) return {smart: false};
    const output = read(storage, keys.notification);
    const receipt = read(storage, receiptKey(context));
    const ready = context.status === 'exported' && samePart(context, output) && samePart(context, receipt)
      && output.token === context.token && output.signature === context.signature
      && output.sourceValue === context.sourceValue && typeof output.value === 'string';
    return {smart: true, ready, context, value: ready ? output.value : '',
      version: ready ? `${output.token}:${output.updatedAt}` : `${context.token}:${context.status}`,
      message: ready ? `智慧第 ${context.part}／${context.parts} 批：通知包數採用本次已輸出的 FBA 模板。`
        : `智慧第 ${context.part}／${context.parts} 批尚未完成目前資料的 FBA 模板輸出；請回入庫計畫重新核對並下載。`};
  }

  function createController(local, session, getBatchId, now = () => Date.now()) {
    function stored() {
      const context = read(local, keys.context);
      return context?.batchId === getBatchId() ? context : null;
    }
    function current() {
      const active = read(session, keys.active), context = stored();
      return active?.batchId === getBatchId() && samePart(active, context) && active.token === context.token
        && active.revision === context.revision ? context : null;
    }
    function writeContext(context) {
      local.setItem(keys.context, JSON.stringify(context));
      session.setItem(keys.active, JSON.stringify(context));
    }
    function resume(value) {
      const context = stored();
      if (!context || context.sourceValue !== clean(value)) return null;
      session.setItem(keys.active, JSON.stringify(context));
      return context;
    }
    function pending() {
      const payload = read(session, keys.incoming);
      return payload ? validate(payload, getBatchId()) : null;
    }
    function needsConfirmation(value, payload) {
      if (!clean(value) || clean(value) === clean(payload.value)) return false;
      const state = notificationState(local, getBatchId());
      return !(state.ready && state.context.sourceValue === clean(value));
    }
    function begin(payload, expected = stored()) {
      payload = validate(payload, getBatchId());
      const previous = stored();
      if (previous?.token !== expected?.token || previous?.revision !== expected?.revision) throw new Error('另一個分頁已更新智慧資料，未取代最新輸出；請返回智慧區重新選擇。');
      if (samePart(previous, payload) && previous.sourceValue === payload.value) {
        resume(payload.value);
        session.removeItem(keys.incoming);
        return {context: previous, resumed: true};
      }
      const context = {...payload, sourceValue: payload.value, token: `${now()}-${Math.random().toString(36).slice(2)}`,
        status: 'pending', signature: '', revision: 0, updatedAt: now()};
      writeContext(context);
      local.removeItem(keys.notification);
      local.removeItem(receiptKey(context));
      if (samePart(read(local, keys.exported), context)) local.removeItem(keys.exported);
      session.removeItem(keys.incoming);
      local.removeItem('fba-workspace:flash-restock');
      local.removeItem('fba-workspace:flash-mode');
      return {context, resumed: false};
    }
    function invalidate(reason = '資料已變更') {
      const context = current();
      if (!context) return;
      local.removeItem(receiptKey(context));
      if (samePart(read(local, keys.exported), context)) local.removeItem(keys.exported);
      if (samePart(read(local, keys.notification), context)) local.removeItem(keys.notification);
      writeContext({...context, status: 'pending', reason, revision: (context.revision || 0) + 1, updatedAt: now()});
    }
    function observe(value, signature, ready) {
      let context = current();
      if (!context) return;
      const sourceValue = clean(value);
      // The plan owns this exact SKU/carton/expiry list. Editing it is a new
      // ordinary plan, never a revision that can claim this smart part's receipt.
      if (sourceValue !== context.value) {
        invalidate('智慧清單已變更，請切換一般入庫或返回智慧區重新規劃');
        return;
      }
      if (context.status === 'exported' && (!ready || context.sourceValue !== sourceValue || context.signature !== signature)) {
        invalidate('入庫內容、採用包數或複查狀態已變更');
        context = current();
      }
      if (context.sourceValue !== sourceValue || context.signature !== signature) {
        writeContext({...context, sourceValue, signature, revision: (context.revision || 0) + 1, updatedAt: now()});
      }
    }
    function capture(value, signature, ready) {
      const context = current();
      if (!context) throw new Error('智慧分批尚未帶入或已被其他分批取代，請返回智慧區。');
      if (!ready || clean(value) !== context.value || clean(value) !== context.sourceValue || signature !== context.signature) throw new Error('智慧清單已變更，請切換一般入庫或返回智慧區重新規劃。');
      return {...context};
    }
    function assertUnchanged(ticket, value, signature, ready) {
      const context = current();
      if (!context || !samePart(ticket, context) || ticket.token !== context.token || ticket.revision !== context.revision || !ready
        || ticket.sourceValue !== clean(value) || ticket.signature !== signature) throw new Error('產生檔案期間入庫資料已變更，請重新核對後下載。');
    }
    function complete(ticket, rows, value, signature, ready) {
      assertUnchanged(ticket, value, signature, ready);
      if (!Array.isArray(rows) || !rows.length || rows.some(row => !row.sku || !positive(row.ctn) || !positive(row.quantity) || !row.expire)) throw new Error('已核對的通知資料不完整。');
      const updatedAt = now(), outputValue = [header, ...rows.map(row => [row.sku, row.ctn, row.quantity, row.expire].join('\t'))].join('\n');
      const revision = ticket.revision + 1;
      const output = {...ticket, rows, value: outputValue, revision, updatedAt};
      const nextContext = {...ticket, status: 'exported', revision, updatedAt};
      const receipt = {batchId: ticket.batchId, planId: ticket.planId, part: ticket.part, parts: ticket.parts, updatedAt};
      const entries = [[keys.notification, output], [keys.context, nextContext],
        [receiptKey(ticket), receipt], [keys.exported, receipt]];
      const prior = entries.map(([key]) => local.getItem(key));
      const priorActive = session.getItem(keys.active);
      try {
        for (const [key, item] of entries) local.setItem(key, JSON.stringify(item));
        session.setItem(keys.active, JSON.stringify(nextContext));
      }
      catch (error) {
        entries.forEach(([key], index) => { try { if (prior[index] === null) local.removeItem(key); else local.setItem(key, prior[index]); } catch {} });
        try { if (priorActive === null) session.removeItem(keys.active); else session.setItem(keys.active, priorActive); } catch {}
        throw new Error('模板已產生，但智慧區進度無法儲存；請檢查瀏覽器儲存空間。');
      }
      return receipt;
    }
    function leave(expected = current()) {
      const context = stored();
      if (context && (!expected || expected.token !== context.token || expected.revision !== context.revision)) return false;
      session.removeItem(keys.active);
      if (context) {
        local.removeItem(keys.context);
        local.removeItem(keys.notification);
      }
      return true;
    }
    return {pending, stored, current, resume, begin, needsConfirmation, invalidate, observe, capture, assertUnchanged, complete, leave};
  }
  return {keys, header, clean, read, samePart, receiptKey, validate, notificationState, createController};
});
