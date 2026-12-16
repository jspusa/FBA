const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Smart = require('../smart-handoff.js');
const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
function storage() {
  const map = new Map();
  return {getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key)};
}
const raw = `${Smart.header}\nTEST-SKU\t10\t800\t12/31/2028`;
const outputRows = [{sku: 'TEST-SKU', ctn: 10, quantity: 900, expire: '12/31/2028'}];
function fixture() {
  const local = storage(), session = storage();
  let batchId = 'batch-1', time = 1000;
  local.setItem('fba-workspace:batch-meta', JSON.stringify({id: batchId}));
  const controller = Smart.createController(local, session, () => batchId, () => ++time);
  const payload = {batchId, planId: 'a'.repeat(64), part: 1, parts: 2, value: raw, updatedAt: 100};
  function start(p = payload) { session.setItem(Smart.keys.incoming, JSON.stringify(p)); return controller.begin(controller.pending()); }
  function exported() {
    controller.observe(raw, 'selected-900-reviewed', true);
    const ticket = controller.capture(raw, 'selected-900-reviewed', true);
    controller.complete(ticket, outputRows, raw, 'selected-900-reviewed', true);
    return ticket;
  }
  return {local, session, controller, payload, start, exported, changeBatch: value => {batchId = value;}};
}

test('handoff validates the exact batch and TSV without consuming or replacing an unfinished draft', () => {
  const f = fixture();
  f.session.setItem(Smart.keys.incoming, JSON.stringify(f.payload));
  const pending = f.controller.pending();
  assert.equal(f.controller.needsConfirmation('unfinished existing input', pending), true);
  assert.ok(f.session.getItem(Smart.keys.incoming));
  assert.equal(f.controller.current(), null);
  assert.equal(f.controller.needsConfirmation(raw, pending), false);
  assert.throws(() => Smart.validate({...f.payload, batchId: 'another'}, 'batch-1'), /目前批次/);
  assert.throws(() => Smart.validate({...f.payload, part: 3}, 'batch-1'), /目前批次/);
  assert.throws(() => Smart.validate({...f.payload, value: `${Smart.header}\nSKU\t0\t800\t12/31/2028`}, 'batch-1'), /不完整/);
});

test('a smart FBA export records selected 900 rather than the originally pasted 800', () => {
  const f = fixture(); f.start(); f.exported();
  const state = Smart.notificationState(f.local, 'batch-1');
  assert.equal(state.ready, true);
  assert.match(state.value, /\t900\t/);
  assert.doesNotMatch(state.value, /\t800\t/);
  assert.equal(JSON.parse(f.local.getItem(Smart.receiptKey(f.payload))).part, 1);
  assert.equal(JSON.parse(f.local.getItem(Smart.keys.exported)).planId, f.payload.planId);
});

test('the real FBA Excel exporter publishes the same selected quantity to the notification', async () => {
  const f = fixture(); f.start(); f.controller.observe(raw, 'selected-900-reviewed', true);
  const cells = new Map(), ws = {rowCount: 4, getCell(a, b) {
    const key = b === undefined ? a : `${a}:${b}`;
    if (!cells.has(key)) cells.set(key, {style: {}});
    return cells.get(key);
  }};
  const status = {}, input = {value: raw}; let downloads = 0;
  const row = {sku: 'TEST-SKU', boxes: 10, quantity: 900, manualQuantity: 800, quantityMatches: false,
    selectedMode: 'formula', rowKey: 'row-1', units: 90, expiry: new Date('2028-12-31'),
    length: 20, width: 16, height: 12, weight: 40, packagingAssignment: {reviewRequired: false}};
  const html = source('inbound-plan.html');
  const code = html.slice(html.indexOf('async function exportExcel(){'), html.indexOf('async function createAwdTemplateWorkbook(){'));
  const context = vm.createContext({SMART_MODE: true, SMART_CONTROLLER: f.controller,
    ExcelJS: {Workbook: class {constructor() {this.xlsx = {load: async () => {}, writeBuffer: async () => new Uint8Array()}; this.worksheets = [ws];} getWorksheet() {return ws;}}},
    document: {getElementById: id => id === 'pasteInput' ? input : status, createElement: () => ({click() {downloads++;}})},
    rowsData: () => [row], REVIEWED: {'row-1': true}, hasAwdPalletHeader: () => false,
    smartSignature: () => 'selected-900-reviewed', smartRowsReady: () => true, fmtExpiry: () => '12/31/2028',
    b64ToArrayBuffer: () => [], TEMPLATE_B64: '', showSmartHandoff() {}, Blob: class {},
    URL: {createObjectURL: () => 'blob:test', revokeObjectURL() {}}, setTimeout() {}});
  vm.runInContext(code, context);
  assert.equal(await context.exportExcel(), true);
  assert.equal(cells.get('4:2').value, 900);
  assert.equal(cells.get('4:5').value, 10);
  assert.equal(downloads, 1);
  assert.match(Smart.notificationState(f.local, 'batch-1').value, /\t900\t/);
});

test('the actual cross-page loader never restores raw 800 over smart exported 900', () => {
  const f = fixture(); f.start(); f.exported();
  const field = {value: raw, dataset: {}, dispatchEvent() {}}, notice = {};
  const code = source('shared-workspace.js').split('  const applySharedInboundToEmail = () => {')[1].split('  const applySorterSummaryToEmail')[0];
  const context = vm.createContext({window: {FBASmartHandoff: Smart}, localStorage: f.local, batchMeta: {id: 'batch-1'},
    document: {getElementById: id => id === 'emailData' ? field : notice}, CustomEvent: class {},
    latestInboundPayload: () => ({value: raw, updatedAt: 999999})});
  const apply = vm.runInContext(`(() => {${code.slice(0, code.lastIndexOf('};'))}})`, context);
  apply(); assert.match(field.value, /\t900\t/); assert.equal(field.readOnly, true);
  field.value = raw; apply(); assert.match(field.value, /\t900\t/);
  f.controller.observe(raw, 'changed-selection', true); apply();
  assert.equal(field.value, ''); assert.match(notice.textContent, /重新核對/);
});

test('edits, changed choices and unchecked review invalidate only their smart part and cannot revive old output', () => {
  for (const [value, signature, ready] of [[raw.replace('800', '850'), 'selected-900-reviewed', true],
    [raw, 'selected-800-reviewed', true], [raw, 'selected-900-unreviewed', false]]) {
    const f = fixture(); f.start(); f.exported();
    f.controller.observe(value, signature, ready);
    assert.equal(Smart.notificationState(f.local, 'batch-1').ready, false);
    assert.equal(f.local.getItem(Smart.receiptKey(f.payload)), null);
    assert.equal(f.local.getItem(Smart.keys.exported), null);
    f.controller.observe(raw, 'selected-900-reviewed', true);
    assert.equal(Smart.notificationState(f.local, 'batch-1').ready, false);
  }
});

test('moving to the next smart part preserves prior receipts and a complete draft needs no overwrite prompt', () => {
  const f = fixture(); f.start(); f.exported();
  const second = {...f.payload, part: 2, value: raw.replace('TEST-SKU', 'OTHER-SKU')};
  assert.equal(f.controller.needsConfirmation(raw, second), false);
  f.start(second);
  assert.ok(f.local.getItem(Smart.receiptKey(f.payload)));
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, false);
  f.controller.observe(second.value, 'part-2', true);
  const ticket = f.controller.capture(second.value, 'part-2', true);
  f.controller.complete(ticket, [{...outputRows[0], sku: 'OTHER-SKU'}], second.value, 'part-2', true);
  f.controller.observe(second.value, 'part-2-unchecked', false);
  assert.ok(f.local.getItem(Smart.receiptKey(f.payload)));
  assert.equal(f.local.getItem(Smart.receiptKey(second)), null);
});

test('another batch, another tab owner and a change during export cannot reuse the old smart result', () => {
  const f = fixture(); f.start(); const ticket = f.exported();
  assert.equal(Smart.notificationState(f.local, 'batch-2').smart, false);
  f.controller.observe(raw, 'temporarily-changed', true);
  f.controller.observe(raw, 'selected-900-reviewed', true);
  assert.throws(() => f.controller.complete(ticket, outputRows, raw, 'selected-900-reviewed', true), /期間/);
  const other = Smart.createController(f.local, storage(), () => 'batch-1');
  other.begin({...f.payload, part: 2});
  assert.equal(f.controller.current(), null);
  assert.throws(() => f.controller.capture(raw, 'selected-900-reviewed', true), /其他分批/);
  f.changeBatch('batch-2');
  assert.equal(f.controller.current(), null);
});

function emailParser(f) {
  const html = source('email.html');
  const code = html.slice(html.indexOf('  function parseData(value)'), html.indexOf('  function buildEmail('));
  const context = vm.createContext({localStorage: f.local, AWD_INBOUND_KEY: 'fba-workspace:awd-inbound:v1',
    smartEmailState: () => Smart.notificationState(f.local, 'batch-1'),
    parsePositiveInteger: value => {const n = Number(value); if (!Number.isInteger(n) || n < 1) throw Error('bad count'); return n;}});
  vm.runInContext(code, context);
  return context.shipmentDataForType;
}
test('the real email parser rejects old smart 800, preserves ordinary FBA input and retains AWD rules', () => {
  const f = fixture(); f.start(); f.exported();
  const parse = emailParser(f), state = Smart.notificationState(f.local, 'batch-1');
  assert.equal(parse('FBA', state.value).totalQuantity, 900);
  assert.throws(() => parse('FBA', raw), /本次已輸出/);
  f.controller.observe(raw, 'changed', false);
  assert.throws(() => parse('FBA', state.value), /重新核對/);
  f.controller.leave();
  assert.equal(parse('FBA', raw).totalQuantity, 800);
  const awdValue = 'AWD source';
  f.local.setItem('fba-workspace:awd-inbound:v1', JSON.stringify({batchId: 'batch-1', sourceValue: awdValue,
    cartonsPerPallet: 24, rows: [{sku: 'AWD-SKU', ctn: 24, quantity: 2400, pallets: 1, expire: '12/31/2028'}]}));
  assert.equal(parse('AWD', awdValue).totalQuantity, 2400);
  assert.equal(parse('AWD', awdValue).totalPallets, 1);
  assert.throws(() => parse('AWD', 'changed'), /整數板/);
});

test('smart entry waits for completed workspace restoration and requires an explicit replacement action', () => {
  const f = fixture(); f.session.setItem(Smart.keys.incoming, JSON.stringify(f.payload));
  const input = {value: 'unfinished old draft', dispatchEvent() {}}, amazon = {value: 'old amazon', dispatchEvent() {}};
  let confirmation, message, rendered = 0;
  const html = source('inbound-plan.html');
  const code = html.slice(html.indexOf('function initializeSmartInbound(){'), html.indexOf('const PACKAGING_ASSIGNMENTS='));
  const context = vm.createContext({SMART_ROUTE: true, SMART_MODE: true, SMART_INITIALIZED: false, SMART_PENDING: true, SMART_VIEW_CONTEXT: null, SMART_CONTROLLER: f.controller, PACKAGING_BATCH_ID: 'batch-1', URLSearchParams,
    document: {getElementById: id => id === 'pasteInput' ? input : amazon}, localStorage: f.local, sessionStorage: f.session,
    window: {FBASmartHandoff: Smart, location: {search: '?smart=1'}}, Event: class {}, REVIEWED: {old: true}, QUANTITY_SELECTION: {old: 'manual'},
    QUANTITY_CHOICE_KEY: 'choices', saveReviewed() {}, renderPreview() {rendered++;},
    showSmartHandoff: (text, accept) => {message = text; confirmation = accept;}});
  vm.runInContext(code, context); context.initializeSmartInbound();
  assert.equal(input.value, 'unfinished old draft'); assert.match(message, /取代前請確認/);
  assert.equal(f.controller.current(), null); assert.equal(rendered, 0);
  confirmation(); assert.equal(input.value, raw); assert.equal(amazon.value, '');
  assert.equal(context.SMART_PENDING, false); assert.deepEqual(Object.keys(context.REVIEWED), []);
  assert.match(html, /addEventListener\('fba-workspace-restored',initializeSmartInbound\)/);
  assert.match(source('shared-workspace.js'), /\.finally\(\(\) => \{\s*window.dispatchEvent\(new CustomEvent\('fba-workspace-restored'/);
});

test('smart pages cannot resume a stale flash task, automatically approve, download, or open Amazon', async () => {
  const html = source('inbound-plan.html');
  const code = html.slice(html.indexOf('function currentFlashPayload(){'), html.indexOf('const INBOUND_DRAFT_KEY='));
  const context = vm.createContext({SMART_MODE: true, localStorage: {getItem() {throw Error('must not read flash');}},
    window: {open() {throw Error('must not open Amazon');}}});
  vm.runInContext(code, context);
  assert.equal(context.currentFlashPayload(), null);
  assert.equal(await context.continueFlashRestock({autoDownload: true}), false);
  await context.consumeFlashRestock();
});

function inboundPage(f, {value = raw, search = '', controller = f.controller} = {}) {
  const input = {value, readOnly: false, dispatchEvent() {}}, amazon = {value: '', dispatchEvent() {}};
  const messages = [], actions = []; let flashRuns = 0;
  const context = vm.createContext({SMART_ROUTE: search.includes('smart=1'), SMART_MODE: false, SMART_INITIALIZED: false,
    SMART_PENDING: search.includes('smart=1'), SMART_VIEW_CONTEXT: null, SMART_CONTROLLER: controller,
    PACKAGING_BATCH_ID: 'batch-1', URLSearchParams, localStorage: f.local, sessionStorage: f.session,
    window: {FBASmartHandoff: Smart, location: {search}, history: {replaceState() {}}}, Event: class {},
    document: {getElementById: id => id === 'pasteInput' ? input : amazon},
    REVIEWED: {}, QUANTITY_SELECTION: {}, QUANTITY_CHOICE_KEY: 'choices', saveReviewed() {},
    smartSignature: () => 'older-restored-checkboxes',
    showSmartHandoff: (message, action) => {messages.push(message); if (action) actions.push(action);},
    renderPreview: () => context.observeSmartPreview([{}], false), consumeFlashRestock: () => {flashRuns++;}});
  const html = source('inbound-plan.html');
  const observer = html.slice(html.indexOf('function observeSmartPreview('), html.indexOf('function showSmartHandoff('));
  const initializer = html.slice(html.indexOf('function initializeSmartInbound(){'), html.indexOf('const PACKAGING_ASSIGNMENTS='));
  vm.runInContext(observer + initializer, context);
  return {context, input, messages, actions, flashRuns: () => flashRuns};
}

test('revisiting the ordinary URL preserves exported 900, locks its source, and only a new review change invalidates it', () => {
  const f = fixture(); f.start(); f.exported();
  const secondTab = Smart.createController(f.local, storage(), () => 'batch-1');
  const page = inboundPage(f, {controller: secondTab});
  page.context.initializeSmartInbound();
  assert.equal(page.context.SMART_MODE, true);
  assert.equal(page.input.readOnly, true);
  assert.equal(page.flashRuns(), 0);
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, true);
  assert.match(Smart.notificationState(f.local, 'batch-1').value, /\t900\t/);
  assert.ok(f.local.getItem(Smart.receiptKey(f.payload)));
  page.context.observeSmartPreview([{}], false);
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, false);
});

test('a preserved smart plan is locked before asynchronous workspace restoration finishes', () => {
  const f = fixture(); f.start(); f.exported(); const input = {readOnly: false};
  const html = source('inbound-plan.html');
  const code = html.slice(html.indexOf('const SMART_ROUTE='), html.indexOf('function smartSignature('));
  const context = vm.createContext({window: {location: {search: ''}, FBASmartHandoff: Smart}, URLSearchParams,
    localStorage: f.local, sessionStorage: storage(), document: {getElementById: () => input}});
  vm.runInContext(code, context);
  assert.equal(vm.runInContext('SMART_PENDING && SMART_MODE && !SMART_INITIALIZED', context), true);
  assert.equal(input.readOnly, true);
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, true);
});

test('a different restored draft is read-only until explicitly switching to ordinary/AWD and does not erase smart output', () => {
  const f = fixture(); f.start(); f.exported();
  const page = inboundPage(f, {value: raw.replace('TEST-SKU', 'ANOTHER-SKU')});
  page.context.initializeSmartInbound();
  assert.equal(page.context.SMART_PENDING, true);
  assert.equal(page.input.readOnly, true);
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, true);
  page.context.switchToOrdinaryInbound();
  assert.equal(page.context.SMART_MODE, false);
  assert.equal(page.input.readOnly, false);
  assert.equal(Smart.notificationState(f.local, 'batch-1').smart, false);
  assert.ok(f.local.getItem(Smart.receiptKey(f.payload)), 'historical export receipt is retained');
});

test('an older tab or delayed overwrite confirmation cannot erase a newer smart export', () => {
  const f = fixture(); f.start(); f.exported();
  const stale = Smart.createController(f.local, storage(), () => 'batch-1');
  const seen = stale.resume(raw);
  f.controller.observe(raw, 'new-confirmation', true);
  const ticket = f.controller.capture(raw, 'new-confirmation', true);
  f.controller.complete(ticket, outputRows, raw, 'new-confirmation', true);
  stale.observe(raw, 'old-unchecked', false);
  assert.equal(stale.leave(), false);
  assert.throws(() => stale.begin({...f.payload, part: 2}, seen), /另一個分頁/);
  assert.equal(Smart.notificationState(f.local, 'batch-1').ready, true);
  assert.ok(f.local.getItem(Smart.receiptKey(f.payload)));

  const pending = fixture();
  pending.session.setItem(Smart.keys.incoming, JSON.stringify(pending.payload));
  const page = inboundPage(pending, {value: 'unfinished draft', search: '?smart=1'});
  page.context.initializeSmartInbound();
  const writer = Smart.createController(pending.local, storage(), () => 'batch-1');
  writer.begin({...pending.payload, part: 2}); writer.observe(raw, 'newer', true);
  writer.complete(writer.capture(raw, 'newer', true), outputRows, raw, 'newer', true);
  page.actions[0]();
  assert.match(page.messages.at(-1), /另一個分頁/);
  assert.equal(Smart.notificationState(pending.local, 'batch-1').context.part, 2);
  assert.equal(Smart.notificationState(pending.local, 'batch-1').ready, true);
});

test('changing the smart SKU or expiry cannot be exported under the original plan and part', () => {
  for (const changed of [raw.replace('TEST-SKU', 'OTHER-SKU'), raw.replace('12/31/2028', '01/31/2029')]) {
    const f = fixture(); f.start(); f.exported();
    f.controller.observe(changed, 'new-signature', true);
    assert.equal(f.controller.current().sourceValue, raw);
    assert.equal(f.controller.current().value, raw);
    assert.throws(() => f.controller.capture(changed, 'new-signature', true), /切換一般入庫/);
    assert.equal(f.local.getItem(Smart.receiptKey(f.payload)), null);
  }
});

test('only an explicitly requested new flash batch leaves smart mode; a stale flash does not', () => {
  for (const fresh of [false, true]) {
    const f = fixture(); f.start(); f.exported();
    f.local.setItem('fba-workspace:flash-restock', JSON.stringify({batchId: 'batch-1', autoDownload: true,
      value: raw, updatedAt: f.controller.current().updatedAt + (fresh ? 1 : -1)}));
    const page = inboundPage(f, {search: '?flash=1'});
    page.context.initializeSmartInbound();
    assert.equal(page.flashRuns(), fresh ? 1 : 0);
    assert.equal(page.context.SMART_MODE, !fresh);
    assert.equal(Smart.notificationState(f.local, 'batch-1').smart, !fresh);
    assert.ok(f.local.getItem(Smart.receiptKey(f.payload)));
  }
});
