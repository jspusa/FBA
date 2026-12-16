const test = require('node:test');
const assert = require('node:assert/strict');
const { calculate, validateSnapshot } = require('../shared-asin-coverage.js');

const heliumHeaders = ['ASIN', 'SKU', 'Marketplace', 'Fulfillment Type', 'Sellable Inventory', 'Inbound', 'FNSKU'];
const businessHeaders = ['(Parent) ASIN', '(Child) ASIN', 'SKU', 'Units Ordered', 'Units Ordered - B2B'];
const child = 'B0TEST0001';
const h = (sku, stock, inbound = 0, fnsku = '', market = 'amazon.com', channel = 'FBA', asin = child) => [asin, sku, market, channel, stock, inbound, fnsku];
const b = (sku, units, asin = child) => ['B0PARENT00', asin, sku, units, 99];
function group(stockRows = [h('FIRST', 600), h('SECOND', 600)], salesRows = [b('FIRST', 100), b('SECOND', 50)], extra = {}) {
  return calculate({heliumRows: [heliumHeaders, ...stockRows], businessRows: [businessHeaders, ...salesRows], periodDays: 30, ...extra})[0];
}

test('adds each US child SKU demand and counts a shared inventory balance once', () => {
  const r = group([h('FIRST', 600), h('SECOND', 600), h('FIRST', 600), h('FOREIGN', 500, 0, '', 'amazon.ca'), h('MERCHANT', 500, 0, '', 'amazon.com', 'MFN'), h('OTHERCHILD', 600, 0, '', 'amazon.com', 'FBA', 'B0TEST0002')], [b('FIRST', 100), b('SECOND', 50), b('FOREIGN', 10), b('MERCHANT', 50), b('OTHERCHILD', 70, 'B0TEST0002')]);
  assert.deepEqual(r.skus, ['FIRST', 'SECOND']);
  assert.equal(r.units, 150);
  assert.equal(r.sellableMax, 600);
  assert.equal(r.daysMin, 120);
  assert.equal(r.status, 'short');
});

test('uses trustworthy bounds, unrounded classification, and keeps inbound out of coverage', () => {
  const r = group([h('FIRST', 599, 8), h('SECOND', 601, 400)]);
  assert.equal(r.daysMin, 119.8);
  assert.equal(r.daysMax, 120.2);
  assert.equal(r.inboundMax, 400);
  assert.equal(r.inventoryConflict, true);
  assert.equal(r.status, 'review');
  assert.equal(group([h('FIRST', 3650), h('SECOND', 3650)]).status, 'long');
});

test('keeps missing and mixed-identity sales or inventory out of automatic decisions', () => {
  for (const rows of [[b('FIRST', 100)], [b('FIRST', 100), b('SECOND', 50), b('FIRST', 4, 'B0TEST0002')], [b('FIRST', 100), b('SECOND', 50), b('UNCONFIRMED', 5)]]) {
    const r = group(undefined, rows);
    assert.equal(r.status, 'review');
    assert.equal(r.units, null);
    assert.equal(r.daysMin, null);
  }
  const repeated = group(undefined, [b('FIRST', 100), b('SECOND', 50), b('SECOND', 50)]);
  assert.equal(repeated.units, 200);
  assert.equal(repeated.status, 'review');
  assert.equal(repeated.daysMin, null);
  assert.equal(group([h('FIRST', 600, 0, 'POOL1'), h('SECOND', 600, 0, 'POOL2')]).status, 'review');
  assert.equal(group([h('FIRST', ''), h('SECOND', 10)]).sellableMin, null);
  assert.equal(group(undefined, [b('FIRST', 0), b('SECOND', 0)]).units, 0);
  assert.equal(group(undefined, undefined, {periodDays: null}).daysMin, null);
});

function snapshot() {
  return { source: 'Seller Central fixture', marketplace: 'US', period_days: 31, rows: [
    {asin: child, sku: 'FIRST', fnsku: 'POOL1', units: 45, sellable: 400, inbound: 4},
    {asin: child, sku: 'SECOND', fnsku: 'POOL1', units: 55, sellable: 400, inbound: 4}
  ] };
}
test('an independently dated complete snapshot supplies all quantities for its cohort', () => {
  const r = group(undefined, undefined, {snapshot: snapshot()});
  assert.deepEqual([r.units, r.sellableMin, r.inboundMax, r.periodDays, r.daysMax], [100, 400, 4, 31, 124]);
  assert.equal(r.fnsku, 'POOL1');
  assert.equal(r.status, 'normal');
});

test('contradictory or incomplete snapshots yield review rather than an exact decision', () => {
  for (const amend of [d=>d.rows.pop(), d=>d.rows.push({...d.rows[0]}), d=>d.rows[0].fnsku='', d=>d.rows[0].fnsku='OTHER', d=>d.rows[0].sellable=430, d=>d.rows[0].fulfillment='FBM', d=>d.rows[0].units='--']) {
    const d = snapshot(); amend(d);
    const r = group(undefined, undefined, {snapshot: d});
    assert.equal(r.status, 'review');
    assert.equal(r.daysMin, null);
  }
  assert.throws(() => validateSnapshot({...snapshot(), marketplace:'JP'}), /美國/);
  assert.throws(() => validateSnapshot({...snapshot(), period_days:0}), /天數/);
});

test('keeps independently dated report estimates and detects explicit marketplace or fulfillment contradictions', () => {
  const d = snapshot();
  const r = group(undefined, undefined, {snapshot:d});
  assert.equal(r.snapshotUsed, true);
  assert.equal(r.reportEstimate.periodDays, 30);
  assert.equal(r.reportEstimate.units, 150);
  assert.equal(r.reportEstimate.daysMax, 120);
  assert.equal(r.reportEstimate.source, 'Helium 10 + Business Report');
  assert.equal(r.reportEstimate.snapshotUsed, false);
  assert.equal(r.reportEstimate.reportEstimate, null);
  for (const stock of [h('SECOND', 600, 0, '', 'amazon.ca', 'FBA'), h('SECOND', 600, 0, '', 'US', 'FBM')]) {
    const r = group([h('FIRST',600), stock],undefined,{snapshot:d});
    assert.equal(r.status, 'review');
    assert.match(r.reason, /站點或配送方式/);
  }
});

test('recognizes partial legacy sources and skips header-level guesses', () => {
  const {canIdentifyGroups} = require('../shared-asin-coverage.js');
  assert.equal(canIdentifyGroups([heliumHeaders],[businessHeaders]),true);
  assert.equal(canIdentifyGroups([heliumHeaders],[['SKU','ASIN','Units Ordered']]),false);
  assert.equal(canIdentifyGroups([['SKU','ASIN']],[businessHeaders]),false);
});

test('two-file batch reports missing Business Report without implying a sales period', () => {
  const r = group(undefined,undefined,{businessRows:[],periodDays:30});
  assert.equal(r.status,'review');
  assert.equal(r.units,null);
  assert.equal(r.periodDays,null);
  assert.equal(r.source,'Helium 10');
  assert.match(r.reason,/請匯入.*Business Report/);
  assert.doesNotMatch(r.reason,/填入.*天數/);
});

test('a snapshot or report SKU mapped to a different child cannot authorize a stock pool', () => {
  const other='B0TEST0002';
  const d=snapshot();
  d.rows[1].sku='NEW';
  const stocks=[h('FIRST',600,0,'','US','FBA',other)];
  for (const reports of [[],[b('FIRST',45,other)], [b('FIRST',45),b('NEW',55)]]) {
    const r=calculate({heliumRows:[heliumHeaders,...stocks],businessRows:[businessHeaders,...reports],periodDays:30,snapshot:d}).find(g=>g.asin===child);
    assert.equal(r.status,'review');
    assert.equal(r.daysMin,null);
    assert.match(r.reason,/FIRST.*子 ASIN/);
  }
  const r=group([h('FIRST',600),h('SECOND',600)],[b('FIRST',100,other),b('SECOND',50)]);
  assert.equal(r.status,'review');
  assert.match(r.reason,/FIRST.*子 ASIN/);
});

test('one report supplies sales to SKU rows and the independent audit using verified Helium identities', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const batch = analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120), h('SECOND', 120)],
    businessRows: [['SKU', 'Units Ordered'], ['FIRST', 180], ['SECOND', 120]],
    periodDays: 30,
  });
  for (const sku of ['FIRST', 'SECOND']) {
    assert.equal(batch.salesBySku.get(sku).units, 300);
    assert.equal(batch.salesBySku.get(sku).dailyUnits, 10);
  }
  assert.equal(batch.groups.length, 1);
  assert.equal(batch.groups[0].units, 300);
  assert.equal(batch.groups[0].daysMin, 12);
  assert.deepEqual(batch.groups[0].members.map(m => m.units), [180, 120]);
});

test('browser entry uses the same US sales when stock must be reviewed and another market has the same SKU', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const browser = vm.createContext({});
  for (const [, script] of html.matchAll(/<script src="(asin-sales\.js|shared-asin-coverage\.js)(?:\?[^"]*)?"><\/script>/g)) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', script), 'utf8'), browser);
  }
  const batch = browser.FBASharedAsin.analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120, 0, 'POOL1'), h('SECOND', 120, 0, 'POOL2')],
    businessRows: [[...businessHeaders, 'Marketplace ID'], [...b('FIRST', 180), 'US'], [...b('SECOND', 120), 'US'],
      [...b('FIRST', 800), 'CA']],
    periodDays: 15,
  });
  assert.equal(batch.salesBySku.get('FIRST').units, 300);
  assert.equal(batch.salesBySku.get('SECOND').dailyUnits, 20);
  assert.equal(batch.groups[0].status, 'review');
  assert.equal(batch.groups[0].daysMin, null);
  assert.match(batch.groups[0].reason, /FNSKU/);
  assert.doesNotMatch(batch.groups[0].reason, /重複銷量列/);
});

test('uncertain FNSKU or missing stock blocks coverage days without erasing known report sales', () => {
  for (const stock of [[h('FIRST', 120, 0, 'X'), h('SECOND', 120, 0, 'Y')],
    [h('FIRST', ''), h('SECOND', 120)]]) {
    const result = group(stock);
    assert.equal(result.units, 150);
    assert.equal(result.daysMin, null);
    assert.equal(result.daysMax, null);
    assert.equal(result.status, 'review');
  }
});

test('a distinct FBA subset or dated snapshot never replaces the all-SKU sales reference', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const fixture = {
    heliumRows: [heliumHeaders, h('FIRST', 600), h('SECOND', 600), h('SELLER', 70, 0, '', 'US', 'MFN')],
    businessRows: [businessHeaders, b('FIRST', 100), b('SECOND', 50), b('SELLER', 90)],
    periodDays: 30,
  };
  const batch = analyze({...fixture, snapshot: snapshot()});
  assert.equal(batch.salesBySku.get('FIRST').units, 240);
  assert.equal(batch.salesBySku.get('SECOND').dailyUnits, 8);
  const audit = batch.groups[0];
  assert.equal(audit.units, 100);
  assert.equal(audit.periodDays, 31);
  assert.equal(audit.reportEstimate.units, 150);
  assert.equal(audit.reportEstimate.periodDays, 30);
  assert.match(audit.reportEstimate.reason, /美國 FBA 銷量/);
});

test('a malformed quantity cannot produce a valid ASIN total or estimated days', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  for (const value of [',', '1,2', '1e3']) {
    const batch = analyze({
      heliumRows: [heliumHeaders, h('FIRST', 600), h('SECOND', 600)],
      businessRows: [businessHeaders, b('FIRST', 100), b('SECOND', value)],
      periodDays: 30,
    });
    assert.equal(batch.salesBySku.get('FIRST').units, null);
    assert.equal(batch.groups[0].daysMin, null);
  }
});

test('a foreign-only report retains the selected period without inventing US sales', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const batch = analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120), h('SECOND', 120)],
    businessRows: [[...businessHeaders, 'Marketplace ID'], [...b('FIRST', 50), 'CA']],
    periodDays: 14,
  });
  assert.equal(batch.periodDays, 14);
  assert.equal(batch.salesBySku.size, 0);
  assert.equal(batch.groups[0].daysMin, null);
});

test('report lines for one SKU use the same SKU subtotal and ASIN sales in both views', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const batch = analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120), h('SECOND', 120)],
    businessRows: [businessHeaders, b('FIRST', 100), b('FIRST', 80), b('SECOND', 120)],
  });
  assert.equal(batch.salesBySku.get('FIRST').units, 300);
  assert.equal(batch.groups[0].units, 300);
  assert.deepEqual(batch.groups[0].members.map(m => m.units), [180, 120]);
});

test('an incomplete merchant offer cannot erase the totals of a confirmed FBA subset', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const batch = analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120), h('SECOND', 120), h('SELLER', 70, 0, '', 'US', 'MFN')],
    businessRows: [businessHeaders, b('FIRST', 180), b('SECOND', 120)],
    periodDays: 30,
  });
  assert.equal(batch.salesBySku.get('FIRST').units, null);
  assert.equal(batch.salesBySku.get('SECOND').dailyUnits, null);
  assert.equal(batch.groups[0].units, 300);
  assert.equal(batch.groups[0].daysMin, 12);
  assert.match(batch.groups[0].reason, /美國 FBA 銷量/);
});

test('mixed fulfillment on one SKU keeps merchant sales out of the FBA stock estimate', () => {
  const {analyze} = require('../shared-asin-coverage.js');
  const batch = analyze({
    heliumRows: [heliumHeaders, h('FIRST', 120), h('SECOND', 120)],
    businessRows: [[...businessHeaders, 'Fulfillment Channel'],
      [...b('FIRST', 180), 'FBA'], [...b('FIRST', 60), 'MFN'], [...b('SECOND', 120), 'FBA']],
    periodDays: 30,
  });
  assert.equal(batch.salesBySku.get('FIRST').units, 360);
  assert.equal(batch.salesBySku.get('SECOND').dailyUnits, 12);
  assert.deepEqual(batch.groups[0].members.map(m => m.units), [180, 120]);
  assert.equal(batch.groups[0].units, 300);
  assert.equal(batch.groups[0].daysMin, 12);
  assert.match(batch.groups[0].reason, /美國 FBA 銷量/);
});
