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

test('keeps missing, duplicate and mixed-identity sales or inventory out of automatic decisions', () => {
  for (const rows of [[b('FIRST', 100)], [b('FIRST', 100), b('SECOND', 50), b('SECOND', 50)], [b('FIRST', 100), b('SECOND', 50), b('FIRST', 4, 'B0TEST0002')], [b('FIRST', 100), b('SECOND', 50), b('UNCONFIRMED', 5)]]) {
    const r = group(undefined, rows);
    assert.equal(r.status, 'review');
    assert.equal(r.units, null);
    assert.equal(r.daysMin, null);
  }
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
