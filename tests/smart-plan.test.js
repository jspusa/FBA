const test = require('node:test');
const assert = require('node:assert/strict');
const {create, split} = require('../smart-plan.js');

const headers = ['SKU','供貨天數','總箱數','入庫計畫','補貨箱數建議','EXPIRE','QTY','箱入數','同 ASIN 合計銷量','同 ASIN 平均日銷'];
const row = (sku, overrides = {}) => headers.map(header => ({
  SKU:sku, '供貨天數':30, '總箱數':10, '入庫計畫':'', '補貨箱數建議':5,
  EXPIRE:'12/31/2099', QTY:10, '箱入數':12, '同 ASIN 合計銷量':60, '同 ASIN 平均日銷':2,
  ...overrides,
})[header]);
const candidate = (sku, overrides = {}) => ({sku,boxes:5,units:60,expiry:'12/31/2099',source:'補貨建議',...overrides});
const sheetsFor = rows => ({'主工作表':{headers:headers.slice(),rows}});

test('keeps all 28 safe candidates in priority order and splits 25 plus 3', () => {
  const skus = Array.from({length:28},(_,i)=>`SKU-${i}`);
  const result = create({sheets:sheetsFor(skus.map(sku=>row(sku))),candidates:skus.map(sku=>candidate(sku))});
  assert.deepEqual(result.rows.map(item=>item.sku),skus);
  assert.deepEqual(split(result.rows).map(batch=>batch.length),[25,3]);
  assert.deepEqual(split(result.rows).flat().map(item=>item.sku),skus);
  assert.equal(result.rows[0].days,30);
  assert.equal(result.rows[0].asinUnits,60);
  assert.equal(result.rows[0].dailyUnits,2);
});

test('same-ASIN groups warn without merging SKU inventory or changing candidate order', () => {
  const result = create({
    sheets:sheetsFor([row('A'),row('B',{'入庫計畫':7}),row('C')]),
    candidates:[candidate('B',{boxes:7,units:84}),candidate('A'),candidate('C')],
    asinBySku:new Map([['A','B0TEST0001'],['B','B0TEST0001'],['C','B0TEST0002']]),
  });
  assert.deepEqual(result.rows.map(item=>[item.sku,item.boxes,item.units]),[['B',7,84],['A',5,60],['C',5,60]]);
  assert.deepEqual(result.groups,[{asin:'B0TEST0001',skus:['B','A'],boxes:12}]);
});

test('all copies of a repeated candidate SKU are excluded, never silently deduplicated', () => {
  const result=create({sheets:sheetsFor([row('A'),row('B')]),candidates:[candidate('A'),candidate('B'),candidate('A')]});
  assert.deepEqual(result.rows.map(item=>item.sku),['B']);
  assert.equal(result.issues.filter(issue=>issue.sku==='A'&&/候選清單有重複/.test(issue.detail)).length,1);
});

test('duplicate main rows remain blocked even if the candidate list contains only one SKU row', () => {
  const result=create({sheets:sheetsFor([row('A'),row('A'),row('B')]),candidates:[candidate('A'),candidate('B')]});
  assert.deepEqual(result.rows.map(item=>item.sku),['B']);
  assert.ok(result.issues.some(issue=>issue.sku==='A'&&/主工作表有重複/.test(issue.detail)));
});

test('empty, control-character and unmatched candidate SKUs cannot be selected', () => {
  for(const sku of ['', '   ', 'A\nB', 'A\t', null, 123, 'UNKNOWN']) {
    const result=create({sheets:sheetsFor([row('A')]),candidates:[candidate(sku)]});
    assert.equal(result.rows.length,0);
    assert.ok(result.issues.some(issue=>issue.kind==='待核對'));
  }
});

test('calendar parsing rejects nonexistent or mismatched first-lot dates', () => {
  for(const expiry of ['n/a','02/30/2099','02/29/2099','13/01/2099','12/31/2098','60000']) {
    const result=create({sheets:sheetsFor([row('A')]),candidates:[candidate('A',{expiry})]});
    assert.equal(result.rows.length,0,expiry);
    assert.ok(result.issues.some(issue=>issue.kind==='效期異常'),expiry);
  }
  const result=create({sheets:sheetsFor([row('A',{EXPIRE:'02/30/2099'})]),candidates:[candidate('A',{expiry:'02/30/2099'})]});
  assert.equal(result.rows.length,0);
});

test('supported calendar and month-only formats match the same first lot', () => {
  for(const [stored,expiry] of [['3/28','2028-03-31'],['2028/02','02/29/2028'],['2028年2月29日','2/29/28'],['2099-12-31','12/31/2099']]) {
    const result=create({sheets:sheetsFor([row('A',{EXPIRE:stored})]),candidates:[candidate('A',{expiry})]});
    assert.equal(result.rows.length,1,stored);
    assert.equal(result.rows[0].expiry,expiry);
  }
});

test('Excel date serials are normalized only when backed by the numeric source cell', () => {
  const serial=60000;
  const expected=new Date(Date.UTC(1899,11,30)+serial*86400000).toISOString().slice(0,10);
  for(const stored of [serial,serial+0.5]) {
    const result=create({sheets:sheetsFor([row('A',{EXPIRE:stored})]),candidates:[candidate('A',{expiry:String(stored)})]});
    assert.equal(result.rows.length,1);
    assert.equal(result.rows[0].expiry,expected);
  }
  const stringSource=create({sheets:sheetsFor([row('A',{EXPIRE:'60000'})]),candidates:[candidate('A',{expiry:'60000'})]});
  assert.equal(stringSource.rows.length,0);
  const mismatch=create({sheets:sheetsFor([row('A',{EXPIRE:60000})]),candidates:[candidate('A',{expiry:'60001'})]});
  assert.equal(mismatch.rows.length,0);
});

test('a candidate cannot silently skip the first lot for a later expiry', () => {
  const sheet={headers:[...headers,'EXPIRE','QTY'],rows:[[...row('A'),'12/31/2100',10]]};
  const result=create({sheets:{'主工作表':sheet},candidates:[candidate('A',{expiry:'12/31/2100'})]});
  assert.equal(result.rows.length,0);
  assert.ok(result.issues.some(issue=>issue.kind==='效期異常'));
});

test('planned cartons and unit totals must match the SKU decision exactly', () => {
  for(const overrides of [{boxes:6,units:72},{boxes:4,units:48},{boxes:5.5,units:66},{units:61},{units:0},{boxes:-5,units:60}]) {
    const result=create({sheets:sheetsFor([row('A')]),candidates:[candidate('A',overrides)]});
    assert.equal(result.rows.length,0,JSON.stringify(overrides));
    assert.ok(result.issues.some(issue=>issue.kind==='待核對'));
  }
});

test('cannot exceed either the total stock or the first eligible lot', () => {
  for(const overrides of [{'總箱數':4},{QTY:4},{'入庫計畫':11}]) {
    const result=create({sheets:sheetsFor([row('A',overrides)]),candidates:[candidate('A')]});
    assert.equal(result.rows.length,0);
    assert.ok(result.issues.some(issue=>issue.kind==='庫存不足'));
  }
});

test('missing, negative and fractional inventory quantities are not rounded into safe stock', () => {
  for(const overrides of [{'箱入數':''},{'箱入數':0},{'箱入數':12.5},{'總箱數':-1},{'總箱數':'1,2'},{QTY:''},{QTY:10.5},{'入庫計畫':'?'}]) {
    const result=create({sheets:sheetsFor([row('A',overrides)]),candidates:[candidate('A')]});
    assert.equal(result.rows.length,0,JSON.stringify(overrides));
    assert.ok(result.issues.some(issue=>issue.kind==='待核對'));
  }
});

test('rejects missing QTY structure rather than borrowing a later lot quantity', () => {
  const sheet={headers:['SKU','供貨天數','總箱數','入庫計畫','補貨箱數建議','EXPIRE','EXPIRE','QTY','箱入數'],
    rows:[['A',30,10,'',5,'12/31/2099','12/31/2100',10,12]]};
  const result=create({sheets:{'主工作表':sheet},candidates:[candidate('A')]});
  assert.equal(result.rows.length,0);
  assert.ok(result.issues.some(issue=>/第一批 QTY/.test(issue.detail)));
});

test('Inventory structural diagnostics block only their SKU while duplicates are reported once', () => {
  const diagnostic={source:'Inventory',sku:'A',label:'箱數不一致',detail:'總箱數與效期 QTY 不一致。'};
  const result=create({sheets:sheetsFor([row('A'),row('B')]),candidates:[candidate('A'),candidate('B')],diagnostics:[diagnostic,{...diagnostic}]});
  assert.deepEqual(result.rows.map(item=>item.sku),['B']);
  assert.equal(result.issues.filter(issue=>issue.sku==='A').length,1);
});

test('global inventory column diagnostics stop automatic candidates until reviewed', () => {
  const result=create({sheets:sheetsFor([row('A'),row('B')]),candidates:[candidate('A'),candidate('B')],
    diagnostics:[{source:'Inventory',sku:'—',label:'QTY 欄缺漏',detail:'效期右側缺少 QTY。'}]});
  assert.equal(result.rows.length,0);
  assert.equal(result.issues[0].sku,'—');
});

test('file age and sales coverage notices remain warnings without blocking valid SKU plans', () => {
  const result=create({sheets:sheetsFor([row('A')]),candidates:[candidate('A')],diagnostics:[
    {source:'Inventory',sku:'—',label:'檔案日期',detail:'請確認日期。'},
    {source:'Business Report',sku:'A',label:'銷量未完整對應',detail:'銷量未知。'},
  ]});
  assert.equal(result.rows.length,1);
  assert.equal(result.issues.length,2);
  assert.equal(result.issues[1].kind,'銷量缺漏');
});

test('unknown sales stay null, measured zero stays zero, and neither changes candidate eligibility', () => {
  const result=create({sheets:sheetsFor([row('A',{'同 ASIN 合計銷量':'','同 ASIN 平均日銷':''}),row('B',{'同 ASIN 合計銷量':0,'同 ASIN 平均日銷':0})]),
    candidates:[candidate('A'),candidate('B')]});
  assert.equal(result.rows.length,2);
  assert.equal(result.rows[0].asinUnits,null);
  assert.equal(result.rows[0].dailyUnits,null);
  assert.equal(result.rows[1].asinUnits,0);
  assert.equal(result.rows[1].dailyUnits,0);
  assert.deepEqual(result.issues.filter(issue=>issue.kind==='銷量缺漏').map(issue=>issue.sku),['A']);
});

test('omitting Business Report still permits candidates and adds no invented missing-sales warning', () => {
  const sheet={headers:headers.slice(0,-2),rows:[row('A').slice(0,-2)]};
  const result=create({sheets:{'主工作表':sheet},candidates:[candidate('A')]});
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].asinUnits,null);
  assert.equal(result.rows[0].dailyUnits,null);
  assert.equal(result.issues.length,0);
});

test('exception sheets explain blocked and urgent stock without mixing their lots', () => {
  const sheets=sheetsFor([row('A'),row('URGENT')]);
  sheets['已過期']={headers,rows:[row('A',{EXPIRE:'01/01/2020'})]};
  sheets['效期拒入FBA']={headers,rows:[row('REJECTED')]};
  sheets['缺貨']={headers,rows:[row('EMPTY',{'總箱數':0})]};
  sheets['不足五箱']={headers,rows:[row('FEW',{'總箱數':3})]};
  sheets['未上架']={headers,rows:[row('UNLISTED')]};
  sheets['需儘速入庫']={headers,rows:[row('URGENT')]};
  const result=create({sheets,candidates:[candidate('A'),candidate('URGENT')]});
  assert.deepEqual(result.rows.map(item=>[item.sku,item.urgent]),[['A',false],['URGENT',true]]);
  for(const kind of ['效期異常','庫存不足','不足五箱','未上架','需儘速入庫']) assert.ok(result.issues.some(issue=>issue.kind===kind),kind);
  sheets['已過期'].rows.push(row('A'));
  const conflicting=create({sheets,candidates:[candidate('A')]});
  assert.equal(conflicting.rows.length,0);
  assert.ok(conflicting.issues.some(issue=>/同時出現在/.test(issue.detail)));
});

test('normal SKU rows with no recommendation are not reported as abnormal', () => {
  const result=create({sheets:sheetsFor([row('A',{'補貨箱數建議':0,EXPIRE:''}),row('B',{'補貨箱數建議':''})]),candidates:[]});
  assert.deepEqual(result,{rows:[],issues:[],groups:[]});
});

test('main rows with a real suggestion but no valid automatic candidate explain the blocker', () => {
  const result=create({sheets:sheetsFor([row('A',{'補貨箱數建議':4}),row('B',{EXPIRE:'bad'}),row('C',{QTY:2})]),candidates:[]});
  assert.ok(result.issues.some(issue=>issue.sku==='A'&&issue.kind==='不足五箱'));
  assert.ok(result.issues.some(issue=>issue.sku==='B'&&issue.kind==='效期異常'));
  assert.ok(result.issues.some(issue=>issue.sku==='C'&&issue.kind==='庫存不足'));
});

test('only safe candidate members form ASIN groups and untrusted ASIN text is ignored', () => {
  const result=create({sheets:sheetsFor([row('A'),row('B',{QTY:1}),row('C')]),candidates:[candidate('A'),candidate('B'),candidate('C')],
    asinBySku:new Map([['A','B0TEST0001'],['B','B0TEST0001'],['C','INVALID']])});
  assert.deepEqual(result.rows.map(item=>item.sku),['A','C']);
  assert.equal(result.rows[1].asin,'');
  assert.deepEqual(result.groups,[]);
});

test('split excludes chosen SKUs before batching and retains exact final remainders', () => {
  const rows=Array.from({length:53},(_,i)=>candidate(`SKU-${i}`));
  assert.deepEqual(split(rows).map(batch=>batch.length),[25,25,3]);
  const excluded=new Set(['SKU-0','SKU-25','SKU-52']);
  const batches=split(rows,excluded);
  assert.deepEqual(batches.map(batch=>batch.length),[25,25]);
  assert.deepEqual(batches.flat().map(item=>item.sku),rows.filter(item=>!excluded.has(item.sku)).map(item=>item.sku));
  assert.deepEqual(split(rows,new Set(rows.map(item=>item.sku))),[]);
  assert.deepEqual(split([]),[]);
});

test('frozen inputs remain unchanged and returned candidate objects are independent', () => {
  const sheets=sheetsFor([row('A')]), candidates=[candidate('A')];
  const input={sheets,candidates,asinBySku:new Map([['A','B0TEST0001']]),diagnostics:[]};
  const before=JSON.stringify(input);
  function freeze(value) { if(value&&typeof value==='object') { Object.values(value).forEach(freeze); Object.freeze(value); } }
  freeze(input);
  const result=create(input);
  assert.equal(JSON.stringify(input),before);
  result.rows[0].boxes=999;
  assert.equal(candidates[0].boxes,5);
});

test('empty input is harmless and the browser global is available without CommonJS', () => {
  assert.deepEqual(create(),{rows:[],issues:[],groups:[]});
  const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm');
  const browser=vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../smart-plan.js'),'utf8'),browser);
  assert.equal(typeof browser.FBASmartPlan.create,'function');
  assert.equal(typeof browser.FBASmartPlan.split,'function');
});
