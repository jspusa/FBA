const test = require('node:test');
const assert = require('node:assert/strict');
const { calculate } = require('../asin-sales.js');

const ASIN = 'B0TEST0001';
const OTHER_ASIN = 'B0TEST0002';
const heliumHeaders = ['SKU', 'ASIN'];
const businessHeaders = ['SKU', '(Child) ASIN', 'Units Ordered'];

test('adds all report siblings once per SKU and returns the same reference total', () => {
  const result = calculate({
    heliumRows: [heliumHeaders, ['A', ASIN], ['A', ASIN], ['B', ASIN]],
    businessRows: [businessHeaders, ['A', ASIN, 60], ['B', ASIN, 90], ['REPORT-ONLY', ASIN, 30]],
  });
  assert.ok(result instanceof Map);
  assert.deepEqual([...result.keys()], ['A', 'B', 'REPORT-ONLY']);
  for (const sku of result.keys()) {
    assert.equal(result.get(sku).asin, ASIN);
    assert.equal(result.get(sku).units, 180);
    assert.equal(result.get(sku).dailyUnits, 6);
    assert.equal(result.get(sku).periodDays, 30);
    assert.equal(result.get(sku).status, 'valid');
    assert.match(result.get(sku).note, /REPORT-ONLY/);
    assert.match(result.get(sku).note, /不可.*再次加總/);
  }
});

test('missing reports return no metrics even when Helium identifies members', () => {
  for (const businessRows of [undefined, [], [businessHeaders]]) {
    assert.equal(calculate({heliumRows: [heliumHeaders, ['A', ASIN]], businessRows}).size, 0);
  }
  assert.equal(calculate().size, 0);
});

test('known siblings with missing sales leave the total unknown and explain the subtotal', () => {
  const result = calculate({
    heliumRows: [heliumHeaders, ['A', ASIN], ['B', ASIN]],
    businessRows: [businessHeaders, ['A', ASIN, 60]],
  });
  for (const sku of ['A', 'B']) {
    assert.equal(result.get(sku).units, null);
    assert.equal(result.get(sku).dailyUnits, null);
    assert.equal(result.get(sku).status, 'partial');
    assert.match(result.get(sku).note, /已知小計 60/);
    assert.match(result.get(sku).note, /缺少銷量：B/);
  }
});

test('measured zero is valid zero while an invalid duplicate cannot silently become zero', () => {
  const zero = calculate({businessRows: [businessHeaders, ['A', ASIN, 0], ['B', ASIN, '0']]}).get('A');
  assert.equal(zero.units, 0);
  assert.equal(zero.dailyUnits, 0);
  assert.equal(zero.status, 'valid');
  for (const invalid of ['', null, 'bad', -1, Infinity, NaN]) {
    const result = calculate({businessRows: [businessHeaders, ['A', ASIN, 10], ['A', ASIN, invalid], ['B', ASIN, 20]]});
    assert.equal(result.get('A').units, null);
    assert.equal(result.get('B').dailyUnits, null);
    assert.match(result.get('A').note, /已知小計 30/);
    assert.match(result.get('A').note, /銷量無效或不完整：A/);
  }
});

test('repeated Business SKU rows add while repeated Helium rows only identify one member', () => {
  const result = calculate({
    heliumRows: [heliumHeaders, ['A', ASIN], ['A', ASIN], ['B', ASIN]],
    businessRows: [['(Parent) ASIN', ...businessHeaders],
      ['B0PARENT01', 'A', ASIN, '1,200'], ['B0PARENT02', 'A', ASIN, 30], ['B0PARENT01', 'B', ASIN, 60]],
  });
  assert.equal(result.get('A').units, 1290);
  assert.equal(result.get('B').dailyUnits, 43);
  assert.match(result.get('A').note, /涵蓋 SKU（2）/);
  assert.match(result.get('A').note, /A：1230/);
});

test('explicit child takes precedence over plain ASIN and parent never merges children', () => {
  const result = calculate({businessRows: [['SKU', '(Parent) ASIN', '(Child) ASIN', 'ASIN', 'Units Ordered'],
    ['A', 'B0PARENT01', ASIN, OTHER_ASIN, 30], ['B', 'B0PARENT01', OTHER_ASIN, ASIN, 60]]});
  assert.equal(result.get('A').asin, ASIN);
  assert.equal(result.get('A').units, 30);
  assert.equal(result.get('B').asin, OTHER_ASIN);
  assert.equal(result.get('B').units, 60);
  const parentOnly = calculate({businessRows: [['SKU', '(Parent) ASIN', 'Units Ordered'], ['A', ASIN, 30]]}).get('A');
  assert.equal(parentOnly.asin, '');
  assert.equal(parentOnly.units, null);
  assert.equal(parentOnly.status, 'unknown');
  assert.match(parentOnly.note, /不能使用父 ASIN/);
});

test('plain ASIN and verified Helium identity are supported fallbacks for missing child', () => {
  const plain = calculate({businessRows: [['SKU', 'ASIN', 'Units Ordered'], ['A', ASIN.toLowerCase(), 30]]}).get('A');
  assert.equal(plain.asin, ASIN);
  assert.equal(plain.units, 30);
  const helium = calculate({heliumRows: [heliumHeaders, ['A', ASIN], ['B', ASIN]],
    businessRows: [['SKU', '(Parent) ASIN', 'Units Ordered'], ['A', OTHER_ASIN, 30], ['B', OTHER_ASIN, 60]]});
  assert.equal(helium.get('A').units, 90);
  const blankChild = calculate({businessRows: [['SKU', '(Child) ASIN', 'ASIN', 'Units Ordered'], ['A', '', ASIN, 30]]});
  assert.equal(blankChild.get('A').units, 30);
});

test('cross-source identity conflict makes both affected groups incomplete', () => {
  const result = calculate({
    heliumRows: [heliumHeaders, ['A', ASIN], ['B', ASIN], ['C', OTHER_ASIN]],
    businessRows: [businessHeaders, ['A', OTHER_ASIN, 100], ['B', ASIN, 20], ['C', OTHER_ASIN, 30]],
  });
  assert.equal(result.get('A').status, 'unknown');
  assert.equal(result.get('A').asin, '');
  for (const sku of ['A', 'B', 'C']) {
    assert.equal(result.get(sku).units, null);
    assert.equal(result.get(sku).dailyUnits, null);
  }
  assert.match(result.get('A').note, new RegExp(ASIN));
  assert.match(result.get('A').note, new RegExp(OTHER_ASIN));
  assert.match(result.get('B').note, /ASIN 身分衝突或無效：A/);
});

test('multiple ASINs within either source remain unknown and invalidate related totals', () => {
  for (const options of [
    {heliumRows: [heliumHeaders, ['A', ASIN], ['A', OTHER_ASIN]],
      businessRows: [businessHeaders, ['A', ASIN, 10], ['B', OTHER_ASIN, 20]]},
    {businessRows: [businessHeaders, ['A', ASIN, 10], ['A', OTHER_ASIN, 15], ['B', OTHER_ASIN, 20]]},
  ]) {
    const result = calculate(options);
    assert.equal(result.get('A').status, 'unknown');
    assert.equal(result.get('B').units, null);
  }
});

test('invalid identities are not hidden by fallback and affect all known related groups', () => {
  for (const invalid of ['INVALID', 'B0BAD-ASIN', 'B0TOOLONG001']) {
    const result = calculate({heliumRows: [heliumHeaders, ['A', ASIN]],
      businessRows: [businessHeaders, ['A', invalid, 10], ['B', ASIN, 20]]});
    assert.equal(result.get('A').status, 'unknown');
    assert.equal(result.get('A').units, null);
    assert.equal(result.get('B').units, null);
    assert.match(result.get('A').note, /無效 ASIN/);
  }
  const noIdentity = calculate({businessRows: [businessHeaders, ['A', '', 10]]}).get('A');
  assert.equal(noIdentity.status, 'unknown');
  assert.equal(noIdentity.asin, '');
});

test('uses actual report days and preserves fractional daily sales', () => {
  for (const periodDays of [14, 31, '14']) {
    const metric = calculate({businessRows: [businessHeaders, ['A', ASIN, 15]], periodDays}).get('A');
    assert.equal(metric.units, 15);
    assert.equal(metric.dailyUnits, 15 / Number(periodDays));
    assert.equal(metric.periodDays, Number(periodDays));
    assert.match(metric.note, new RegExp(`期間 ${periodDays} 天`));
  }
  for (const periodDays of [null, '', 0, -1, 1.5, Infinity, 'bad']) {
    const metric = calculate({businessRows: [businessHeaders, ['A', ASIN, 15]], periodDays}).get('A');
    assert.equal(metric.units, 15);
    assert.equal(metric.dailyUnits, null);
    assert.equal(metric.periodDays, null);
    assert.equal(metric.status, 'partial');
    assert.match(metric.note, /期間無效/);
  }
});

test('explicit foreign marketplaces are excluded and omitted marketplace stays in US workflow', () => {
  const result = calculate({
    heliumRows: [['SKU', 'ASIN', 'Marketplace'], ['A', ASIN, 'amazon.com'], ['FOREIGN', ASIN, 'amazon.ca']],
    businessRows: [['SKU', '(Child) ASIN', 'Units Ordered', 'Marketplace'],
      ['A', ASIN, 10, 'ATVPDKIKX0DER'], ['B', ASIN, 20, ''], ['FOREIGN', ASIN, 100, 'amazon.ca']],
  });
  assert.deepEqual([...result.keys()], ['A', 'B']);
  assert.equal(result.get('A').units, 30);
  assert.equal(calculate({businessRows: [['SKU', 'ASIN', 'Units Ordered', 'Marketplace'], ['A', ASIN, 30, 'JP']]}).size, 0);
});

test('ignores inventory, FNSKU and fulfillment when calculating sales reference', () => {
  const result = calculate({
    heliumRows: [['SKU', 'ASIN', 'Sellable Inventory', 'FNSKU', 'Fulfillment Type'],
      ['A', ASIN, null, 'FIRST', 'FBA'], ['B', ASIN, 100000, 'SECOND', 'MFN']],
    businessRows: [['SKU', '(Child) ASIN', 'Units Ordered', 'Fulfillment Type'],
      ['A', ASIN, 10, 'FBA'], ['B', ASIN, 20, 'MFN']],
  });
  assert.equal(result.get('A').units, 30);
  assert.equal(result.get('B').status, 'valid');
});

test('Chinese headers work and B2B subset columns are not counted separately', () => {
  const result = calculate({
    heliumRows: [['賣家 SKU', 'ASIN', '站點'], ['A', ASIN, '美國']],
    businessRows: [['賣家 SKU', '（子）ASIN', '已訂購單位數量', '已訂購單位數量 - B2B'], ['A', ASIN, 30, 900]],
  });
  assert.equal(result.get('A').units, 30);
});

test('frozen inputs are not changed and returned sibling metrics do not share mutable objects', () => {
  const heliumRows = [heliumHeaders.slice(), ['A', ASIN], ['B', ASIN]];
  const businessRows = [businessHeaders.slice(), ['A', ASIN, 30], ['B', ASIN, 60]];
  const before = JSON.stringify({heliumRows, businessRows});
  for (const rows of [heliumRows, businessRows]) { rows.forEach(Object.freeze); Object.freeze(rows); }
  const result = calculate(Object.freeze({heliumRows, businessRows}));
  assert.equal(JSON.stringify({heliumRows, businessRows}), before);
  result.get('A').units = 500;
  assert.equal(result.get('B').units, 90);
});

test('large cohorts have bounded notes but total every member', () => {
  const rows = Array.from({length: 40}, (_, i) => [`SKU-${i}`, ASIN, i]);
  const metric = calculate({businessRows: [businessHeaders, ...rows]}).get('SKU-0');
  assert.equal(metric.units, 780);
  assert.match(metric.note, /涵蓋 SKU（40）/);
  assert.match(metric.note, /等 40 項/);
  assert.ok(metric.note.length < 1000);
});

test('publishes the browser global without requiring CommonJS', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const browser = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../asin-sales.js'), 'utf8'), browser);
  assert.equal(typeof browser.FBAAsinSales.calculate, 'function');
  assert.equal(browser.FBAAsinSales.calculate({businessRows: [businessHeaders, ['A', ASIN, 30]]}).get('A').units, 30);
});
