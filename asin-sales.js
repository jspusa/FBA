(function initAsinSales(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FBAAsinSales = api;
})(typeof globalThis === 'object' ? globalThis : this, function createAsinSales() {
  'use strict';

  const US = new Set(['amazon.com', 'www.amazon.com', 'us', 'usa', 'united states', '美國', '美国', 'atvpdkikx0der']);
  const HEADERS = {
    sku: ['SKU', 'Seller SKU', '賣家 SKU', '卖家 SKU'],
    child: ['(Child) ASIN', 'Child ASIN', '(子) ASIN', '子 ASIN'],
    asin: ['ASIN'],
    units: ['Units Ordered', '已訂購單位數量', '已订购单位数量', '已订购商品数量'],
    market: ['Marketplace', 'Marketplace ID', 'Market', '市場', '市场', '站點', '站点'],
  };
  const text = value => String(value ?? '').trim();
  const normalize = value => text(value).normalize('NFKC').toLowerCase();
  const headerKey = value => normalize(value).replace(/\s+/g, '');
  const isAsin = value => /^[A-Z0-9]{10}$/.test(value);
  const display = value => text(value).slice(0, 80);
  const list = values => values.slice(0, 12).map(display).join('、') + (values.length > 12 ? ` 等 ${values.length} 項` : '');

  function number(value) {
    if (value == null || text(value) === '' || !['string', 'number'].includes(typeof value)) return null;
    const n = Number(text(value).replace(/,/g, ''));
    return Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER ? n : null;
  }

  function readRows(rows, includeUnits) {
    if (!Array.isArray(rows) || !Array.isArray(rows[0])) return [];
    const headers = rows[0].map(headerKey);
    const columns = Object.fromEntries(Object.entries(HEADERS).map(([name, aliases]) => [name,
      aliases.map(headerKey).map(key => headers.indexOf(key)).find(index => index >= 0) ?? -1]));
    if (columns.sku < 0) return [];
    const result = [];
    for (const cells of rows.slice(1)) {
      if (!Array.isArray(cells)) continue;
      const sku = text(cells[columns.sku]);
      const market = normalize(cells[columns.market]);
      if (!sku || (market && !US.has(market))) continue;
      // A populated child column takes precedence. Parent ASIN is never a key.
      const child = text(cells[columns.child]);
      const asin = (child || text(cells[columns.asin])).toUpperCase();
      result.push({sku, asin, ...(includeUnits ? {units: number(cells[columns.units])} : {})});
    }
    return result;
  }

  function calculate({heliumRows, businessRows, periodDays = 30} = {}) {
    const business = readRows(businessRows, true);
    const result = new Map();
    if (!business.length) return result;
    const parsedPeriod = number(periodDays);
    const days = Number.isSafeInteger(parsedPeriod) && parsedPeriod > 0 ? parsedPeriod : null;
    const periodNote = days === null ? '期間無效，須為正整數天數；日銷留白' : `期間 ${days} 天`;
    const entities = new Map();
    function add(row, source) {
      if (!entities.has(row.sku)) entities.set(row.sku, {
        sku: row.sku, asins: new Set(), invalidAsins: new Set(), sales: [],
      });
      const entity = entities.get(row.sku);
      if (row.asin) {
        if (isAsin(row.asin)) entity.asins.add(row.asin);
        else entity.invalidAsins.add(row.asin);
      }
      if (source === 'business') entity.sales.push(row.units);
    }
    for (const row of readRows(heliumRows, false)) add(row, 'helium');
    for (const row of business) add(row, 'business');

    const groups = new Map();
    for (const entity of entities.values()) {
      entity.identityKnown = entity.asins.size === 1 && entity.invalidAsins.size === 0;
      entity.knownUnits = entity.sales.reduce((sum, units) => sum + (units ?? 0), 0);
      entity.units = entity.sales.length && entity.sales.every(units => units !== null)
        && Number.isFinite(entity.knownUnits) && entity.knownUnits <= Number.MAX_SAFE_INTEGER
        ? entity.knownUnits : null;
      for (const asin of entity.asins) {
        if (!groups.has(asin)) groups.set(asin, []);
        groups.get(asin).push(entity);
      }
    }

    const groupMetrics = new Map();
    for (const [asin, members] of groups) {
      members.sort((a, b) => a.sku.localeCompare(b.sku));
      const identityIssues = members.filter(member => !member.identityKnown);
      const missing = members.filter(member => member.identityKnown && !member.sales.length);
      const invalidSales = members.filter(member => member.identityKnown && member.sales.length && member.units === null);
      const subtotal = members.filter(member => member.identityKnown).reduce((sum, member) => sum + member.knownUnits, 0);
      const sumValid = Number.isFinite(subtotal) && subtotal <= Number.MAX_SAFE_INTEGER;
      const complete = !identityIssues.length && !missing.length && !invalidSales.length && sumValid;
      const units = complete ? subtotal : null;
      const details = members.map(member => `${member.sku}：${!member.identityKnown ? '身分待核對'
        : member.units !== null ? member.units : member.sales.length ? `${member.knownUnits}（資料不完整）` : '未知'}`);
      const notes = [`ASIN ${asin}`, periodNote, `涵蓋 SKU（${members.length}）：${list(members.map(member => member.sku))}`,
        `各 SKU 銷量：${list(details)}`];
      if (!complete) notes.push(`已知小計 ${sumValid ? subtotal : '超出可計算範圍'}；合計銷量及日銷留白`);
      if (missing.length) notes.push(`缺少銷量：${list(missing.map(member => member.sku))}`);
      if (invalidSales.length) notes.push(`銷量無效或不完整：${list(invalidSales.map(member => member.sku))}`);
      if (identityIssues.length) notes.push(`ASIN 身分衝突或無效：${list(identityIssues.map(member => member.sku))}`);
      notes.push('同 ASIN 參考數字不可逐 SKU 列再次加總。');
      groupMetrics.set(asin, {
        asin, units, dailyUnits: units !== null && days !== null ? units / days : null,
        periodDays: days, status: complete && days !== null ? 'valid' : 'partial', note: notes.join('；'),
      });
    }

    for (const sku of [...entities.keys()].sort()) {
      const entity = entities.get(sku);
      const asin = entity.asins.size === 1 ? [...entity.asins][0] : '';
      if (entity.identityKnown) {
        result.set(sku, {...groupMetrics.get(asin)});
      } else {
        const reasons = [];
        if (entity.asins.size > 1) reasons.push(`SKU ${display(sku)} 對應多個 ASIN 或來源衝突：${list([...entity.asins].sort())}`);
        if (entity.invalidAsins.size) reasons.push(`無效 ASIN：${list([...entity.invalidAsins].sort())}`);
        if (!entity.asins.size) reasons.push('缺少有效子 ASIN，不能使用父 ASIN 推定');
        const note = groupMetrics.get(asin)?.note || [
          `ASIN ${list([...entity.asins].sort()) || '未知'}`, periodNote,
          `涵蓋 SKU：${display(sku)}`, `各 SKU 銷量：${display(sku)}：${entity.units ?? '未知'}（無法歸屬）`,
          '同 ASIN 參考數字不可逐 SKU 列再次加總。',
        ].join('；');
        result.set(sku, {asin, units: null, dailyUnits: null, periodDays: days, status: 'unknown', note: `${note}；${reasons.join('；')}`});
      }
    }
    return result;
  }

  return {calculate};
});
