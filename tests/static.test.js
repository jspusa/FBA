const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const htmlFiles = ['index.html', 'inbound-plan.html', 'shipment.html', 'sorter.html', 'email.html'];
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `Missing function ${name}`);
  const brace = source.indexOf('{', start);
  let depth = 0;
  for (let index = brace; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`Unterminated function ${name}`);
}

function loadInlineFunction(file, name, globals = {}) {
  const context = vm.createContext({ ...globals });
  vm.runInContext(`${extractFunction(read(file), name)};this.fn=${name};`, context, { filename: file });
  return context.fn;
}

test('all workflow pages load shared workspace behavior', () => {
  for (const file of htmlFiles) {
    const source = read(file);
    assert.match(source, /<script src="shared-workspace\.js(?:\?v=[^"]+)?"><\/script>/, file);
    assert.match(source, /<link rel="stylesheet" href="workspace-shell\.css"\s*\/>/, file);
    assert.match(source, /id="clearWorkspaceBtn"/, file);
  }
});

test('all six pages link to the tools tab immediately after shipping notification', () => {
  const files = [...htmlFiles, 'replenishment-tools.html'];
  const labels = ['補貨整合', '入庫計畫', '棧板擷取', 'FBA 整理', '出貨通知', '補貨工具'];
  for (const file of files) {
    const source = read(file);
    assert.equal((source.match(/aria-current="page"/g) || []).length, 1, file);
    const nav = source.match(/<nav class="top-tabs"[\s\S]*?<\/nav>/)?.[0] || '';
    const tabs = [...nav.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)].map(([, attrs, label]) => ({
      label, path: (attrs.match(/\bhref="([^"]+)"/)?.[1] || '').split('?')[0],
      active: /\baria-current="page"/.test(attrs),
    }));
    assert.deepEqual(tabs, labels.map((label, i) => ({ label, path: files[i], active: files[i] === file })), file);
  }
});

test('shared header keeps navigation centered and reset action green', () => {
  const source = read('workspace-shell.css');
  assert.match(source, /grid-template-columns:minmax\(210px,1fr\) auto minmax\(210px,1fr\)/);
  assert.match(source, /justify-self:center/);
  assert.match(source, /background:#e8f7ed!important/);
  assert.match(source, /color:#176b2c!important/);
});

test('FBA owns a stamped normal-light visual-system artifact', async () => {
  const source = read('workspace-shell.css');
  const { verifyVisualSystem } = await import('../scripts/visual-system-contract.mjs');
  const contract = verifyVisualSystem(source);
  assert.equal(contract.version, '1.0.0');
  assert.equal(contract.mode, 'normal-light');
  assert.match(contract.contentHash, /^[a-f0-9]{64}$/);
  assert.match(source, /--workspace-page:#f5f5f7/);
  assert.match(source, /@media\(prefers-reduced-motion:reduce\)/);
  assert.doesNotMatch(source, /fba-night|fba-door-transition|芝麻開門/);
});

test('workspace reset clears localStorage and IndexedDB', () => {
  const source = read('shared-workspace.js');
  assert.match(source, /localStorage\.removeItem/);
  assert.match(source, /const SORTER_DB = 'fba-workspace'/);
  assert.match(source, /indexedDB\.deleteDatabase\(SORTER_DB\)/);
});

test('inbound plan and email clear their linked page state together', () => {
  const source = read('shared-workspace.js');
  const inbound = read('inbound-plan.html');
  assert.match(source, /const LINKED_CLEAR_PAGES = \['inbound-plan\.html', 'email\.html'\]/);
  assert.match(source, /LINKED_CLEAR_PAGES\.includes\(PAGE\)/);
  assert.match(source, /localStorage\.removeItem\(`fba-workspace:form:\$\{page\}`\)/);
  assert.match(source, /formStateRequest\('readwrite', store => store\.delete\(page\)\)/);
  assert.match(source, /這兩頁的輸入與結果會一併清除，其他三頁會保留/);
  assert.match(source, /window\.FBAWorkspaceIsClearing = true/);
  assert.match(inbound, /if\(window\.FBAWorkspaceIsClearing\)return/);
});

test('workspace reset uses an accessible in-page confirmation instead of blocking native dialogs', () => {
  const source = read('shared-workspace.js');
  assert.doesNotMatch(source, /window\.confirm\(/);
  assert.match(source, /role="alertdialog"/);
  assert.match(source, /aria-modal="true"/);
  assert.match(source, /fba-confirm-cancel/);
  assert.match(source, /fba-confirm-accept/);
  assert.match(source, /event\.key === 'Escape'/);
});

test('email does not invent a truck count and reports its data source', () => {
  const source = read('email.html');
  assert.doesNotMatch(source, /id="truckCount"[^>]*value="5"/);
  assert.match(source, /id="workspaceSource"/);
});

test('email generator separates FBA and AWD messages and excludes departed recipients', () => {
  const source = read('email.html');
  assert.match(source, /id="buildFbaEmailBtn"[^>]*>產生FBA信件</);
  assert.match(source, /id="buildAwdEmailBtn"[^>]*>產生AWD信件</);
  assert.match(source, /\[For \$\{shipmentType\}\]/);
  assert.match(source, /maximum pallet height is 60 inches/);
  assert.match(source, /shipmentType==='AWD'/);
  assert.doesNotMatch(source, /ray\.chen@jasperpet\.com|>\s*Ray\s*</i);
  assert.match(source, /id="ccStatus"[^>]*>已預選 4 人</);
  const ccInputs = [...source.matchAll(/<input\b[^>]*data-cc="[^"]+"[^>]*>/g)].map(match => match[0]);
  assert.equal(ccInputs.filter(input => /\bchecked\b/.test(input)).length, 4);
  for (const address of ['jayden.hsu@jasperpet.com', 'grace.chen@jasperpet.com']) {
    const input = ccInputs.find(tag => tag.includes(`data-cc="${address}"`));
    assert.ok(input, `${address} is still available for manual selection`);
    assert.doesNotMatch(input, /\bchecked\b/);
    assert.match(input, /\bdata-no-persist\b/);
  }
});

test('email table cannot float beside the Outlook signature and leaves one blank line', () => {
  const source = read('email.html');
  assert.doesNotMatch(source, /<table class="email-table"[^>]*\salign="left"/);
  assert.match(source, /const signatureSpacer='<p style="margin:0;clear:both;line-height:1\.7;">&nbsp;<\/p>'/);
  assert.match(source, /\$\{table\}\$\{signatureSpacer\}<\/div>`/);
});

test('restock table exposes a yellow one-decimal AWD pallet audit', () => {
  const source = read('index.html');
  assert.match(source, /'入庫包數','AWD板數'/);
  assert.match(source, /if\(h==='AWD板數'\) return plannedCartons===''\?'':toNumber\(plannedCartons\)\/24/);
  assert.match(source, /h==='AWD板數'\)&&isNumericLike\(v\)\) return toNumber\(v\)\.toFixed\(1\)/);
  assert.match(source, /\.awd-pallet-column[^}]*background:#fef3c7!important/);
  assert.match(source, /AWD_HEADER_STYLE[^\n]*FDE68A/);
  assert.match(source, /AWD_CELL_STYLE[^\n]*FEF3C7/);
});

test('ordinary inbound users can toggle all current expiry rows without approving packaging or quantities', () => {
  const source = read('inbound-plan.html');
  assert.equal((source.match(/id="toggleAllExpiry"/g) || []).length, 1);
  assert.match(source, /event\.target\.closest\('#toggleAllExpiry'\)\)\{\s*toggleAllExpiryReviews\(\)/);
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, { classList: { toggle() {}, remove() {} } });
    return elements.get(id);
  };
  const rows = ['a', 'b'].map(rowKey => ({
    rowKey, sku:'SKU-'+rowKey, manualQuantity:null, quantity:12, units:6, boxes:2,
    packagingAssignment: { rowKey, reviewRequired:false, facts:{ unitsPerCarton:6, lengthIn:10, widthIn:8, heightIn:4, grossWeightLb:3 } },
  }));
  let ready = false, valid = true, saved;
  const app = vm.createContext({
    document:{ getElementById:get }, REVIEWED:{ a:true, removed:true },
    rowsData() { if (!valid) throw Error('效期無效'); return rows; },
    localStorage:{
      setItem(key, value) { assert.equal(key, 'fba-workspace:inbound-reviewed'); saved = JSON.parse(value); },
      removeItem() {},
    },
    AWD_INBOUND_KEY:'awd', hasAwdPalletHeader:()=>false, buildAwdPalletPlan:()=>({ready:true}),
    syncAwdInboundPayload() {}, syncAmazonReviewVisibility() {}, renderCatalogMissing() {},
    renderQuantityAudit:()=>({ allQtyOk:ready, mismatches:ready?[]:[{}] }),
    fmtExpiry:()=>'', escapeCatalogHtml:String, formatCount:String, formatUnitEstimate:String,
  });
  for (const name of ['merchantSkuHtml','packagingAssignmentHtml','saveReviewed','toggleReview','toggleAllExpiryReviews','renderPreview']) {
    vm.runInContext(extractFunction(source, name), app);
  }
  app.renderPreview();
  const selection = () => get('preview').innerHTML.match(/<button id="toggleAllExpiry"[^>]*aria-pressed="([^"]+)"/)?.[1];
  const previewHtml = () => get('preview').innerHTML;
  assert.doesNotMatch(previewHtml(), /包裝指派|data-packaging-review-key|packaging-badge/);
  assert.equal((previewHtml().match(/<th\b/g) || []).length, 11);
  assert.equal((previewHtml().match(/<td\b/g) || []).length, 11 * rows.length);
  const headerAction = () => get('preview').innerHTML.match(/<th class="review-confirm-column"[^>]*><div class="review-heading">已複查\s*<button id="toggleAllExpiry"[^>]*>([^<]+)<\/button><\/div><\/th>/)?.[1];
  assert.equal(headerAction(), '全選');
  assert.equal(selection(), 'mixed');
  app.toggleAllExpiryReviews();
  assert.deepEqual(saved, { a:true, b:true });
  assert.equal(headerAction(), '取消全選');
  assert.equal(selection(), 'true');
  assert.equal(get('exportBtn').disabled, true, 'quantity discrepancy still pending');
  ready = true;
  rows[0].packagingAssignment.reviewRequired = true;
  app.renderPreview();
  assert.match(previewHtml(), /<td><b class="merchant-sku">SKU-a<\/b><button [^>]*data-packaging-review-key="a"[^>]*>複查歷史包裝<\/button><\/td>/);
  assert.equal((previewHtml().match(/data-packaging-review-key/g) || []).length, 1);
  assert.equal((previewHtml().match(/<td\b/g) || []).length, 11 * rows.length);
  assert.equal(get('exportBtn').disabled, true, 'historical packaging still pending');
  rows[0].packagingAssignment.reviewRequired = false;
  app.renderPreview();
  assert.doesNotMatch(previewHtml(), /data-packaging-review-key/);
  assert.equal(get('exportBtn').disabled, false);
  app.toggleAllExpiryReviews();
  assert.deepEqual(saved, {});
  assert.equal(headerAction(), '全選');
  assert.equal(selection(), 'false');
  assert.equal(get('exportBtn').disabled, true);
  app.toggleReview('b', true);
  assert.match(get('reviewProgress').textContent, /1 \/ 2/);
  app.toggleAllExpiryReviews();
  assert.deepEqual(saved, { a:true, b:true });
  valid = false;
  app.renderPreview();
  assert.equal(headerAction(), undefined);
  assert.equal(get('exportBtn').disabled, true);
});

test('a previously exported notification survives retirement only for the exact verified draft', () => {
  const prior = { batchId:'current', planId:'p', part:1, parts:2, token:'token', status:'exported',
    revision:2, updatedAt:123, sourceValue:'original 800', signature:'checked' };
  const output = { ...prior, value:'verified 900' };
  const receipt = { batchId:'current', planId:'p', part:1, parts:2, updatedAt:123 };
  const saved = { 'fba-workspace:smart-context:v1':prior, 'fba-workspace:smart-notification:v1':output,
    'fba-workspace:smart-export:v1:p:1':receipt };
  const forEmail = loadInlineFunction('shared-workspace.js', 'priorExportForEmail', {
    batchMeta:{ id:'current' }, readJson:key=>saved[key],
  });
  const draft = { batchId:'current', value:'original 800' };
  assert.equal(forEmail(draft).value, 'verified 900');
  assert.equal(draft.value, 'original 800');
  assert.equal(forEmail({ ...draft, value:'edited' }).value, 'edited');
  assert.equal(forEmail({ ...draft, batchId:'older' }).value, draft.value);
  for (const [record, key, change] of [[prior,'status','pending'], [receipt,'part',2], [output,'revision',1],
    [output,'token','stale'], [output,'signature','changed'], [output,'sourceValue','different']]) {
    const original = record[key];
    record[key] = change;
    assert.equal(forEmail(draft), draft);
    record[key] = original;
  }
  delete saved['fba-workspace:smart-export:v1:p:1'];
  assert.equal(forEmail(draft), draft);
});

test('inbound plan switches downloads from the pasted AWD pallet header', () => {
  const source = read('inbound-plan.html');
  assert.match(source, /id="exportBtn"[^>]*>下載FBA檔案</);
  assert.match(source, /id="awdExportBtn"[^>]*>下載AWD檔案</);
  assert.match(source, /btn\.disabled=!baseReady\|\|isAwdMode/);
  assert.match(source, /awdBtn\.disabled=!baseReady\|\|!isAwdMode\|\|!awdPlan\.ready/);
  assert.doesNotMatch(source, /AWD 棧板確認|data-awd-carton-key|setAwdCartonChoice/);
  assert.match(source, /Create workflow – AWD template/);
  assert.match(source, /Palletized\?/);
  assert.match(source, /Boxes Per Pallet/);
  assert.match(source, /Number of pallets/);
});

test('AWD mode is selected only by an AWD pallet header', () => {
  const inboundColumnLayout = loadInlineFunction('inbound-plan.html', 'inboundColumnLayout', {
    splitLine: line => line.split('\t'),
    normalizeInboundHeader: value => String(value ?? '').trim().replace(/\s+/g, '').toUpperCase(),
  });
  assert.equal(inboundColumnLayout('SKU\t入庫計畫\t入庫包數\tEXPIRE').isAwd, false);
  const awd = inboundColumnLayout('SKU\t入庫計畫\t入庫包數\tAWD板數\tEXPIRE');
  assert.equal(awd.isAwd, true);
  assert.equal(awd.awd, 3);
});

test('embedded AWD download template retains the official sheet and columns', () => {
  const source = read('inbound-plan.html');
  const encoded = source.match(/const AWD_TEMPLATE_B64='([^']+)'/)?.[1];
  assert.ok(encoded, 'Missing embedded AWD template');
  const XLSX = require('../vendor/xlsx.full.min.js');
  const workbook = XLSX.read(Buffer.from(encoded, 'base64'), { type: 'buffer' });
  assert.deepEqual(workbook.SheetNames, ['Create workflow – AWD template']);
  const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1, raw: false });
  assert.deepEqual(rows[2].slice(0, 12).map(value => String(value).trim()), [
    'Merchant SKU', 'Quantity', 'Expiration date (MM/DD/YYYY)', 'Units per box',
    'Number of boxes', 'Box length (in)', 'Box width (in)', 'Box height (in)',
    'Box weight (lb)', 'Palletized?', 'Boxes Per Pallet', 'Number of pallets',
  ]);
  assert.equal(rows[3][9], 'Yes');
  assert.equal(rows[3][10], '24');
});

test('AWD pallet planning uses the pasted cartons without adjustment', () => {
  const buildAwdPalletPlan = loadInlineFunction('inbound-plan.html', 'buildAwdPalletPlan', {
    AWD_CARTONS_PER_PALLET: 24,
  });
  const pending = buildAwdPalletPlan([{ rowKey: 'row-1', sku: 'GTAL01', boxes: 50, units: 30, quantity: 1500 }]);
  assert.equal(pending.ready, false);
  assert.equal(pending.rows[0].boxes, 50);
  assert.equal(pending.rows[0].quantity, 1500);

  const exact = buildAwdPalletPlan([{ rowKey: 'row-1', sku: 'GTAL01', boxes: 48, units: 30, quantity: 1440 }]);
  assert.equal(exact.ready, true);
  assert.equal(exact.rows[0].boxes, 48);
  assert.equal(exact.rows[0].quantity, 1440);
  assert.equal(exact.rows[0].pallets, 2);
  assert.equal(exact.totalPallets, 2);
});

test('AWD email uses only the integer-pallet inbound plan', () => {
  const source = read('email.html');
  assert.match(source, /fba-workspace:awd-inbound:v1/);
  assert.match(source, /Pallets \(24 CTN\)/);
  assert.match(source, /data\.totalPallets/);
  assert.match(source, /資料包含 AWD板數且為整數板/);
});

test('AWD email rejects stale input and totals integer pallets', () => {
  const payload = {
    sourceValue: 'SKU\t入庫計畫\t入庫包數\tAWD板數\tEXPIRE\nGTAL01\t48\t1440\t2.0\t9/28',
    cartonsPerPallet: 24,
    rows: [{ sku: 'GTAL01', ctn: 48, quantity: 1440, expire: '9/28', pallets: 2 }],
  };
  const shipmentDataForType = loadInlineFunction('email.html', 'shipmentDataForType', {
    AWD_INBOUND_KEY: 'fba-workspace:awd-inbound:v1',
    localStorage: {
      getItem(key) {
        if (key === 'fba-workspace:awd-inbound:v1') return JSON.stringify(payload);
        if (key === 'fba-workspace:batch-meta') return '{}';
        return null;
      },
    },
    parseData: () => ({ rows: [], totalCtn: 0, totalQuantity: 0 }),
    parsePositiveInteger(value, label) {
      if (!Number.isInteger(Number(value)) || Number(value) < 1) throw new Error(label);
      return Number(value);
    },
  });
  const data = shipmentDataForType('AWD', payload.sourceValue);
  assert.equal(data.totalCtn, 48);
  assert.equal(data.totalQuantity, 1440);
  assert.equal(data.totalPallets, 2);
  assert.throws(() => shipmentDataForType('AWD', 'changed'), /AWD板數且為整數板/);
});

test('sorter summary is batch-scoped and invalidated when unverifiable', () => {
  const source = read('sorter.html');
  assert.match(source, /batchId:\s*currentBatchId\(\)/);
  assert.match(source, /localStorage\.removeItem\(SORTER_SUMMARY_KEY\)/);
  assert.match(source, /add\('warning'/);
  assert.match(source, /add\('error'/);
});

test('shipment calculator exposes validation status and configurable capacity', () => {
  const source = read('shipment.html');
  assert.match(source, /id="shipmentStatus"/);
  assert.match(source, /id="cartonsPerPallet"/);
  assert.match(source, /<script src="fba-core\.js"><\/script>/);
});

test('inline JavaScript is syntactically valid', () => {
  for (const file of htmlFiles) {
    const source = read(file);
    const scripts = [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
      .map((match) => match[1])
      .filter((script) => script.trim());
    scripts.forEach((script, index) => {
      assert.doesNotThrow(() => new vm.Script(script, { filename: `${file}:inline-${index + 1}` }));
    });
  }
});

test('restock page uses the shared Inventory column detector', () => {
  const source = read('index.html');
  assert.match(source, /<script src="fba-core\.js\?v=[^"]+"><\/script>/);
  assert.match(source, /window\.FBACore\.detectInventoryColumns\(headers,rows\)/);
  assert.doesNotMatch(source, /Inventory update 檔案缺欄位。/);
  assert.match(source, /缺少必要欄位：EXPIRE/);
});

test('prefilled inbound-plan cartons stay numeric in exported Excel', () => {
  const coerceCellValue = loadInlineFunction('index.html', 'coerceCellValue', {
    isNumericLike: (value) => !(value == null || value === '') && Number.isFinite(Number(String(value).replace(/,/g, '').trim())),
    toNumber: (value) => {
      if (value == null || value === '') return 0;
      const number = Number(String(value).replace(/,/g, '').trim());
      return Number.isFinite(number) ? number : 0;
    },
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(coerceCellValue('入庫計畫', 30))),
    { v: 30, t: 'n', z: '0' },
  );
});

test('under-five classification uses total eligible cartons, not the first expiry lot', () => {
  const source = read('index.html');
  const line = source.split('\n').find((candidate) => candidate.includes('underFive.push(eligibleRowStandard)'));
  assert.ok(line, 'Missing under-five classification branch');
  const expression = line.match(/if\((.*)\) underFive\.push\(eligibleRowStandard\)/)?.[1];
  assert.ok(expression, 'Unable to extract under-five classification expression');
  const classified = vm.runInNewContext(expression, {
    eligibleQty: 107,
    cappedToFirstExpiry: true,
    firstEligibleQty: 2,
  });
  assert.equal(classified, false);
});

test('email accepts an unambiguous headerless shipment row', () => {
  const parseData = loadInlineFunction('email.html', 'parseData', {
    parsePositiveInteger: (value, label) => {
      const raw = String(value ?? '').trim();
      const number = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isInteger(number) || number < 1) throw new Error(`${label}必須是正整數。`);
      return number;
    },
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseData('ATAL01\t30\t1260\t6/28'))),
    {
      rows: [{ sku: 'ATAL01', ctn: 30, quantity: 1260, expire: '6/28' }],
      totalCtn: 30,
      totalQuantity: 1260,
    },
  );
});

test('email keeps headered shipment parsing and rejects incomplete headers', () => {
  const parseData = loadInlineFunction('email.html', 'parseData', {
    parsePositiveInteger: (value, label) => {
      const raw = String(value ?? '').trim();
      const number = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isInteger(number) || number < 1) throw new Error(`${label}必須是正整數。`);
      return number;
    },
  });
  assert.equal(parseData('SKU\t入庫計畫\t入庫包數\tEXPIRE\nATAL01\t30\t1260\t6/28').totalQuantity, 1260);
  assert.throws(
    () => parseData('SKU\t入庫計畫\tEXPIRE\nATAL01\t30\t6/28'),
    /資料需要包含 SKU/,
  );
});

test('built-in catalog matches the exact 15-SKU facts for the checked release', () => {
  const source = read('inbound-plan.html');
  const document = JSON.parse(read('catalog/fba-product-catalog.snapshot.json'));
  const { catalog } = require('../product-catalog.js').createLegacyCatalog(document);
  const addedSkus = [
    '1AXXD002A0', '1GLTD011A0', '1MHTD017A0', '1MHTD027A0', '1MHTD037A0', '1MHTD047A0', '1MHTD057A0',
    '1VFPD010A0', '1VFPD018A0', '1VFPD050A0', '1VFPD058A0', '1VFRD010A0', '1VFSD010A0', '1VFSD018A0',
    '7ATRD013AB', '7ATSD010AB', '7ATSD017AB', '7ATSD019AB', '7GTBD013AB', '7GTBD017AB', '7GTBD037AB',
    '7GTBD053AB', '7GTBD057AB', '7GTPD013AB', '7GTPD017AB', '7GTPD037AB', '7GTPD053AB', '7GTPD057AB',
    '7GTRD013AB', '7GTRD017AB', '7GTRD037AB', '7GTSD013AB', '7GTSD017AB',
  ];
  const changedSkus = ['2026-09-02', '2026-09-21', '2026-10-29'].includes(document.catalogVersion) ? {
    GTP03: { units: 90, length: 20, width: 16, height: 12, weight: 24, source: 'AMZ 所有SKU' },
    GTPL03: { units: 24, length: 20, width: 16, height: 12, weight: 29, source: 'AMZ 所有SKU' },
    GTBL03: { units: 28, length: 20, width: 16, height: 12, weight: 33, source: 'AMZ 所有SKU' },
    GTRL03: { units: 28, length: 20, width: 16, height: 12, weight: 33, source: 'AMZ 所有SKU' },
    GTCL01: { units: 28, length: 20, width: 16, height: 12, weight: 33, source: 'AMZ 所有SKU' },
    GTAL01: { units: 30, length: 20, width: 16, height: 12, weight: 35, source: 'AMZ 所有SKU' },
    GTP05: { units: 90, length: 20, width: 16, height: 12, weight: 26, source: 'AMZ 所有SKU' },
    GTPL05: { units: 24, length: 20, width: 16, height: 12, weight: 29, source: 'AMZ 所有SKU' },
    GTB05: { units: 90, length: 20, width: 16, height: 12, weight: 26, source: 'AMZ 所有SKU' },
    GTBL05: { units: 24, length: 20, width: 16, height: 12, weight: 29, source: 'AMZ 所有SKU' },
    GTSL01: { units: 24, length: 20, width: 16, height: 12, weight: 29, source: 'AMZ 所有SKU' },
    GTPL01: { units: 24, length: 20, width: 16, height: 12, weight: 29, source: 'AMZ 所有SKU' },
    GTBL01: { units: 26, length: 20, width: 16, height: 12, weight: 31, source: 'AMZ 所有SKU' },
    GTRL01: { units: 22, length: 20, width: 16, height: 12, weight: 26, source: 'AMZ 所有SKU' },
    '1ABRD002A0': { units: 36, length: 20, width: 16, height: 12, weight: 32, source: 'AMZ 所有SKU' },
  } : {
    GTP03: { units: 100, length: 23, width: 14, height: 14, weight: 26, source: 'AMZ 所有SKU' },
    GTPL03: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTBL03: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTRL03: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTCL01: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTAL01: { units: 38, length: 20, width: 16, height: 16, weight: 44, source: 'AMZ 所有SKU' },
    GTP05: { units: 100, length: 23, width: 14, height: 14, weight: 29, source: 'AMZ 所有SKU' },
    GTPL05: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTB05: { units: 100, length: 23, width: 14, height: 14, weight: 29, source: 'AMZ 所有SKU' },
    GTBL05: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTSL01: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTPL01: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTBL01: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    GTRL01: { units: 30, length: 20, width: 16, height: 16, weight: 35, source: 'AMZ 所有SKU' },
    '1ABRD002A0': { units: 42, length: 20, width: 16, height: 12, weight: 37, source: 'AMZ 所有SKU' },
  };
  assert.ok(addedSkus.every((sku) => catalog[sku]), 'Missing one or more newly added SKUs');
  for (const [sku, product] of Object.entries(changedSkus)) {
    const actual = catalog[sku];
    assert.deepEqual(
      [actual.units, actual.length, actual.width, actual.height, actual.weight],
      [product.units, product.length, product.width, product.height, product.weight],
      sku,
    );
    assert.ok(actual.source, `${sku} must retain catalog provenance`);
  }
  assert.ok(Object.keys(catalog).length >= 307);
  assert.match(document.catalogVersion, /^(?:2026-08-28\.4|2026-09-02|2026-09-21|2026-10-29)$/);
  assert.equal(document.projection, 'fba-inbound');
  assert.match(source, /<script src="product-catalog\.js"><\/script>/);
  assert.match(source, /const BUILTIN_CATALOG_VERSION=BUILTIN_CATALOG_ADAPTER\.catalogVersion/);
});

test('catalog import loads the same persistent raw-file adapter used by Supply', () => {
  const source = read('inbound-plan.html');
  assert.match(source, /<script src="shared-product-catalog\.js"><\/script>/);
  assert.match(source, /SHARED_CATALOG_API\.saveToStorage\(payload,localStorage\)/);
  assert.match(source, /正式內建更新由發布流程完成/);
});

test('inbound rows load and preserve explicit packaging assignments through review and export', () => {
  const source = read('inbound-plan.html');
  const workspace = read('shared-workspace.js');
  assert.match(source, /<script src="packaging-assignment\.js"><\/script>/);
  assert.match(source, /<script src="inbound-row-identity\.js"><\/script>/);
  assert.match(source, /INBOUND_ROW_IDENTITIES\.reconcile/);
  assert.match(source, /rowKey=identity\.rowId/);
  assert.match(source, /PACKAGING_ASSIGNMENTS\.get\(rowKey\)/);
  assert.match(source, /PACKAGING_ASSIGNMENTS\.migrateLegacy/);
  assert.match(source, /candidates:owner\?\.candidates\|\|\[\]/);
  assert.match(source, /owner\?\.newWorkEligible/);
  assert.match(source, /PACKAGING_LEGACY_IMPORT_PENDING=Object\.keys\(PACKAGING_ASSIGNMENTS\.entries\(\)\)\.length===0\|\|INBOUND_ROW_IDENTITIES\.entries\(\)\.length===0/);
  assert.match(source, /packagingAssignment\.reviewRequired/);
  assert.match(source, /packagingAssignmentHtml\(r\.packagingAssignment\)/);
  assert.match(source, /merchantSkuHtml\(r\)/);
  assert.doesNotMatch(source, /class="packaging-newer"/);
  assert.match(source, /請先完成所有歷史包裝複查/);
  assert.match(workspace, /localStorage\.removeItem\('fba-workspace:packaging-assignments:v1'\)/);
  assert.match(workspace, /localStorage\.removeItem\('fba-workspace:inbound-row-identities:v1'\)/);
  assert.match(workspace, /localStorage\.removeItem\('fba-workspace:awd-inbound:v1'\)/);
});

test('newer packaging notice stays behind the clickable SKU with a plain-language explanation', () => {
  const merchantSkuHtml = loadInlineFunction('inbound-plan.html', 'merchantSkuHtml', {
    escapeCatalogHtml: value => String(value),
  });
  const ordinary = merchantSkuHtml({
    sku: 'GTB01',
    packagingAssignment: { newerAvailable: false },
  });
  assert.match(ordinary, />GTB01</);
  assert.doesNotMatch(ordinary, /<details/);

  const historical = merchantSkuHtml({
    sku: 'GTBL05',
    packagingAssignment: {
      kind: 'historical-imported',
      newerAvailable: true,
      currentPackagingVersion: '2026-08-28.4',
    },
  });
  assert.match(historical, /<details class="sku-packaging-details">/);
  assert.match(historical, /這不是錯誤，也不需要處理/);
  assert.match(historical, /2026-08-28\.4/);
  assert.match(historical, /不會自動替換/);
});

test('temporary product override blocks source conflicts instead of using first-row-wins', () => {
  const conflictCount = loadInlineFunction('inbound-plan.html', 'catalogConflictCount');
  assert.equal(conflictCount({ stats: { duplicateConflicts: 2 }, conflicts: [] }), 2);
  assert.equal(conflictCount({ stats: { sourceConflicts: 3 }, conflicts: [] }), 3);
  assert.equal(conflictCount({ stats: {}, conflicts: [{}, {}, {}, {}] }), 4);
  const source = read('inbound-plan.html');
  assert.match(source, /已拒絕臨時套用/);
  assert.doesNotMatch(source, /重複衝突已保留第一筆完整資料/);
});
