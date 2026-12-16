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
    fulfillment: ['Fulfillment Type', 'Fulfillment Channel', '配送方式'],
    fnsku: ['FNSKU'],
    sellable: ['Sellable Inventory', '可售庫存', '可售库存'],
    inbound: ['Inbound', '入項', '入项', '入庫數量', '入库数量'],
  };
  const text = value => String(value ?? '').trim();
  const normalize = value => text(value).normalize('NFKC').toLowerCase();
  const isUS = value => US.has(normalize(value).replace(/\s+/g, ' '));
  const headerKey = value => normalize(value).replace(/\s+/g, '');
  const isAsin = value => /^[A-Z0-9]{10}$/.test(value);
  const display = value => text(value).slice(0, 80);
  const list = values => values.slice(0, 12).map(display).join('、') + (values.length > 12 ? ` 等 ${values.length} 項` : '');

  function quantity(value) {
    if (!['string', 'number'].includes(typeof value)) return null;
    const raw = text(value);
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null;
    const n = Number(raw.replace(/,/g, ''));
    return Number.isSafeInteger(n) ? n : null;
  }

  function columnsFor(rows) {
    const headers = Array.isArray(rows?.[0]) ? rows[0].map(headerKey) : [];
    return Object.fromEntries(Object.entries(HEADERS).map(([name, aliases]) => [name,
      aliases.map(headerKey).map(key => headers.indexOf(key)).find(index => index >= 0) ?? -1]));
  }

  function canIdentifyGroups(heliumRows, businessRows) {
    const h = columnsFor(heliumRows), b = columnsFor(businessRows);
    return [h.sku, h.asin, h.market, h.fulfillment, b.sku, b.child, b.units].every(index => index >= 0);
  }

  function readRows(rows, includeUnits) {
    const columns = columnsFor(rows);
    if (!Array.isArray(rows) || columns.sku < 0) return [];
    const result = [];
    for (const cells of rows.slice(1)) {
      if (!Array.isArray(cells)) continue;
      const sku = text(cells[columns.sku]);
      const market = text(cells[columns.market]);
      // Keep foreign stock evidence for the audit, but never count foreign sales.
      if (!sku || (includeUnits && market && !isUS(market))) continue;
      const asin = (text(cells[columns.child]) || text(cells[columns.asin])).toUpperCase();
      const fulfillment = columns.fulfillment < 0 ? undefined : text(cells[columns.fulfillment]);
      const row = {sku, asin, market, fulfillment};
      if (includeUnits) row.units = quantity(cells[columns.units]);
      else Object.assign(row, {fnsku: text(cells[columns.fnsku]), sellable: cells[columns.sellable], inbound: cells[columns.inbound]});
      result.push(row);
    }
    return result;
  }

  function sumUnits(values) {
    let total = 0;
    for (const units of values) {
      if (units == null) return null;
      total += units;
    }
    return Number.isFinite(total) && total <= Number.MAX_SAFE_INTEGER ? total : null;
  }

  // Reuse the per-SKU subtotal unless the audit explicitly excluded sales
  // (for example merchant-fulfilled rows for this same SKU).
  function unitsForRows(reference, sku, rows) {
    const member = reference?.members.get(sku);
    if (!member?.identityKnown || !rows.length) return null;
    return rows.length === member.sales.length ? member.units : sumUnits(rows.map(row => row.units));
  }

  function salesForScope(reference, members, rowsBySku) {
    if (!reference) return {units: null, subset: false};
    const subset = reference.members.size !== members.length || members.some(({sku}) =>
      reference.members.get(sku)?.sales.length !== rowsBySku.get(sku)?.length);
    const units = subset ? sumUnits(members.map(member => member.units)) : reference.metric.units;
    return {units, subset};
  }

  function prepare({heliumRows, businessRows, periodDays = 30} = {}) {
    const helium = readRows(heliumRows, false);
    const business = readRows(businessRows, true);
    const bySku = new Map(), byAsin = new Map();
    const hasBusiness = (businessRows?.length || 0) > 1;
    const days = hasBusiness ? quantity(periodDays) || null : null;
    const report = {helium, business, bySku, byAsin, hasBusiness, periodDays: days};
    if (!business.length) return report;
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
    for (const row of helium) if (!row.market || isUS(row.market)) add(row, 'helium');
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

    // Both views use the same verified child, including a missing Business Report identifier.
    for (const row of business) {
      const entity = entities.get(row.sku);
      if (!row.asin && entity.identityKnown) row.asin = [...entity.asins][0];
    }
    for (const [asin, members] of groups) {
      members.sort((a, b) => a.sku.localeCompare(b.sku));
      const identityIssues = members.filter(member => !member.identityKnown);
      const missing = members.filter(member => member.identityKnown && !member.sales.length);
      const invalidSales = members.filter(member => member.identityKnown && member.sales.length && member.units === null);
      const subtotal = sumUnits(members.filter(member => member.identityKnown).map(member => member.knownUnits));
      const sumValid = subtotal !== null;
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
      const metric = {
        asin, units, dailyUnits: units !== null && days !== null ? units / days : null,
        periodDays: days, status: complete && days !== null ? 'valid' : 'partial', note: notes.join('；'),
      };
      byAsin.set(asin, {metric, members: new Map(members.map(member => [member.sku, member]))});
    }

    for (const sku of [...entities.keys()].sort()) {
      const entity = entities.get(sku);
      const asin = entity.asins.size === 1 ? [...entity.asins][0] : '';
      if (entity.identityKnown) {
        bySku.set(sku, {...byAsin.get(asin).metric});
      } else {
        const reasons = [];
        if (entity.asins.size > 1) reasons.push(`SKU ${display(sku)} 對應多個 ASIN 或來源衝突：${list([...entity.asins].sort())}`);
        if (entity.invalidAsins.size) reasons.push(`無效 ASIN：${list([...entity.invalidAsins].sort())}`);
        if (!entity.asins.size) reasons.push('缺少有效子 ASIN，不能使用父 ASIN 推定');
        const note = byAsin.get(asin)?.metric.note || [
          `ASIN ${list([...entity.asins].sort()) || '未知'}`, periodNote,
          `涵蓋 SKU：${display(sku)}`, `各 SKU 銷量：${display(sku)}：${entity.units ?? '未知'}（無法歸屬）`,
          '同 ASIN 參考數字不可逐 SKU 列再次加總。',
        ].join('；');
        bySku.set(sku, {asin, units: null, dailyUnits: null, periodDays: days, status: 'unknown', note: `${note}；${reasons.join('；')}`});
      }
    }
    return report;
  }

  function calculate(input) {
    return prepare(input).bySku;
  }

  return {calculate, prepare, canIdentifyGroups, isUS, quantity, sumUnits, unitsForRows, salesForScope};
});
