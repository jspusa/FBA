(() => {
  const PAGE = location.pathname.split('/').pop() || 'index.html';
  const FORM_KEY = `fba-workspace:form:${PAGE}`;
  const SHARED_INBOUND_KEY = 'fba-workspace:inbound-data';
  const LATEST_INBOUND_KEY = 'fba-workspace:inbound-latest:v1';
  const SORTER_SUMMARY_KEY = 'fba-workspace:sorter-summary';
  const SORTER_HANDOFF_KEY = 'fba-workspace:sorter-handoff';
  const SORTER_EXPORT_KEY = 'fba-workspace:sorter-export';
  const BATCH_META_KEY = 'fba-workspace:batch-meta';
  const CLEAR_KEY = 'fba-workspace:clear-at';
  const VALUE_MODE_KEY = 'fba-workspace:value-mode';
  const BUSINESS_REPORT_KEY = 'fba-workspace:business-report';
  const SORTER_DB = 'fba-workspace';
  const RESTOCK_DB = 'fba-restock-files';
  const RESTOCK_STORE = 'files';
  const FORM_STATE_DB = 'fba-workspace-state';
  const FORM_STATE_STORE = 'forms';
  const LINKED_CLEAR_PAGES = ['inbound-plan.html', 'email.html'];
  let isClearing = false;
  let isRestoring = true;
  let latestFormUpdate = 0;
  window.FBAWorkspaceIsClearing = false;
  const beginClearing = () => {
    isClearing = true;
    window.FBAWorkspaceIsClearing = true;
  };

  const makeId = () => globalThis.crypto?.randomUUID?.()
    || `batch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const readJson = (key, fallback = null) => {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
    catch { return fallback; }
  };
  const validIsoDate = value => {
    const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return '';
    const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    return month >= 1 && month <= 12 && day >= 1 && day <= 31
      && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? `${match[1]}-${match[2]}-${match[3]}` : '';
  };
  const ensureBatchMeta = () => {
    const existing = readJson(BATCH_META_KEY);
    if (existing?.id) return existing;
    const meta = { id: makeId(), createdAt: Date.now(), updatedAt: Date.now() };
    localStorage.setItem(BATCH_META_KEY, JSON.stringify(meta));
    return meta;
  };
  const batchMeta = ensureBatchMeta();

  const openRestockDb = () => new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('瀏覽器不支援檔案暫存'));
    const request = indexedDB.open(RESTOCK_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RESTOCK_STORE)) db.createObjectStore(RESTOCK_STORE, { keyPath: 'kind' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const restockRequest = async (mode, action) => {
    const db = await openRestockDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(RESTOCK_STORE, mode);
        const store = tx.objectStore(RESTOCK_STORE);
        const request = action(store);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  };
  const openFormStateDb = () => new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('瀏覽器不支援表單暫存'));
    const request = indexedDB.open(FORM_STATE_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(FORM_STATE_STORE)) db.createObjectStore(FORM_STATE_STORE, { keyPath: 'page' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const formStateRequest = async (mode, action) => {
    const db = await openFormStateDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(FORM_STATE_STORE, mode);
        const store = tx.objectStore(FORM_STATE_STORE);
        const request = action(store);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  };
  window.FBAWorkspaceFiles = {
    async save(kind, file) {
      if (!file || !['helium', 'inventory', 'business'].includes(kind)) return;
      await restockRequest('readwrite', store => store.put({
        kind, batchId: batchMeta.id, name: file.name, type: file.type,
        lastModified: file.lastModified, blob: file
      }));
    },
    async remove(kind) { await restockRequest('readwrite', store => store.delete(kind)); },
    async loadAll() {
      const records = await restockRequest('readonly', store => store.getAll()).catch(() => []);
      return records.reduce((result, record) => {
        if (record.batchId === batchMeta.id && record.blob) {
          result[record.kind] = new File([record.blob], record.name, { type: record.type, lastModified: record.lastModified });
        }
        return result;
      }, {});
    }
  };

  const modeCookieEnabled = () => document.cookie.split(';').some(item => item.trim() === 'fba_value_mode=open');
  const valueModeEnabled = () => localStorage.getItem(VALUE_MODE_KEY) === 'open'
    || sessionStorage.getItem(VALUE_MODE_KEY) === 'open'
    || modeCookieEnabled();
  const persistValueMode = enabled => {
    if (enabled) {
      localStorage.setItem(VALUE_MODE_KEY, 'open');
      sessionStorage.setItem(VALUE_MODE_KEY, 'open');
      document.cookie = 'fba_value_mode=open; Path=/; SameSite=Lax';
    } else {
      localStorage.removeItem(VALUE_MODE_KEY);
      sessionStorage.removeItem(VALUE_MODE_KEY);
      document.cookie = 'fba_value_mode=; Max-Age=0; Path=/; SameSite=Lax';
    }
  };
  localStorage.removeItem('fba-workspace:bro-mode');
  const flashModeEnabled = () => {
    const flash = readJson('fba-workspace:flash-mode');
    return Boolean(flash && (!flash.batchId || flash.batchId === batchMeta.id));
  };
  const closeFlashMode = () => {
    localStorage.removeItem('fba-workspace:flash-mode');
    ensureVersionBadge();
    window.dispatchEvent(new CustomEvent('fba-flash-mode-changed', { detail: { enabled: false } }));
  };
  const nightModeEnabled = valueModeEnabled;
  const notifyValueMode = () => window.dispatchEvent(new CustomEvent('fba-value-mode-changed', { detail: { enabled: valueModeEnabled() } }));
  const playValueTransition = (opening, label = '') => {
    document.body.classList.toggle('fba-night', nightModeEnabled());
    document.body.classList.remove('fba-value-shake');
    void document.body.offsetWidth;
    document.body.classList.add('fba-value-shake');
    let overlay = document.getElementById('fbaDoorTransition');
    if (overlay) overlay.remove();
    overlay = document.createElement('div'); overlay.id = 'fbaDoorTransition'; overlay.className = `fba-door-transition ${opening ? 'opening' : 'closing'}`;
    overlay.innerHTML = `<div class="fba-door left"><span></span></div><div class="fba-secret-mark">${label || (opening ? '芝麻開門' : '芝麻關門')}</div><div class="fba-door right"><span></span></div>`;
    document.body.appendChild(overlay);
    if (navigator.vibrate) navigator.vibrate(opening ? [90, 45, 150, 45, 90] : [150, 55, 100]);
    setTimeout(() => { overlay.remove(); document.body.classList.remove('fba-value-shake'); }, 1350);
  };
  window.FBAValueMode = {
    isEnabled: valueModeEnabled,
    setEnabled(enabled) {
      const changed = valueModeEnabled() !== Boolean(enabled);
      persistValueMode(Boolean(enabled));
      if (!enabled) {
        closeFlashMode();
      }
      if (changed) playValueTransition(Boolean(enabled));
      else document.body.classList.toggle('fba-night', nightModeEnabled());
      notifyValueMode();
    },
    getBusinessReport() {
      const report = readJson(BUSINESS_REPORT_KEY);
      return report?.batchId === batchMeta.id ? report : null;
    },
    saveBusinessReport(items, fileName = '') {
      localStorage.setItem(BUSINESS_REPORT_KEY, JSON.stringify({ batchId: batchMeta.id, items, fileName, updatedAt: Date.now() }));
    },
    clearBusinessReport() { localStorage.removeItem(BUSINESS_REPORT_KEY); }
  };
  window.FBAFlashMode = { isEnabled: flashModeEnabled };
  localStorage.removeItem('fba-restock-reservation-ledger:v1');
  localStorage.removeItem('fba-workspace:inventory-snapshot');

  const fieldKey = el => el.id
    || (el.dataset.persistKey ? `data:${el.dataset.persistKey}` : '')
    || (el.dataset.cc ? `cc:${el.dataset.cc}` : '');
  const fields = () => [...document.querySelectorAll('input:not([type="file"]), textarea, select')]
    .filter(el => fieldKey(el) && !el.matches('[data-no-persist]'));
  const read = el => (el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value;
  const write = (el, value) => {
    if (el.type === 'checkbox' || el.type === 'radio') el.checked = Boolean(value);
    else el.value = value ?? '';
  };
  const save = () => {
    if (isClearing || isRestoring) return;
    const state = {};
    fields().forEach(el => { state[fieldKey(el)] = read(el); });
    const payload = { page: PAGE, batchId: batchMeta.id, state, updatedAt: Date.now() };
    latestFormUpdate = payload.updatedAt;
    localStorage.setItem(FORM_KEY, JSON.stringify(payload));
    void formStateRequest('readwrite', store => store.put(payload)).catch(() => {});
    const inbound = document.getElementById('pasteInput');
    if (inbound) {
      const inboundPayload = { batchId: batchMeta.id, value: inbound.value, updatedAt: Date.now() };
      const serializedInbound = JSON.stringify(inboundPayload);
      localStorage.setItem(SHARED_INBOUND_KEY, serializedInbound);
      localStorage.setItem(LATEST_INBOUND_KEY, serializedInbound);
      sessionStorage.setItem(LATEST_INBOUND_KEY, serializedInbound);
    }
    batchMeta.updatedAt = Date.now();
    localStorage.setItem(BATCH_META_KEY, JSON.stringify(batchMeta));
  };
  const latestInboundPayload = () => {
    const candidates = [];
    const latest = readJson(LATEST_INBOUND_KEY);
    if (typeof latest?.value === 'string' && latest.value.trim()) {
      candidates.push(latest);
    }
    let sessionLatest = null;
    try { sessionLatest = JSON.parse(sessionStorage.getItem(LATEST_INBOUND_KEY) || 'null'); } catch {}
    if (typeof sessionLatest?.value === 'string' && sessionLatest.value.trim()) {
      candidates.push(sessionLatest);
    }
    const shared = readJson(SHARED_INBOUND_KEY);
    if (typeof shared?.value === 'string' && shared.value.trim()) {
      candidates.push(shared);
    }
    const draft = readJson('fba-workspace:inbound-draft:v1');
    if (typeof draft?.value === 'string' && draft.value.trim()) {
      candidates.push(draft);
    }
    const inboundForm = readJson('fba-workspace:form:inbound-plan.html');
    const inboundFormState = inboundForm?.state || inboundForm;
    if (typeof inboundFormState?.pasteInput === 'string' && inboundFormState.pasteInput.trim()) {
      candidates.push({
        batchId: batchMeta.id,
        value: inboundFormState.pasteInput,
        updatedAt: Number(inboundForm?.updatedAt) || 0
      });
    }
    const legacy = localStorage.getItem(SHARED_INBOUND_KEY) || '';
    if (legacy.trim() && !legacy.trim().startsWith('{')) {
      candidates.push({ batchId: batchMeta.id, value: legacy, updatedAt: 0 });
    }
    return candidates.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))[0] || null;
  };
  const applySharedInboundToEmail = () => {
    const emailData = document.getElementById('emailData');
    if (!emailData) return false;
    const smart = window.FBASmartHandoff?.notificationState(localStorage, batchMeta.id);
    const smartNotice = document.getElementById('smartEmailNotice');
    if (smartNotice) { smartNotice.hidden = !smart?.smart; smartNotice.textContent = smart?.message || ''; }
    emailData.readOnly = Boolean(smart?.smart);
    if (smart?.smart) {
      if (emailData.value !== smart.value || emailData.dataset.smartVersion !== smart.version) {
        emailData.value = smart.value;
        emailData.dataset.smartVersion = smart.version;
        emailData.dispatchEvent(new CustomEvent('fba-inbound-applied', {bubbles: true, detail: {smart: true}}));
      }
      return true;
    }
    delete emailData.dataset.smartVersion;
    const inbound = latestInboundPayload();
    if (!inbound?.value?.trim()) return false;
    const appliedAt = Number(emailData.dataset.inboundUpdatedAt || 0);
    if (emailData.value !== inbound.value || appliedAt < Number(inbound.updatedAt || 0)) {
      emailData.value = inbound.value;
      emailData.dataset.inboundUpdatedAt = String(Number(inbound.updatedAt || Date.now()));
      emailData.dispatchEvent(new CustomEvent('fba-inbound-applied', {
        bubbles: true,
        detail: { updatedAt: Number(inbound.updatedAt || 0) }
      }));
    }
    return true;
  };
  const applySorterSummaryToEmail = () => {
    const emailData = document.getElementById('emailData');
    if (!emailData) return false;
    const candidates = [
      readJson(SORTER_SUMMARY_KEY),
      readJson(SORTER_HANDOFF_KEY),
      (() => { try { return JSON.parse(sessionStorage.getItem(SORTER_HANDOFF_KEY) || 'null'); } catch { return null; } })()
    ].filter(item => item?.batchId === batchMeta.id);
    const summary = candidates.sort((a, b) => Number(b.exportedAt || b.updatedAt || 0) - Number(a.exportedAt || a.updatedAt || 0))[0];
    if (summary?.batchId !== batchMeta.id) return false;
    const pickupDate = document.getElementById('pickupDate');
    const truckCount = document.getElementById('truckCount');
    const normalizedPickupDate = validIsoDate(summary.pickupDate);
    const hasPickupDate = Boolean(normalizedPickupDate);
    const hasTruckCount = Number.isInteger(summary.truckCount) && summary.truckCount > 0;
    if (hasPickupDate && pickupDate) {
      pickupDate.value = normalizedPickupDate;
    }
    if (hasTruckCount && truckCount) {
      truckCount.value = summary.truckCount;
    }
    const source = document.getElementById('workspaceSource');
    if (source && (hasPickupDate || hasTruckCount)) {
      const time = summary.updatedAt ? new Date(summary.updatedAt).toLocaleString('zh-TW', { hour12: false }) : '時間不明';
      const ids = Array.isArray(summary.shipmentIds) && summary.shipmentIds.length ? ` · ${summary.shipmentIds.join('、')}` : '';
      source.className = 'workspace-source ok';
      source.textContent = `已帶入本批次 FBA 整理摘要：${hasPickupDate ? normalizedPickupDate : '日期待確認'} · ${hasTruckCount ? `${summary.truckCount} 車` : '車數待確認'}${ids} · 更新 ${time}`;
    }
    return hasPickupDate || hasTruckCount;
  };
  const clearCurrentPage = () => {
    fields().forEach(el => {
      if (!el.matches('[data-preserve-on-new-batch]')) write(el, el.type === 'checkbox' || el.type === 'radio' ? false : '');
    });
    document.querySelectorAll('input[type="file"]').forEach(el => { el.value = ''; });
  };
  const deleteSorterDatabase = () => new Promise(resolve => {
    if (!globalThis.indexedDB) return resolve();
    const request = indexedDB.deleteDatabase(SORTER_DB);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  const deleteRestockDatabase = () => new Promise(resolve => {
    if (!globalThis.indexedDB) return resolve();
    const request = indexedDB.deleteDatabase(RESTOCK_DB);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  const deleteFormStateDatabase = () => new Promise(resolve => {
    if (!globalThis.indexedDB) return resolve();
    const request = indexedDB.deleteDatabase(FORM_STATE_DB);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
  const reloadAfterClear = () => { beginClearing(); clearCurrentPage(); location.reload(); };
  const requestWorkspaceConfirmation = ({ title, message, confirmLabel }) => new Promise(resolve => {
    document.querySelector('.fba-confirm-backdrop')?.remove();
    const backdrop = document.createElement('div');
    backdrop.className = 'fba-confirm-backdrop';
    backdrop.innerHTML = `
      <section class="fba-confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="fbaConfirmTitle" aria-describedby="fbaConfirmMessage">
        <div class="fba-confirm-icon" aria-hidden="true">!</div>
        <h2 id="fbaConfirmTitle"></h2>
        <p id="fbaConfirmMessage"></p>
        <div class="fba-confirm-actions">
          <button type="button" class="fba-confirm-cancel">取消</button>
          <button type="button" class="fba-confirm-accept"></button>
        </div>
      </section>`;
    const titleElement = backdrop.querySelector('#fbaConfirmTitle');
    const messageElement = backdrop.querySelector('#fbaConfirmMessage');
    const cancelButton = backdrop.querySelector('.fba-confirm-cancel');
    const acceptButton = backdrop.querySelector('.fba-confirm-accept');
    titleElement.textContent = title;
    messageElement.textContent = message;
    acceptButton.textContent = confirmLabel;
    const settle = confirmed => {
      document.removeEventListener('keydown', onKeydown);
      backdrop.remove();
      resolve(confirmed);
    };
    const onKeydown = event => {
      if (event.key === 'Escape') settle(false);
    };
    cancelButton.addEventListener('click', () => settle(false));
    acceptButton.addEventListener('click', () => settle(true));
    backdrop.addEventListener('click', event => {
      if (event.target === backdrop) settle(false);
    });
    document.addEventListener('keydown', onKeydown);
    document.body.appendChild(backdrop);
    requestAnimationFrame(() => acceptButton.focus());
  });
  const startNewBatch = async () => {
    const confirmed = await requestWorkspaceConfirmation({
      title: '開始新批次？',
      message: '目前批次的入庫資料、確認狀態、FBA 檔案與分析結果都會清除，且無法復原。',
      confirmLabel: '開始新批次'
    });
    if (!confirmed) return;
    beginClearing();
    Object.keys(localStorage).filter(key => key.startsWith('fba-workspace:')).forEach(key => localStorage.removeItem(key));
    sessionStorage.removeItem('fba-workspace:smart-inbound:v1');
    sessionStorage.removeItem('fba-workspace:smart-active:v1');
    sessionStorage.removeItem(LATEST_INBOUND_KEY);
    await Promise.all([deleteSorterDatabase(), deleteRestockDatabase(), deleteFormStateDatabase()]);
    localStorage.setItem(CLEAR_KEY, String(Date.now()));
    reloadAfterClear();
  };
  const clearThisPage = async () => {
    const clearsLinkedPages = LINKED_CLEAR_PAGES.includes(PAGE);
    const message = clearsLinkedPages
      ? '確定要清除「入庫計畫」與「出貨通知」嗎？這兩頁的輸入與結果會一併清除，其他三頁會保留。'
      : '確定要清除此頁面嗎？只會清除目前頁面的輸入與結果，其他四頁會保留。';
    const confirmed = await requestWorkspaceConfirmation({
      title: clearsLinkedPages ? '清除入庫計畫與出貨通知？' : '清除此頁面？',
      message,
      confirmLabel: clearsLinkedPages ? '清除兩頁' : '清除此頁面'
    });
    if (!confirmed) return;
    beginClearing();
    const pagesToClear = clearsLinkedPages ? LINKED_CLEAR_PAGES : [PAGE];
    pagesToClear.forEach(page => localStorage.removeItem(`fba-workspace:form:${page}`));
    await Promise.all(pagesToClear.map(page => formStateRequest('readwrite', store => store.delete(page)).catch(() => {})));
    if (PAGE === 'index.html') {
      localStorage.removeItem(BUSINESS_REPORT_KEY);
      await deleteRestockDatabase();
    } else if (clearsLinkedPages) {
      if (window.FBASmartHandoff) {
        const api = window.FBASmartHandoff;
        const context = api.read(localStorage, api.keys.context);
        if (context?.batchId === batchMeta.id) {
          localStorage.removeItem(api.receiptKey(context));
          if (api.samePart(api.read(localStorage, api.keys.exported), context)) localStorage.removeItem(api.keys.exported);
        }
        const controller = api.createController(localStorage, sessionStorage, () => batchMeta.id);
        controller.invalidate('已清除入庫資料');
        controller.leave(controller.stored());
        sessionStorage.removeItem(window.FBASmartHandoff.keys.incoming);
      }
      localStorage.removeItem(SHARED_INBOUND_KEY);
      localStorage.removeItem(LATEST_INBOUND_KEY);
      sessionStorage.removeItem(LATEST_INBOUND_KEY);
      localStorage.removeItem('fba-workspace:inbound-draft:v1');
      localStorage.removeItem('fba-workspace:inbound-reviewed');
      localStorage.removeItem('fba-workspace:quantity-choices');
      localStorage.removeItem('fba-workspace:awd-inbound:v1');
      localStorage.removeItem('fba-workspace:packaging-assignments:v1');
      localStorage.removeItem('fba-workspace:inbound-row-identities:v1');
    } else if (PAGE === 'sorter.html') {
      localStorage.removeItem(SORTER_SUMMARY_KEY);
      localStorage.removeItem(SORTER_HANDOFF_KEY);
      sessionStorage.removeItem(SORTER_HANDOFF_KEY);
      localStorage.removeItem(SORTER_EXPORT_KEY);
      await deleteSorterDatabase();
    }
    location.reload();
  };
  const ensureResetButton = () => {
    let button = document.getElementById('clearWorkspaceBtn');
    if (!button) {
      const header = document.querySelector('.header-inner');
      if (!header) return null;
      button = document.createElement('button'); button.id = 'clearWorkspaceBtn'; button.className = 'clear-workspace'; button.type = 'button'; header.appendChild(button);
    }
    button.textContent = '開始新批次'; return button;
  };
  const ensurePageClearButton = resetButton => {
    if (!resetButton?.parentElement) return null;
    let actions = resetButton.closest('.workspace-header-actions');
    if (!actions) {
      actions = document.createElement('div'); actions.className = 'workspace-header-actions';
      resetButton.parentElement.insertBefore(actions, resetButton); actions.appendChild(resetButton);
    }
    let button = document.getElementById('clearPageBtn');
    if (!button) {
      button = document.createElement('button'); button.id = 'clearPageBtn'; button.className = 'clear-page'; button.type = 'button'; button.textContent = '清除此頁面'; actions.insertBefore(button, resetButton);
    }
    return button;
  };
  const ensureVersionBadge = () => {
    const title = document.querySelector('.brand-copy strong');
    if (!title) return;
    const flashEnabled = flashModeEnabled();
    const label = flashEnabled ? '光速補貨模式' : '補貨工作台';
    const textNode = [...title.childNodes].find(node => node.nodeType === Node.TEXT_NODE);
    if (textNode) textNode.nodeValue = label;
    else title.insertBefore(document.createTextNode(label), title.firstChild);
    const mark = document.querySelector('.brand-mark');
    if (mark) {
      mark.textContent = flashEnabled ? '⚡' : 'J';
      mark.classList.toggle('flash-active', flashEnabled);
      mark.setAttribute('aria-label', flashEnabled ? '光速補貨模式' : 'Jasper');
    }
    if (title.querySelector('.fba-version')) return;
    const badge = document.createElement('small'); badge.className = 'fba-version'; badge.textContent = 'V15.5'; title.appendChild(badge);
  };
  const style = document.createElement('style');
  style.textContent = `
    .app-header{padding:0!important;margin:0!important}
    .app-header .header-inner{display:flex!important;width:100%!important;max-width:1240px!important;min-height:64px!important;padding:12px 28px!important;margin:0 auto!important;box-sizing:border-box!important;align-items:center!important;justify-content:space-between!important;gap:20px!important}
    .app-header .brand{height:40px!important;display:flex!important;align-items:center!important}.app-header .brand-mark{width:34px!important;height:34px!important;flex:0 0 34px!important}.app-header .brand-mark.flash-active{background:linear-gradient(145deg,#ffb21a,#f97316)!important;color:#1f1200!important;font-size:19px!important;box-shadow:0 7px 20px rgba(249,115,22,.38)!important}.app-header .brand-copy strong{display:flex!important;align-items:center!important;gap:7px!important;min-height:18px!important}.fba-version{display:inline-flex!important;align-items:center!important;margin:0!important;padding:2px 6px;border-radius:999px;background:#e8eef9;color:#1d4ed8;font-size:9px!important;font-weight:850;line-height:1.25;letter-spacing:.02em}
    .app-header .top-tabs{min-height:38px!important;align-items:center!important}.app-header .workspace-header-actions{min-height:40px!important}.app-header .clear-page,.app-header .clear-workspace{min-height:34px!important;display:inline-flex!important;align-items:center!important;justify-content:center!important}
    .clear-workspace{appearance:none;border:1px solid rgba(36,138,61,.2);cursor:pointer;flex:0 0 auto;padding:8px 12px;border-radius:10px;background:#e8f7ed;color:#176b2c;font-size:12px;font-weight:700;transition:.18s ease;white-space:nowrap}
    .clear-workspace:hover{background:#d9f1e1;transform:translateY(-1px)}
    .workspace-header-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;min-width:max-content}
    .clear-page{appearance:none;border:1px solid rgba(0,0,0,.09);cursor:pointer;flex:0 0 auto;padding:8px 12px;border-radius:10px;background:rgba(255,255,255,.82);color:#52525b;font-size:12px;font-weight:700;transition:.18s ease;white-space:nowrap}
    .clear-page:hover{background:#fff;transform:translateY(-1px);box-shadow:0 7px 18px rgba(0,0,0,.08)}
    .fba-confirm-backdrop{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;padding:24px;background:rgba(15,23,42,.56);backdrop-filter:blur(8px)}
    .fba-confirm-dialog{width:min(440px,100%);box-sizing:border-box;padding:26px;border:1px solid rgba(255,255,255,.6);border-radius:24px;background:#fff;color:#1d1d1f;box-shadow:0 28px 80px rgba(15,23,42,.32);text-align:center}
    .fba-confirm-icon{display:grid;place-items:center;width:46px;height:46px;margin:0 auto 14px;border-radius:50%;background:#fff4df;color:#9a4f00;font-size:24px;font-weight:900}
    .fba-confirm-dialog h2{margin:0 0 9px;font-size:22px;line-height:1.25}.fba-confirm-dialog p{margin:0;color:#61616a;font-size:14px;line-height:1.65}
    .fba-confirm-actions{display:flex;justify-content:center;gap:10px;margin-top:24px}.fba-confirm-actions button{min-width:126px;padding:11px 17px;border-radius:999px;font-weight:800;cursor:pointer}
    .fba-confirm-cancel{border:1px solid rgba(0,0,0,.12);background:#f5f5f7;color:#3a3a3c}.fba-confirm-accept{border:1px solid #c9342f;background:#d93f39;color:#fff}.fba-confirm-accept:hover{background:#bd2f2a}.fba-confirm-actions button:focus-visible{outline:3px solid rgba(0,113,227,.28);outline-offset:2px}
    .workspace-source{margin-top:10px;padding:10px 12px;border-radius:12px;background:#f5f7fb;color:#667085;font-size:12px;line-height:1.45}
    .workspace-source.ok{background:#e8f7ed;color:#176b2c}.workspace-source.warn{background:#fff4df;color:#8a4b00}
    .private-value-action[hidden],.private-value-panel[hidden]{display:none!important}
    html{scroll-behavior:smooth}
    body{background-image:radial-gradient(circle at 12% 0%,rgba(0,113,227,.055),transparent 32%),radial-gradient(circle at 92% 8%,rgba(124,58,237,.045),transparent 29%);background-attachment:fixed}
    .card,.tool-card,.upload-card,.auto-detect-card,.advanced-panel{transition:transform .24s ease,box-shadow .24s ease,border-color .24s ease,background-color .3s ease}
    .btn,button,a,.drop,.dropzone,input,textarea,select,summary{transition:transform .18s ease,box-shadow .18s ease,border-color .18s ease,background-color .18s ease,color .18s ease}
    .btn:active,button:active{transform:scale(.98)}
    .page-tools{display:flex;justify-content:flex-end;margin:-18px 0 18px}
    .advanced-toggle{display:inline-flex!important;align-items:center!important;gap:9px!important;padding:10px 16px!important;border:1px solid rgba(0,0,0,.09)!important;background:rgba(255,255,255,.86)!important;color:#3a3a3c!important;box-shadow:0 8px 24px rgba(0,0,0,.07)!important;backdrop-filter:blur(16px)}
    .advanced-toggle::before{content:'⚙';font-size:14px}.advanced-toggle::after{content:'⌄';font-size:15px;line-height:1;transition:transform .2s ease}.advanced-toggle.active::after{transform:rotate(180deg)}
    .advanced-toggle:hover{transform:translateY(-2px)!important;box-shadow:0 12px 30px rgba(0,0,0,.11)!important}
    details>summary:hover{background-color:rgba(0,113,227,.045)!important}
    .drop:hover,.dropzone:hover{box-shadow:inset 0 0 0 1px rgba(0,113,227,.12),0 12px 28px rgba(0,0,0,.045)}
    body.fba-ui-ready main>.hero,body.fba-ui-ready main>.page-hero{animation:fbaUiRise .48s cubic-bezier(.22,.8,.35,1) both}
    body.fba-ui-ready main .upload-card,body.fba-ui-ready main>.card,body.fba-ui-ready main .tool-card,body.fba-ui-ready main .auto-detect-card{animation:fbaUiRise .52s cubic-bezier(.22,.8,.35,1) both}
    body.fba-ui-ready main .upload-card:nth-child(2){animation-delay:.055s}body.fba-ui-ready main .upload-card:nth-child(3){animation-delay:.11s}
    @keyframes fbaUiRise{from{opacity:0;transform:translateY(12px) scale(.993)}to{opacity:1;transform:translateY(0) scale(1)}}
    body.fba-night{--bg:#070503!important;--card:#12100e!important;--text:#fff7ed!important;--muted:#c4a991!important;--line:#4a2d18!important;--soft:#1d1712!important;--accent:#f97316!important;--blue:#f97316!important;--green:#f59e0b!important;background:#070503!important;color:#fff7ed!important;color-scheme:dark;transition:background .45s ease,color .45s ease}
    body.fba-night header,body.fba-night .site-header{background:rgba(5,6,8,.94)!important;border-color:#29303d!important}
    body.fba-night .card,body.fba-night article,body.fba-night .tool-card,body.fba-night .upload-card,body.fba-night .action-card,body.fba-night .preflight-panel,body.fba-night .result-body,body.fba-night .email-preview,body.fba-night .private-value-panel,body.fba-night .advanced-panel,body.fba-night .drawer-section,body.fba-night .amazon-review,body.fba-night .amazon-next-step{background:#12100e!important;color:#fff7ed!important;border-color:#4a2d18!important;box-shadow:0 18px 48px rgba(0,0,0,.48)!important}
    body.fba-night input,body.fba-night textarea,body.fba-night select,body.fba-night table,body.fba-night th,body.fba-night td,body.fba-night .drop,body.fba-night .dropzone,body.fba-night .tool-table-wrap{background:#0d0a08!important;color:#fff7ed!important;border-color:#4a2d18!important}
    body.fba-night ::selection{background:#fde68a!important;color:#111827!important}
    body.fba-night .confirm-panel{background:#1a120c!important;border-color:#7c3f12!important;color:#fff7ed!important}
    body.fba-night .confirm-panel.complete{background:#2b180c!important;border-color:#f97316!important;color:#ffedd5!important;box-shadow:0 0 0 3px rgba(249,115,22,.12)!important}
    body.fba-night .confirm-check,body.fba-night .confirm-check span,body.fba-night .confirm-check strong{color:#f8fafc!important}
    body.fba-night .confirm-panel.complete .confirm-check,body.fba-night .confirm-panel.complete .confirm-check span,body.fba-night .confirm-panel.complete .confirm-check strong{color:#ffedd5!important}
    body.fba-night .btn:not(.primary),body.fba-night button:not(.primary):not(.top-tab):not(.inner-tab){background:#21170f!important;color:#fed7aa!important;border:1px solid #9a4d15!important;box-shadow:0 5px 18px rgba(249,115,22,.1)!important}
    body.fba-night .btn:not(.primary):hover,body.fba-night button:not(.primary):not(.top-tab):not(.inner-tab):hover{background:#3a1f0d!important;border-color:#fb923c!important;color:#fff7ed!important}
    body.fba-night .primary,body.fba-night .flash-button,body.fba-night .top-tab.active,body.fba-night .inner-tab.active{background:linear-gradient(135deg,#fb923c,#ea580c)!important;color:#1b0b02!important;border-color:#fdba74!important;box-shadow:0 8px 24px rgba(249,115,22,.28)!important}
    body.fba-night .primary:disabled,body.fba-night button:disabled{background:#332820!important;color:#8f7764!important;border-color:#4a3a2e!important;box-shadow:none!important}
    body.fba-night a{color:#fb923c}body.fba-night .hint,body.fba-night .small,body.fba-night .note,body.fba-night .result-guide,body.fba-night .field-help{color:#c4a991!important}
    body.fba-night .top-tabs{background:#17100b!important;border:1px solid #3f2817!important}body.fba-night .top-tab{color:#d6b79d!important}body.fba-night .top-tab:hover{background:#2b180c!important;color:#fff7ed!important}
    body.fba-night input:focus,body.fba-night textarea:focus,body.fba-night select:focus{outline:3px solid rgba(249,115,22,.24)!important;border-color:#f97316!important}
    body.fba-night .workspace-source.ok,body.fba-night .review-progress.done{background:#2b180c!important;color:#fdba74!important;border-color:#9a4d15!important}
    body.fba-night .fba-confirm-dialog{background:#17120e!important;color:#fff7ed!important;border-color:#5a351d!important}body.fba-night .fba-confirm-dialog p{color:#c4a991!important}body.fba-night .fba-confirm-cancel{background:#21170f!important;color:#fed7aa!important;border-color:#9a4d15!important}
    body.fba-night .preflight-panel,body.fba-night .audit-item,body.fba-night .issue-head,body.fba-night .issue-body,body.fba-night .issue-table-wrap,body.fba-night .issue-option,body.fba-night .option-metric,body.fba-night .decision-confirm,body.fba-night .preflight-notes summary,body.fba-night .batch-stat,body.fba-night .final-status,body.fba-night .tool-status,body.fba-night .active-risk-panel,body.fba-night .export-warning-panel{background:#17120e!important;border-color:#5a351d!important;color:#fff7ed!important}
    body.fba-night .issue-card.confirmed,body.fba-night .issue-card.confirmed .issue-head,body.fba-night .issue-card.confirmed .issue-body,body.fba-night .issue-card.confirmed .issue-table-wrap{background:#132117!important;border-color:#356b3d!important;color:#d1fad8!important}
    body.fba-night .review-toggle.confirmed{background:#183221!important;border-color:#3f7d50!important;color:#c7f4d2!important;box-shadow:none!important}
    body.fba-night .amazon-review-value b,body.fba-night .review-sku{color:#fff7ed!important}
    body.fba-night .audit-item[data-state="valid"],body.fba-night .issue-summary-pill.confirmed,body.fba-night .tool-status.ok,body.fba-night .final-status.ok{background:#172319!important;border-color:#356b3d!important;color:#d1fad8!important}
    body.fba-night .audit-item[data-state="warn"],body.fba-night .audit-item[data-state="checking"],body.fba-night .issue-summary-pill.warning,body.fba-night .tool-status.working,body.fba-night .final-status.warn{background:#2b1b0d!important;border-color:#9a5a17!important;color:#ffdda6!important}
    body.fba-night .audit-item[data-state="bad"],body.fba-night .tool-status.bad,body.fba-night .active-risk-panel{background:#2b1111!important;border-color:#9f3434!important;color:#fecaca!important}
    body.fba-night .preflight-heading strong,body.fba-night .preflight-heading p,body.fba-night .audit-copy strong,body.fba-night .audit-copy span,body.fba-night .issue-title h2,body.fba-night .issue-title p,body.fba-night .issue-location strong,body.fba-night .issue-location span,body.fba-night .issue-current strong,body.fba-night .issue-current span,body.fba-night .option-metric,body.fba-night .option-metric b,body.fba-night .option-note,body.fba-night .diagnostic-detail,body.fba-night .diagnostic-detail code,body.fba-night .batch-stat span,body.fba-night .batch-stat strong,body.fba-night .audit-line,body.fba-night .audit-line b,body.fba-night .summary-head,body.fba-night .summary-head *,body.fba-night .tool-status,body.fba-night .final-status{color:#fff7ed!important}
    body.fba-night .preflight-badge,body.fba-night .issue-count,body.fba-night .issue-summary-pill,body.fba-night .issue-type,body.fba-night .issue-handling,body.fba-night .recommended-tag,body.fba-night .notes-count,body.fba-night .tool-pill{background:#2d2118!important;color:#fed7aa!important;border-color:#7c451f!important}
    body.fba-night .audit-icon{background:#4a3525!important;color:#fff7ed!important}
    body.fba-night .batch-dashboard{background:linear-gradient(145deg,#17100b,#0d0906)!important;border:1px solid #6b3a1d!important;box-shadow:inset 0 1px 0 rgba(255,183,77,.08),0 18px 44px rgba(0,0,0,.34)!important}
    body.fba-night .batch-stats{gap:12px!important}
    body.fba-night .batch-stat{background:linear-gradient(145deg,#25170e,#18100b)!important;border:1px solid #75421f!important;box-shadow:0 8px 22px rgba(0,0,0,.22)!important}
    body.fba-night .batch-stat span{color:#fdba74!important;font-weight:750!important;letter-spacing:.02em}
    body.fba-night .batch-stat strong{color:#fff7ed!important;text-shadow:0 1px 12px rgba(249,115,22,.14)}
    body.fba-night .audit-lines{gap:10px 12px!important}
    body.fba-night .audit-line{align-items:center!important;padding:11px 13px!important;border:1px solid #4f311f!important;border-radius:12px!important;background:#120d09!important}
    body.fba-night .audit-line span{color:#fdba74!important;font-weight:700!important}
    body.fba-night .audit-line b{color:#fff7ed!important;font-weight:850!important}
    body.fba-night .final-status{border:1px solid transparent!important}
    body.fba-night .final-status.ok{background:linear-gradient(135deg,#14351f,#102919)!important;border-color:#347a48!important;color:#9af0b2!important;box-shadow:0 8px 22px rgba(21,128,61,.14)!important}
    body.fba-night .final-status.warn{background:linear-gradient(135deg,#3a210d,#29170b)!important;border-color:#a65f1d!important;color:#ffd394!important}
    body.fba-night .final-status.ok::first-letter{color:#4ade80}
    .fba-door-transition{position:fixed;inset:0;z-index:2147483646;pointer-events:none;overflow:hidden;display:flex;align-items:stretch;background:rgba(0,0,0,.18)}
    .fba-door{position:absolute;top:0;bottom:0;width:50.5%;background:linear-gradient(90deg,#090b10,#1c2230 48%,#090b10);border:1px solid #454f64;box-shadow:0 0 80px rgba(0,0,0,.9);display:grid;place-items:center}
    .fba-door.left{left:0}.fba-door.right{right:0;transform:scaleX(-1)}.fba-door span{width:18px;height:18px;border-radius:50%;background:#d6b85f;box-shadow:0 0 18px #f7dc82;position:absolute;right:24px}
    .fba-secret-mark{position:absolute;z-index:2;left:50%;top:50%;transform:translate(-50%,-50%);padding:15px 24px;border:1px solid rgba(255,255,255,.3);border-radius:999px;background:rgba(0,0,0,.76);color:#fff;font-weight:900;letter-spacing:.28em;white-space:nowrap;box-shadow:0 0 45px rgba(139,92,246,.7)}
    .fba-door-transition.opening .left{animation:fbaDoorOpenLeft 1.2s cubic-bezier(.7,0,.2,1) forwards}.fba-door-transition.opening .right{animation:fbaDoorOpenRight 1.2s cubic-bezier(.7,0,.2,1) forwards}
    .fba-door-transition.closing .left{transform:translateX(-101%);animation:fbaDoorCloseLeft 1.2s cubic-bezier(.7,0,.2,1) forwards}.fba-door-transition.closing .right{transform:translateX(101%) scaleX(-1);animation:fbaDoorCloseRight 1.2s cubic-bezier(.7,0,.2,1) forwards}
    .fba-value-shake{animation:fbaShake .52s ease-in-out}
    @keyframes fbaDoorOpenLeft{to{transform:translateX(-101%)}}@keyframes fbaDoorOpenRight{to{transform:translateX(101%) scaleX(-1)}}
    @keyframes fbaDoorCloseLeft{to{transform:translateX(0)}}@keyframes fbaDoorCloseRight{to{transform:translateX(0) scaleX(-1)}}
    @keyframes fbaShake{0%,100%{transform:translate(0)}20%{transform:translate(-5px,2px)}40%{transform:translate(5px,-2px)}60%{transform:translate(-3px,1px)}80%{transform:translate(3px,-1px)}}
    body.fba-night .advanced-toggle{background:rgba(23,27,35,.9)!important;color:#eef2ff!important;border-color:#343c4b!important}
    body.fba-night .drawer-section summary{background:#171b23!important;color:#eef2ff!important}
    body.fba-night .fba-version{background:#3a1f0d!important;color:#fdba74!important;border:1px solid #9a4d15!important}
    body.fba-night .pallet-group-primary{background:#166534!important;color:#f0fdf4!important}body.fba-night .pallet-group-audit{background:#374151!important;color:#f8fafc!important}body.fba-night .pallet-primary{background:#102416!important;color:#bbf7d0!important}body.fba-night .pallet-audit{background:#171717!important;color:#d1d5db!important}body.fba-night .pallet-divider{border-right-color:#4ade80!important}
    body.fba-night .decision-confirm:not(.confirmed){background:#3a250d!important;border-color:#d99b16!important;color:#fde68a!important}
    body.fba-night .review-all-complete .review-confirm-column{background:#15351f!important;border-color:#347a48!important;color:#bbf7d0!important}
    body.fba-night .pallet-table tr.weight-copied-row td:nth-child(-n+4){box-shadow:inset 0 2px #fb923c,inset 0 -2px #fb923c!important}body.fba-night .pallet-table tr.weight-copied-row td:first-child{background:#3a1f0d!important;color:#fdba74!important;box-shadow:inset 4px 0 #f97316,inset 0 2px #fb923c,inset 0 -2px #fb923c!important}body.fba-night .pallet-table tr.weight-copied-row td:nth-child(4){border-right-color:#f97316!important;box-shadow:inset -3px 0 #f97316,inset 0 2px #fb923c,inset 0 -2px #fb923c!important}
    @media(max-width:860px){.app-header .header-inner{height:auto!important;min-height:0!important;padding:12px 18px!important;align-items:flex-start!important}.app-header .brand{height:36px!important}.app-header .workspace-header-actions{width:100%!important;justify-content:flex-end!important}}
    @media(max-width:680px){.page-tools{margin:-8px 0 14px}.advanced-toggle{width:100%;justify-content:center}.workspace-header-actions{width:100%;justify-content:flex-end}}
    @media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}.fba-door-transition .fba-door,.fba-value-shake,body.fba-ui-ready main>.hero,body.fba-ui-ready main>.page-hero,body.fba-ui-ready main .upload-card,body.fba-ui-ready main>.card,body.fba-ui-ready main .tool-card,body.fba-ui-ready main .auto-detect-card{animation-duration:.01ms!important}}
    `;
  document.head.appendChild(style);
  ensureVersionBadge();
  if (valueModeEnabled()) persistValueMode(true);
  document.body.classList.toggle('fba-night', nightModeEnabled());
  requestAnimationFrame(() => document.body.classList.add('fba-ui-ready'));
  const resetButton = ensureResetButton();
  resetButton?.addEventListener('click', startNewBatch);
  ensurePageClearButton(resetButton)?.addEventListener('click', clearThisPage);
  window.addEventListener('storage', event => {
    if (event.key === CLEAR_KEY && event.newValue) reloadAfterClear();
    if (event.key === VALUE_MODE_KEY) { document.body.classList.toggle('fba-night', nightModeEnabled()); notifyValueMode(); }
    if (event.key === 'fba-workspace:flash-mode') ensureVersionBadge();
    if (event.key === SHARED_INBOUND_KEY || event.key === LATEST_INBOUND_KEY || event.key === 'fba-workspace:inbound-draft:v1' || event.key === 'fba-workspace:form:inbound-plan.html' || event.key?.startsWith('fba-workspace:smart-')) {
      applySharedInboundToEmail();
    }
  });
  window.addEventListener('pageshow', () => {
    document.body.classList.toggle('fba-night', nightModeEnabled());
    notifyValueMode();
    applySharedInboundToEmail();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      document.body.classList.toggle('fba-night', nightModeEnabled());
      notifyValueMode();
      applySharedInboundToEmail();
    }
  });
  const savedForm = readJson(FORM_KEY, {});
  latestFormUpdate = Number(savedForm?.updatedAt) || 0;
  const savedState = savedForm?.batchId ? (savedForm.batchId === batchMeta.id ? savedForm.state || {} : {}) : savedForm;
  const restoredFields = fields().filter(el => Object.prototype.hasOwnProperty.call(savedState || {}, fieldKey(el)));
  restoredFields.forEach(el => write(el, savedState[fieldKey(el)]));

  const emailData = document.getElementById('emailData');
  applySharedInboundToEmail();
  if (emailData) {
    const source = document.getElementById('workspaceSource');
    const candidates = [readJson(SORTER_SUMMARY_KEY), readJson(SORTER_HANDOFF_KEY)]
      .filter(item => item?.batchId === batchMeta.id)
      .sort((a, b) => Number(b.exportedAt || b.updatedAt || 0) - Number(a.exportedAt || a.updatedAt || 0));
    const summary = candidates[0]; const current = summary?.batchId === batchMeta.id;
    const normalizedPickupDate = current ? validIsoDate(summary?.pickupDate) : '';
    const hasPickupDate = Boolean(normalizedPickupDate);
    const hasTruckCount = current && Number.isInteger(summary?.truckCount) && summary.truckCount > 0;
    if (hasPickupDate || hasTruckCount) {
      if (hasPickupDate) document.getElementById('pickupDate').value = normalizedPickupDate;
      if (hasTruckCount) document.getElementById('truckCount').value = summary.truckCount;
      if (source) {
        const time = summary.updatedAt ? new Date(summary.updatedAt).toLocaleString('zh-TW', { hour12: false }) : '時間不明';
        const ids = Array.isArray(summary.shipmentIds) && summary.shipmentIds.length ? ` · ${summary.shipmentIds.join('、')}` : '';
        const dateText = hasPickupDate ? normalizedPickupDate : '日期待確認';
        const truckText = hasTruckCount ? `${summary.truckCount} 車` : '車數待確認';
        source.className = 'workspace-source ok'; source.textContent = `已帶入本批次 FBA 整理摘要：${dateText} · ${truckText}${ids} · 更新 ${time}`;
      }
    } else if (source) {
      source.className = 'workspace-source warn'; source.textContent = '尚未取得本批次的 FBA 整理摘要；請先完成 FBA 整理，或手動填寫日期與車數後再次確認。';
    }
  }
  fields().forEach(el => { el.addEventListener('input', save); el.addEventListener('change', save); });
  fields().forEach(el => el.dispatchEvent(new Event('input', { bubbles: true })));
  restoredFields.forEach(el => write(el, savedState[fieldKey(el)]));
  applySharedInboundToEmail();
  applySorterSummaryToEmail();
  restoredFields
    .filter(el => el.type === 'checkbox' || el.type === 'radio')
    .forEach(el => el.dispatchEvent(new Event('change', { bubbles: true })));
  isRestoring = false;
  if (savedForm?.batchId === batchMeta.id && savedForm.state) {
    void formStateRequest('readwrite', store => store.put({
      page: PAGE,
      batchId: batchMeta.id,
      state: savedForm.state,
      updatedAt: latestFormUpdate || Date.now()
    })).catch(() => {});
  }
  void formStateRequest('readonly', store => store.get(PAGE)).then(record => {
    if (!record || record.batchId !== batchMeta.id || !record.state || Number(record.updatedAt) <= latestFormUpdate) return;
    isRestoring = true;
    const restored = fields().filter(el => Object.prototype.hasOwnProperty.call(record.state, fieldKey(el)));
    restored.forEach(el => write(el, record.state[fieldKey(el)]));
    applySharedInboundToEmail();
    applySorterSummaryToEmail();
    restored.forEach(el => el.dispatchEvent(new Event('input', { bubbles: true })));
    applySharedInboundToEmail();
    restored
      .filter(el => el.type === 'checkbox' || el.type === 'radio')
      .forEach(el => el.dispatchEvent(new Event('change', { bubbles: true })));
    latestFormUpdate = Number(record.updatedAt) || Date.now();
    localStorage.setItem(FORM_KEY, JSON.stringify({
      page: PAGE,
      batchId: batchMeta.id,
      state: record.state,
      updatedAt: latestFormUpdate
    }));
    const inbound = document.getElementById('pasteInput');
    if (inbound) {
      const inboundPayload = {
        batchId: batchMeta.id,
        value: inbound.value,
        updatedAt: latestFormUpdate
      };
      const serializedInbound = JSON.stringify(inboundPayload);
      localStorage.setItem(SHARED_INBOUND_KEY, serializedInbound);
      localStorage.setItem(LATEST_INBOUND_KEY, serializedInbound);
      sessionStorage.setItem(LATEST_INBOUND_KEY, serializedInbound);
    }
    applySharedInboundToEmail();
    isRestoring = false;
  }).catch(() => { isRestoring = false; }).finally(() => {
    window.dispatchEvent(new CustomEvent('fba-workspace-restored', { detail: { batchId: batchMeta.id } }));
  });
  document.querySelectorAll('.top-tabs a[href]').forEach(link => {
    link.addEventListener('click', () => { if (!isClearing) save(); }, { capture: true });
  });
  window.addEventListener('pagehide', () => { if (!isClearing) save(); });
  window.addEventListener('beforeunload', () => { if (!isClearing) save(); });
  window.dispatchEvent(new CustomEvent('fba-workspace-ready', { detail: { batchId: batchMeta.id } }));
  notifyValueMode();
})();
