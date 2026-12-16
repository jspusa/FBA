(function initSharedAsin(root, factory) {
  const commonJS = typeof module === 'object' && module.exports;
  const api = factory(commonJS ? require('./asin-sales.js') : root.FBAAsinSales);
  if (commonJS) module.exports = api;
  if (root) root.FBASharedAsin = api;
})(typeof globalThis === 'object' ? globalThis : this, function createSharedAsin(asinSales) {
  'use strict';

  const FBA = new Set(['fba', 'afn', 'amazon', 'amazon fulfilled', 'fulfilled by amazon', 'amazon 配送', '亞馬遜配送', '亚马逊配送']);
  const FBM = new Set(['fbm', 'mfn', 'merchant', 'fulfilled by merchant', 'merchant fulfilled', '自配送', '賣家配送', '卖家配送']);
  const text = value => String(value ?? '').trim();
  const normalized = value => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const {quantity, isUS, sumUnits} = asinSales;

  function indexBy(rows, key) {
    const result = new Map();
    for (const row of rows) {
      if (!result.has(row[key])) result.set(row[key], []);
      result.get(row[key]).push(row);
    }
    return result;
  }

  function bounds(values) {
    if (!values.length || values.some(value => value == null)) return [null, null];
    return [Math.min(...values), Math.max(...values)];
  }

  function validateSnapshot(doc) {
    if (!doc || typeof doc !== 'object' || !isUS(doc.marketplace)) throw new Error('Seller Central 快照須標示美國站 marketplace。');
    if (!quantity(doc.period_days)) throw new Error('Seller Central 快照的 period_days 須為正整數天數。');
    if (typeof doc.source !== 'string' || !text(doc.source) || !Array.isArray(doc.rows) || !doc.rows.length) {
      throw new Error('Seller Central 快照須有來源名稱 source 及非空白的 rows 清單。');
    }
    if (doc.rows.some(row => !row || typeof row !== 'object' || typeof row.asin !== 'string' || !text(row.asin) || typeof row.sku !== 'string' || !text(row.sku))) {
      throw new Error('Seller Central 快照每列須有子 ASIN 與 SKU。');
    }
    return doc;
  }

  function conflictingChild(asins, current) {
    if (!asins?.size) return false;
    return asins.size > 1 || (!asins.has('') && !asins.has(current));
  }

  function classify(lo, hi) {
    if (lo >= 1 && hi <= 120) return 'short';
    if (lo >= 730) return 'long';
    if (hi < 1 || (lo > 120 && hi < 730)) return 'normal';
    return 'review';
  }

  function getGroup(asin, stockRows, salesRows, snapshotRows, options) {
    const {periodDays, snapshot, stockAsins, salesAsins, snapshotAsins, hasBusiness, reportSource} = options;
    const stock = indexBy(stockRows, 'sku');
    const sales = indexBy(salesRows, 'sku');
    const confirmed = indexBy(snapshotRows, 'sku');
    const hasSnapshot = snapshotRows.length > 0;
    const blockers = new Set();
    const stockIssues = new Set();
    const notes = new Set();
    const members = [];
    const identities = new Set();
    const rawPoolIds = new Set();
    let completeFNSKU = true;
    const days = quantity(hasSnapshot ? snapshot.period_days : periodDays) || null;
    const candidates = new Set([...stock.keys(), ...sales.keys(), ...confirmed.keys()]);

    for (const sku of [...candidates].sort()) {
      const stockForSku = stock.get(sku) || [];
      const eligible = stockForSku.filter(r => isUS(r.market) && FBA.has(normalized(r.fulfillment)));
      const ambiguous = stockForSku.filter(r => (!r.market || isUS(r.market)) && !FBM.has(normalized(r.fulfillment)) && (!r.market || !FBA.has(normalized(r.fulfillment))));
      const report = sales.get(sku) || [];
      const observations = confirmed.get(sku) || [];

      // A domestic Business Report often omits marketplace and fulfillment. Use the
      // Helium rows to exclude offers known to exist only outside this US FBA pool.
      if (stockForSku.length && !eligible.length && !ambiguous.length) {
        const explicitUsFbaSale = report.some(r => isUS(r.market) && FBA.has(normalized(r.fulfillment)));
        if (!observations.length && !explicitUsFbaSale) continue;
        blockers.add(sku + ' 與 Helium 10 的站點或配送方式不一致。');
      }
      if (!eligible.length && !report.length && !observations.length && !ambiguous.length) continue;
      if (!hasSnapshot && !eligible.length) blockers.add(sku + ' 未確認為美國 FBA。');
      if (conflictingChild(stockAsins.get(sku), asin) || conflictingChild(salesAsins.get(sku), asin) || (eligible.length && stockForSku.some(r => isUS(r.market) && !FBA.has(normalized(r.fulfillment))))) {
        blockers.add(sku + ' 的子 ASIN 或配送方式不唯一。');
      }
      eligible.map(r => text(r.fnsku)).filter(Boolean).forEach(id => rawPoolIds.add(id));
      let units, sellable, inbound;
      if (hasSnapshot) {
        const record = observations[0] || {};
        if (!observations.length || (!eligible.length && !ambiguous.length && !report.length && stockRows.length + salesRows.length > 0)) {
          blockers.add(sku + ' 與本批來源的快照成員不一致。');
        }
        if ((snapshotAsins.get(sku)?.size || 0) > 1) blockers.add(sku + ' 在同一份快照對應多個子 ASIN。');
        if (observations.length > 1) blockers.add(sku + ' 的快照有重複列。');
        if (!isUS(record.marketplace ?? snapshot.marketplace) || !FBA.has(normalized(record.fulfillment ?? 'FBA'))) blockers.add(sku + ' 的快照未確認為美國 FBA。');
        units = quantity(record.units);
        sellable = [quantity(record.sellable)];
        inbound = [quantity(record.inbound)];
        if (text(record.fnsku)) identities.add(text(record.fnsku));
        else completeFNSKU = false;
      } else {
        if (report.some(r => r.fulfillment !== undefined && !FBA.has(normalized(r.fulfillment)))) {
          blockers.add(sku + ' 的報表銷量所屬子 ASIN 或配送方式待核。');
        }
        if (report.length > 1) blockers.add(sku + ' 的 Business Report 有重複銷量列。');
        units = report.length === 1 ? report[0].units : null;
        sellable = eligible.map(r => quantity(r.sellable));
        inbound = eligible.map(r => quantity(r.inbound));
        if (!eligible.length || eligible.some(r => !text(r.fnsku))) completeFNSKU = false;
        eligible.map(r => text(r.fnsku)).filter(Boolean).forEach(id => identities.add(id));
      }
      if (units === null) blockers.add(sku + ' 缺少可核對的銷量。');
      const [sellableMin, sellableMax] = bounds(sellable);
      const [inboundMin, inboundMax] = bounds(inbound);
      if (sellableMin === null) stockIssues.add(sku + ' 的可售庫存不明。');
      members.push({sku, units, sellableMin, sellableMax, inboundMin, inboundMax});
    }
    if (!asin || members.length < 2) return null;
    const allPoolIds = new Set([...identities, ...rawPoolIds]);
    if (allPoolIds.size > 1 || (hasSnapshot && !completeFNSKU)) stockIssues.add('FNSKU 不一致或快照缺少 FNSKU，須確認實際庫存池。');
    if (!hasSnapshot && !completeFNSKU) notes.add('依同子 ASIN 估算，可用 Seller Central 的 FNSKU 確認共用庫存。');

    const [sellableMin, sellableMax] = bounds(members.flatMap(m => [m.sellableMin, m.sellableMax]));
    const [inboundMin, inboundMax] = bounds(members.flatMap(m => [m.inboundMin, m.inboundMax]));
    const inventoryConflict = sellableMin !== sellableMax;
    if (inventoryConflict) {
      if (hasSnapshot) stockIssues.add('同一份 Seller Central 快照的共用可售數量不一致。');
      else notes.add('Helium 10 可售庫存有差異，以最低至最高值估算。');
    }
    if (inboundMin === null || inboundMin !== inboundMax) notes.add('入庫量有差異或缺漏，分配前須核對。');
    // Reuse the report total. Only a separate snapshot or a narrower US FBA
    // cohort needs a different subtotal, never a sum of the repeated SKU cells.
    const reference = options.byAsin.get(asin);
    let units = null;
    if (hasSnapshot) {
      if (!blockers.size && !stockIssues.size) units = sumUnits(members.map(m => m.units));
    } else if (hasBusiness && !blockers.size) {
      if (!reference || reference.metric.units === null) {
        blockers.add('子 ASIN 身分或報表銷量不完整，須核對。');
      } else if (reference.memberUnits.size === members.length && members.every(m => reference.memberUnits.get(m.sku) === m.units)) {
        units = reference.metric.units;
      } else {
        units = sumUnits(members.map(m => m.units));
        notes.add('複核僅計入本組美國 FBA 銷量，範圍與主表的同 ASIN 合計不同。');
      }
    }
    let daysMin = null, daysMax = null, status = 'review';
    if (!hasSnapshot && !hasBusiness) notes.add('請匯入美國站 Business Report 以核對同一子 ASIN 的總銷量。');
    else if (!days) notes.add('須填入 Business Report 實際涵蓋天數。');
    if (units === 0) notes.add('期間明列合計銷量為 0，無法計算供貨天數。');
    if (!stockIssues.size && units > 0 && days && sellableMin !== null) {
      daysMin = sellableMin * days / units;
      daysMax = sellableMax * days / units;
      status = classify(daysMin, daysMax);
      if (status === 'review') notes.add('供貨天數範圍跨越補貨門檻，請核對共用可售數量。');
    }
    return {
      asin, skus: members.map(m => m.sku), members, fnsku: completeFNSKU && allPoolIds.size === 1 ? [...allPoolIds][0] : null,
      units, sellableMin, sellableMax, inboundMin, inboundMax, daysMin, daysMax, status,
      source: hasSnapshot ? snapshot.source.trim() : reportSource,
      periodDays: days, snapshotUsed: hasSnapshot, reportEstimate: null, inventoryConflict, reason: [...blockers, ...stockIssues, ...notes].join(' '),
    };
  }

  function asinSetsBySku(rows) {
    return new Map([...indexBy(rows, 'sku')].map(([sku, entries]) => [sku, new Set(entries.map(r => r.asin))]));
  }

  function analyze(input = {}) {
    const {snapshot} = input;
    const report = asinSales.prepare(input);
    const {helium, byAsin, periodDays, hasBusiness} = report;
    const business = report.business.filter(r => !FBM.has(normalized(r.fulfillment)));
    const confirmed = snapshot == null ? [] : validateSnapshot(snapshot).rows.map(row => ({...row, asin: text(row.asin).toUpperCase(), sku: text(row.sku)}));
    const stock = indexBy(helium, 'asin'), sales = indexBy(business, 'asin'), snapshots = indexBy(confirmed, 'asin');
    const stockAsins = asinSetsBySku(helium.filter(r => !r.market || isUS(r.market)));
    const salesAsins = asinSetsBySku(business);
    const sources = [];
    if (helium.length) sources.push('Helium 10');
    if (hasBusiness) sources.push('Business Report');
    const options = {
      periodDays, byAsin, snapshot, stockAsins, salesAsins,
      snapshotAsins: asinSetsBySku(confirmed), hasBusiness, reportSource: sources.join(' + '),
    };
    const childAsins = new Set([...stock.keys(), ...sales.keys(), ...snapshots.keys()]);
    const groups = [];
    for (const asin of [...childAsins].filter(Boolean).sort()) {
      const stockRows = stock.get(asin) || [], salesRows = sales.get(asin) || [];
      const group = getGroup(asin, stockRows, salesRows, snapshots.get(asin) || [], options);
      if (!group) continue;
      if (group.snapshotUsed) group.reportEstimate = getGroup(asin, stockRows, salesRows, [], options);
      groups.push(group);
    }
    return {groups, salesBySku: report.bySku, periodDays};
  }

  function calculate(input) {
    return analyze(input).groups;
  }

  return {analyze, calculate, validateSnapshot, canIdentifyGroups: asinSales.canIdentifyGroups};
});
