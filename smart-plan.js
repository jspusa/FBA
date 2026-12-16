(function initSmartPlan(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FBASmartPlan = api;
})(typeof globalThis === 'object' ? globalThis : this, function createSmartPlan() {
  'use strict';

  const text = value => String(value ?? '').trim();
  const validSku = value => typeof value === 'string' && text(value) !== '' && !/[\x00-\x1f\x7f]/.test(value);
  const number = value => {
    if (!['number', 'string'].includes(typeof value) || !text(value)) return null;
    const source = text(value);
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(source)) return null;
    const raw = source.replace(/,/g, '');
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const integer = value => { const n = number(value); return Number.isSafeInteger(n) ? n : null; };
  const expiryHeader = value => /^(expire\w*|expiry|expiration|expirationdate|expdate|效期|有效期限|到期日)$/i.test(text(value).replace(/\s+/g, ''));
  const qtyHeader = value => /^(qty|quantity|數量|数量)$/i.test(text(value));

  function calendarDate(year, month, day) {
    if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
      ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null;
  }

  // Calendar parsing only: age/eligibility comes from the already classified sheets.
  function expiryKey(value) {
    if (Object.prototype.toString.call(value) === '[object Date]') {
      return Number.isFinite(value.getTime()) ? calendarDate(value.getFullYear(), value.getMonth() + 1, value.getDate()) : null;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 61 || value >= 2958466) return null;
      const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
      return calendarDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
    const raw = text(value).replace(/[年.-]/g, '/').replace(/月/g, '/').replace(/日/g, '').replace(/\s+/g, '');
    let match = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (match) return calendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
    match = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
    if (match) return calendarDate(Number(match[3]) + (match[3].length === 2 ? 2000 : 0), Number(match[1]), Number(match[2]));
    match = raw.match(/^(?:(\d{4})\/(\d{1,2})|(\d{1,2})\/(\d{2}|\d{4}))$/);
    if (!match) return null;
    const year = Number(match[1] || match[4]) + (!match[1] && match[4].length === 2 ? 2000 : 0);
    const month = Number(match[2] || match[3]);
    if (month < 1 || month > 12) return null;
    return calendarDate(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
  }

  function records(sheet) {
    const headers = Array.isArray(sheet?.headers) ? sheet.headers : [];
    const skuIndex = headers.indexOf('SKU');
    if (skuIndex < 0) return [];
    return (Array.isArray(sheet.rows) ? sheet.rows : []).filter(Array.isArray).map(row => ({
      sku: text(row[skuIndex]), rawSku: row[skuIndex], headers, row,
      get: name => row[headers.indexOf(name)],
      lots: headers.flatMap((header, index) => {
        if (!expiryHeader(header)) return [];
        let qtyIndex = -1;
        for (let next = index + 1; next < headers.length && !expiryHeader(headers[next]); next++) {
          if (qtyHeader(headers[next])) { qtyIndex = next; break; }
        }
        return [{expiry: row[index], key: expiryKey(row[index]), qty: qtyIndex < 0 ? null : integer(row[qtyIndex])}];
      }),
    }));
  }

  function create({sheets = {}, candidates = [], asinBySku = new Map(), diagnostics = []} = {}) {
    const rows = [], issues = [], issueKeys = new Set();
    const addIssue = (sku, kind, detail) => {
      const issue = {sku: text(sku) || '—', kind, detail};
      const key = JSON.stringify(issue);
      if (!issueKeys.has(key)) { issueKeys.add(key); issues.push(issue); }
    };
    const main = records(sheets?.['主工作表']);
    const mainBySku = new Map();
    for (const record of main) {
      if (!mainBySku.has(record.sku)) mainBySku.set(record.sku, []);
      mainBySku.get(record.sku).push(record);
    }
    const input = Array.isArray(candidates) ? candidates : [];
    const candidateCounts = new Map();
    for (const candidate of input) {
      const sku = text(candidate?.sku);
      candidateCounts.set(sku, (candidateCounts.get(sku) || 0) + 1);
    }
    const blocked = new Set(), forbiddenLots = new Map(), urgentLots = new Map();
    let blockAll = false;
    for (const diagnostic of Array.isArray(diagnostics) ? diagnostics : []) {
      if (!diagnostic || typeof diagnostic !== 'object') continue;
      const label = text(diagnostic.label || diagnostic.kind);
      const source = text(diagnostic.source);
      const sku = text(diagnostic.sku) || '—';
      const detail = [label, text(diagnostic.detail), text(diagnostic.handling)].filter(Boolean).join('；');
      if (!detail) continue;
      const inventoryProblem = /inventory|庫存|倉庫/i.test(source) && label !== '檔案日期';
      const salesProblem = /銷量/.test(label) || /Business Report/i.test(source) && /銷量/.test(detail);
      addIssue(sku, salesProblem ? '銷量缺漏' : /效期/.test(label) ? '效期異常' : '待核對', detail);
      if (inventoryProblem) {
        if (['—', '-', '全部', '全批', '全批次'].includes(sku)) blockAll = true;
        else blocked.add(sku);
      }
    }

    const sheetIssues = [
      ['已過期', '效期異常', '有已過期批次，該批次不可入選。'],
      ['效期拒入FBA', '效期異常', '有不符合入庫效期的批次，該批次不可入選。'],
      ['缺貨', '庫存不足', '倉庫沒有可安排的庫存。'],
      ['不足五箱', '不足五箱', '可入庫庫存不足 5 箱。'],
      ['未上架', '未上架', 'Inventory 有庫存，但本批 Helium 10 沒有相同 SKU。'],
      ['需儘速入庫', '需儘速入庫', '有需儘速入庫的效期批次，請優先核對。'],
    ];
    for (const [name, kind, detail] of sheetIssues) {
      for (const record of records(sheets?.[name])) {
        if (!record.sku) continue;
        addIssue(record.sku, kind, detail);
        if (name === '已過期' || name === '效期拒入FBA' || name === '需儘速入庫') {
          const target = name === '需儘速入庫' ? urgentLots : forbiddenLots;
          if (!target.has(record.sku)) target.set(record.sku, new Set());
          for (const lot of record.lots) if (lot.key && lot.qty > 0) target.get(record.sku).add(lot.key);
        }
      }
    }

    const checked = new Map();
    for (const [sku, matching] of mainBySku) {
      const demanded = candidateCounts.has(sku) || matching.some(record => number(record.get('入庫計畫')) > 0 || number(record.get('補貨箱數建議')) > 0);
      if (!demanded) continue;
      if (matching.length !== 1) {
        addIssue(sku, '待核對', '主工作表有重複 SKU；請先核對來源列，避免同一建議重複取箱。');
        blocked.add(sku);
        continue;
      }
      const record = matching[0], lot = record.lots[0];
      const reject = (kind, detail) => { blocked.add(sku); addIssue(sku, kind, detail); };
      if (!validSku(record.rawSku)) reject('待核對', 'SKU 空白或含無效控制字元。');
      const total = integer(record.get('總箱數')), pack = integer(record.get('箱入數'));
      const planRaw = record.get('入庫計畫'), suggestionRaw = record.get('補貨箱數建議');
      const plan = text(planRaw) === '' ? 0 : integer(planRaw);
      const suggestion = text(suggestionRaw) === '' ? 0 : integer(suggestionRaw);
      const boxes = plan > 0 ? plan : suggestion;
      if (plan === null || suggestion === null) reject('待核對', '入庫計畫或補貨箱數建議不是有效的非負整數。');
      if (pack === null || pack <= 0) reject('待核對', '箱入數缺漏或不是有效正整數，無法確認包數。');
      if (total === null) reject('待核對', '總箱數缺漏或不是有效的非負整數。');
      if (!lot?.key) reject('效期異常', '第一批效期無法辨識，請先核對原始日期。');
      if (lot?.qty == null) reject('待核對', '第一批 QTY 缺漏或不是有效的非負整數。');
      if (lot?.key && forbiddenLots.get(sku)?.has(lot.key)) reject('效期異常', '待選效期同時出現在已過期或拒入批次中。');
      if (boxes != null && boxes < 5) reject('不足五箱', '本次入庫計畫或補貨建議不足 5 箱。');
      if (boxes != null && (total !== null && boxes > total || lot?.qty != null && boxes > lot.qty)) {
        reject('庫存不足', '本次箱數超過主表總箱數或第一批效期 QTY。');
      }
      const hasSales = record.headers.includes('同 ASIN 合計銷量') || record.headers.includes('同 ASIN 平均日銷');
      if (hasSales && (number(record.get('同 ASIN 合計銷量')) === null || number(record.get('同 ASIN 平均日銷')) === null)) {
        addIssue(sku, '銷量缺漏', '同 ASIN 銷量或日銷尚未完整核對；留白不代表零，SKU 原補貨計畫仍可核對。');
      }
      checked.set(sku, {record, lot, boxes, pack});
    }

    for (const candidate of input) {
      const sku = text(candidate?.sku);
      if (!candidate || !validSku(candidate.sku)) { addIssue(sku, '待核對', '候選 SKU 空白或含無效控制字元。'); continue; }
      if (candidateCounts.get(sku) > 1) { addIssue(sku, '待核對', '候選清單有重複 SKU；請先核對，避免同一建議重複取箱。'); continue; }
      if (!mainBySku.has(sku)) { addIssue(sku, '待核對', '候選找不到唯一的主工作表資料，不能自動入選。'); continue; }
      if (blockAll || blocked.has(sku)) continue;
      const info = checked.get(sku);
      if (!info) continue;
      const boxes = integer(candidate.boxes), units = integer(candidate.units);
      const serialFromSource = typeof info.lot.expiry === 'number' && text(candidate.expiry) === text(info.lot.expiry);
      const key = serialFromSource ? info.lot.key : expiryKey(candidate.expiry);
      if (!key || key !== info.lot.key) { addIssue(sku, '效期異常', '候選效期無法辨識或與主表第一批效期不一致。'); continue; }
      if (boxes === null || boxes < 5 || boxes !== info.boxes) { addIssue(sku, '待核對', '候選箱數與本次 SKU 入庫計畫或補貨建議不一致。'); continue; }
      if (units === null || units <= 0 || !Number.isSafeInteger(boxes * info.pack) || units !== boxes * info.pack) {
        addIssue(sku, '待核對', '候選包數與箱數 × 箱入數不一致。'); continue;
      }
      const mapped = text(asinBySku?.get?.(sku)).toUpperCase();
      rows.push({...candidate, sku, boxes, units, ...(serialFromSource ? {expiry: key} : {}), asin: /^[A-Z0-9]{10}$/.test(mapped) ? mapped : '',
        days: number(info.record.get('供貨天數')), asinUnits: number(info.record.get('同 ASIN 合計銷量')),
        dailyUnits: number(info.record.get('同 ASIN 平均日銷')), urgent: Boolean(urgentLots.get(sku)?.has(key)),
      });
    }
    const groupsByAsin = new Map();
    for (const row of rows) {
      if (!row.asin) continue;
      if (!groupsByAsin.has(row.asin)) groupsByAsin.set(row.asin, {asin: row.asin, skus: [], boxes: 0});
      const group = groupsByAsin.get(row.asin);
      group.skus.push(row.sku); group.boxes += row.boxes;
    }
    return {rows, issues, groups: [...groupsByAsin.values()].filter(group => group.skus.length > 1)};
  }

  function split(rows, excludedSkus = new Set()) {
    const included = (Array.isArray(rows) ? rows : []).filter(row => !excludedSkus.has(text(row?.sku)));
    const batches = [];
    for (let index = 0; index < included.length; index += 25) batches.push(included.slice(index, index + 25));
    return batches;
  }

  return {create, split};
});
