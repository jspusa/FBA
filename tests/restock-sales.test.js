const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const XLSX = require('../vendor/xlsx.full.min.js');
const FBACore = require('../fba-core.js');

const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
function loadRestock(extra = {}) {
  const script = [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map(m => m[1]).find(s => s.includes('const REQUIRED_HELIUM_COLS'));
  const beforeBindings = script.slice(0, script.indexOf("    bindRestockDrop('dropHelium'"));
  assert.ok(beforeBindings.length > 1000);
  const exposed = ['state','parseBusinessReport','parseHelium','processInventory','businessMetric',
    'businessCoverage','businessCoverageText','salesCoverageNote','inboundMonthFormula',
    'createSheet','createExcelJsWorkbook','isHiddenOutputHeader','isHiddenOutputColumn','quickRestockRows','shouldHideSupplyRow','displayValue','addSharedCoverage','addAsinSales',
    'smartInputs','preflightChecks','validateInventoryFile','issueConfirmations','issueChoices'];
  const context = vm.createContext({window:{FBACore}, XLSX, console, ...extra});
  vm.runInContext(beforeBindings.replace('(function(){', 'globalThis.restock=(function(){') +
    `return {${exposed.join(',')}};})();`, context);
  return context.restock;
}
const businessHeaders = ['SKU','已訂購單位數量','訂購產品銷售額'];
const heliumHeaders = ['SKU','Days of Supply','Reorder Units','Sellable Inventory','Inbound'];
const inventoryRows = [[], ['SKU','總箱數','EXPIRE','QTY','箱入數'],
  ['SYNTH-KNOWN',10,'12/31/2099',10,12],['SYNTH-MISSING',10,'12/31/2099',10,12],['SYNTH-ZERO',10,'12/31/2099',10,12]];
function buildFixture(api) {
  const data = api.parseBusinessReport([businessHeaders,['SYNTH-KNOWN',30,'US$300'],['SYNTH-ZERO',0,'US$0']]).data;
  const helium = api.parseHelium([heliumHeaders,
    ['SYNTH-KNOWN',60,240,30,30],['SYNTH-MISSING',60,240,30,30],['SYNTH-ZERO',60,240,30,30]]);
  api.state.businessData = data;
  api.state.sheets = api.processInventory(helium,inventoryRows,{},data).sheets;
  return api.state.sheets['主工作表'];
}
function rowFor(sheet, sku) { return sheet.rows.find(row => row[0] === sku); }
function valueFor(sheet, sku, header) { return rowFor(sheet,sku)[sheet.headers.indexOf(header)]; }
function addressFor(sheet, sku, header) {
  return XLSX.utils.encode_cell({r:sheet.rows.indexOf(rowFor(sheet,sku))+1,c:sheet.headers.indexOf(header)});
}

// A lightweight ExcelJS-compatible model tests the exact production exporter,
// including its formula cache and column settings, without adding dependencies.
class FakeSheet {
  constructor(name) { this.name=name; this.cells=new Map(); this.columns=new Map(); this.rows=new Map(); }
  getCell(row,col) { const k=`${row}:${col}`; if(!this.cells.has(k)) this.cells.set(k,{}); return this.cells.get(k); }
  getColumn(col) { if(!this.columns.has(col)) this.columns.set(col,{}); return this.columns.get(col); }
  getRow(row) { if(!this.rows.has(row)) this.rows.set(row,{}); return this.rows.get(row); }
  mergeCells() {}
}
class FakeWorkbook {
  constructor() { this.calcProperties={}; this.sheets=[]; }
  addWorksheet(name) { const s=new FakeSheet(name); this.sheets.push(s); return s; }
}

test('audit coverage stays purple while SKU days and existing inventory colors retain their meanings', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}});
  const helium=api.parseHelium([heliumHeaders,['PLAIN',252,0,800,0],['EXPIRING',200,0,800,0],['SOLO',220,0,300,0],
    ['LONG',800,0,300,0],['CLEAR',60,240,30,0],['NEW',50,0,70,0],['UNKNOWN',85,0,300,0]]);
  const urgent=new Date();
  urgent.setDate(urgent.getDate()+220);
  const urgentDate=`${urgent.getMonth()+1}/${urgent.getDate()}/${urgent.getFullYear()}`;
  const newLot=new Date();
  newLot.setDate(10);
  newLot.setMonth(newLot.getMonth()+22);
  const newLotDate=`${newLot.getMonth()+1}/${newLot.getDate()}/${newLot.getFullYear()}`;
  const warehouse=[[],['SKU','總箱數','EXPIRE','QTY','箱入數'],
    ...['PLAIN','SOLO','LONG','CLEAR','UNKNOWN'].map(sku=>[sku,10,'12/31/2099',10,12]),
    ['EXPIRING',10,urgentDate,10,12],['NEW',10,newLotDate,10,12]];
  const group={asin:'B0SYNTH000',skus:['PLAIN','EXPIRING'],daysMin:40,daysMax:40,sellableMin:800,sellableMax:800,
    units:600,periodDays:30,status:'short',source:'test',reason:''};
  const unknown={asin:'B0SYNTH001',skus:['UNKNOWN','OFF-MAIN'],daysMin:null,daysMax:null,status:'review',reason:'缺少銷量'};
  api.state.sheets=api.processInventory(helium,warehouse,{},{},[group,unknown]).sheets;
  const main=api.state.sheets['主工作表'], raw=api.createSheet('主工作表',main,true);
  const workbook=api.createExcelJsWorkbook(), excel=workbook.sheets.find(sheet=>sheet.name==='主工作表');
  for(const [sku,header,expected] of [
    ['PLAIN','供貨天數',undefined], ['PLAIN','SKU',undefined], ['EXPIRING','供貨天數','FFF2CC'],
    ['EXPIRING','SKU','FFF2CC'], ['SOLO','供貨天數',undefined], ['UNKNOWN','供貨天數',undefined],
    ['LONG','SKU','FECACA'], ['CLEAR','SKU','C6EFCE'], ['NEW','SKU','DBEAFE']
  ]){
    const r=main.rows.indexOf(rowFor(main,sku))+2, c=main.headers.indexOf(header)+1;
    assert.ok(c>0,header);
    assert.equal(raw[addressFor(main,sku,header)].s.fill?.fgColor?.rgb,expected,`${sku} / ${header} in SheetJS`);
    assert.equal(excel.getCell(r,c).fill?.fgColor?.argb.slice(-6),expected,`${sku} / ${header} in ExcelJS`);
  }
  assert.equal(main.headers.includes('可供天數'),false);
  assert.equal(valueFor(main,'PLAIN','供貨天數'),252);
  assert.equal(valueFor(main,'EXPIRING','供貨天數'),200);
  const days=main.headers.indexOf('供貨天數')+1;
  const unknownRow=main.rows.indexOf(rowFor(main,'UNKNOWN'))+2;
  assert.equal(excel.getCell(unknownRow,days).value,85);
  assert.equal(excel.getCell(unknownRow,days).note,undefined);
  assert.equal(excel.getRow(unknownRow).hidden,false);
  assert.equal(api.shouldHideSupplyRow(main,rowFor(main,'PLAIN')),true);
  const audit=api.state.sheets['共用庫存複核'];
  const auditRaw=api.createSheet('共用庫存複核',audit);
  const auditExcel=workbook.sheets.find(sheet=>sheet.name==='共用庫存複核');
  const auditDays=audit.headers.indexOf('可供天數');
  for(const [asin,expected] of [['B0SYNTH000',40],['B0SYNTH001','待核對']]){
    const index=audit.rows.findIndex(row=>row[0]===asin);
    const cell=auditRaw[XLSX.utils.encode_cell({r:index+1,c:auditDays})];
    const excelCell=auditExcel.getCell(index+2,auditDays+1);
    assert.equal(cell.v,expected);
    assert.equal(cell.s.fill.fgColor.rgb,'F3E8FF');
    assert.equal(excelCell.value,expected);
    assert.equal(excelCell.fill.fgColor.argb,'FFF3E8FF');
    assert.match(excelCell.note,asin==='B0SYNTH001'?/待核對.*缺少銷量/:/可供 40.00 天/);
  }
});

test('Business Report preserves Chinese units and merges repeated SKU rows, not B2B columns', () => {
  const api=loadRestock();
  const rows=[['SKU','已訂購單位數量','訂購商品數量 - B2B','訂購產品銷售額'],
    ['SYNTH-A','1,234',999,'US$2,468.00'],['SYNTH-A',6,10,'US$12.00']];
  const result=api.parseBusinessReport(rows);
  assert.equal(result.rawRows,2); assert.equal(result.data['SYNTH-A'].units,1240);
  assert.equal(result.data['SYNTH-A'].sales,2480);
});
test('Business Report supports English and Simplified Chinese headers', () => {
  const api=loadRestock();
  for(const headers of [['SKU','Units Ordered','Ordered Product Sales'],['SKU','已订购单位数量','订购产品销售额']]) {
    assert.equal(api.parseBusinessReport([headers,['SYNTH-A',12,'$24']]).data['SYNTH-A'].units,12);
  }
});
test('missing SKU and a measured zero are not interchangeable', () => {
  const api=loadRestock(), data=api.parseBusinessReport([businessHeaders,['SYNTH-ZERO',0,'US$0']]).data;
  assert.equal(api.businessMetric('SYNTH-MISSING',data).units,null);
  assert.equal(api.businessMetric('SYNTH-ZERO',data).units,0);
  assert.equal(api.businessMetric('constructor',{}).units,null);
});
test('invalid or blank report units are rejected instead of silently becoming zero', () => {
  const api=loadRestock();
  for(const units of ['',null,'N/A','bad',-1]) assert.throws(()=>api.parseBusinessReport([businessHeaders,['SYNTH-A',units,'$10']]),/不能當成 0/);
});
test('coverage counts unique SKUs and reports unknown rather than inferred sales', () => {
  const api=loadRestock(), data=api.parseBusinessReport([businessHeaders,['SYNTH-A',6,'$60'],['SYNTH-B',0,'$0']]).data;
  const coverage=api.businessCoverage(data,['SYNTH-A','SYNTH-B','SYNTH-C','SYNTH-C']);
  assert.equal(coverage.expected,3); assert.equal(coverage.matched,2); assert.equal(coverage.totalUnits,6);
  assert.equal(coverage.zeroSales,1); assert.deepEqual(Array.from(coverage.missing),['SYNTH-C']);
  assert.match(api.businessCoverageText(coverage,'主工作表'),/1 個 SKU 未提供銷量，不能視為 0/);
});
test('restock month checks use real report units and preserve blank unknowns', () => {
  const api=loadRestock(), sheet=buildFixture(api);
  assert.equal(valueFor(sheet,'SYNTH-KNOWN','過去30天銷量'),30);
  assert.equal(valueFor(sheet,'SYNTH-KNOWN','入庫月數驗算'),6);
  assert.equal(valueFor(sheet,'SYNTH-MISSING','過去30天銷量'),'');
  assert.equal(valueFor(sheet,'SYNTH-MISSING','入庫月數驗算'),'');
  assert.equal(valueFor(sheet,'SYNTH-ZERO','過去30天銷量'),0);
  assert.equal(valueFor(sheet,'SYNTH-ZERO','入庫月數驗算'),'');
  assert.equal(valueFor(sheet,'SYNTH-MISSING','入庫計畫'),10);
});
test('monthly formulas guard missing, text and zero denominators', () => {
  const api=loadRestock(), sheet=buildFixture(api), formula=api.inboundMonthFormula(sheet.headers,2);
  assert.match(formula,/NOT\(ISNUMBER\(/); assert.match(formula,/<=0\),"",/);
  assert.equal(api.inboundMonthFormula(['SKU'],2),'');
});
test('SheetJS month formula caches are blank when there is no report row', () => {
  const api=loadRestock(), sheet=buildFixture(api), ws=api.createSheet('主工作表',sheet,true);
  const missing=ws[addressFor(sheet,'SYNTH-MISSING','入庫月數驗算')];
  assert.equal(missing.v,''); assert.equal(missing.t,'str'); assert.match(missing.f,/ISNUMBER/);
  assert.equal(ws[addressFor(sheet,'SYNTH-KNOWN','入庫月數驗算')].v,6);
});
test('ExcelJS exporter preserves unknown sales, blank caches and explanatory notes', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}}), sheet=buildFixture(api), wb=api.createExcelJsWorkbook();
  const ws=wb.sheets.find(s=>s.name==='主工作表');
  const cell=(sku,h)=>ws.getCell(sheet.rows.indexOf(rowFor(sheet,sku))+2,sheet.headers.indexOf(h)+1);
  assert.equal(cell('SYNTH-MISSING','過去30天銷量').value,null);
  assert.equal(cell('SYNTH-MISSING','入庫月數驗算').value.result,'');
  assert.equal(cell('SYNTH-ZERO','過去30天銷量').value,0);
  assert.equal(cell('SYNTH-ZERO','入庫月數驗算').value.result,'');
  assert.equal(cell('SYNTH-KNOWN','入庫月數驗算').value.result,6);
  assert.match(cell('SYNTH-MISSING','入庫月數驗算').note,/銷量未知而非 0/);
  assert.equal(wb.calcProperties.fullCalcOnLoad,true);
});
test('blank inbound plans do not export phantom zeros for units, AWD or months', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}}), sheet=buildFixture(api);
  const row=rowFor(sheet,'SYNTH-KNOWN');
  for(const h of ['入庫計畫','入庫包數','AWD板數','入庫月數驗算']) row[sheet.headers.indexOf(h)]='';
  const ws=api.createExcelJsWorkbook().sheets.find(s=>s.name==='主工作表');
  for(const h of ['入庫包數','AWD板數','入庫月數驗算']) {
    assert.equal(ws.getCell(sheet.rows.indexOf(row)+2,sheet.headers.indexOf(h)+1).value.result,'');
  }
});
test('AWD stays yellow with a one-decimal formula but is hidden by default in both exports', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}}), sheet=buildFixture(api), col=sheet.headers.indexOf('AWD板數');
  assert.equal(api.state.showAwd,false); assert.equal(api.isHiddenOutputColumn('主工作表',sheet.headers,col),true);
  const ws=api.createSheet('主工作表',sheet,true);
  assert.equal(ws['!cols'][col].hidden,true);
  const cell=ws[addressFor(sheet,'SYNTH-KNOWN','AWD板數')];
  assert.equal(cell.z,'0.0'); assert.match(cell.f,/\/24\)/); assert.equal(cell.s.fill.fgColor.rgb,'FEF3C7');
  assert.equal(api.createExcelJsWorkbook().sheets[0].getColumn(col+1).hidden,true);
  api.state.showAwd=true;
  assert.equal(api.isHiddenOutputColumn('主工作表',sheet.headers,col),false);
  assert.equal(api.createExcelJsWorkbook().sheets[0].getColumn(col+1).hidden,false);
});
test('omitting the optional Business Report still allows inventory processing', () => {
  const api=loadRestock(), helium=api.parseHelium([heliumHeaders,['SYNTH-KNOWN',60,240,30,30]]);
  const sheet=api.processInventory(helium,inventoryRows,{},{}).sheets['主工作表'];
  assert.ok(sheet.rows.length); assert.equal(sheet.headers.includes('過去30天銷量'),false);
  assert.equal(sheet.headers.includes('入庫月數驗算'),false);
});
test('UI exposes AWD toggle and coverage warnings without changing inbound-mode detection', () => {
  assert.match(source,/id="toggleAwdBtn"[^>]*aria-pressed="false"/);
  assert.match(source,/state\.showAwd=!state\.showAwd/);
  assert.match(source,/renderTable\(state.activeSheet\); createWorkbookFromState\(\)/);
  assert.match(source,/business-sales-coverage/);
  assert.match(source,/id="businessCoverageNotice"/);
  assert.match(source,/20260911-sales-fix/);
});

module.exports={loadRestock};

test('ASIN sales reference columns leave every existing SKU value and month formula unchanged', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}});
  const main=buildFixture(api);
  const before=JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(api.state.sheets).map(([name,sheet])=>[name,{headers:sheet.headers,rows:sheet.rows}]))));
  const metrics=new Map([
    ['SYNTH-KNOWN',{asin:'B0TEST0001',units:301,dailyUnits:301/30,note:'子 ASIN B0TEST0001，30 天合計 301 包；僅供參考，勿逐 SKU 重複加總。'}],
    ['SYNTH-MISSING',{asin:'B0TEST0002',units:null,dailyUnits:null,note:'缺少同 ASIN 的 SKU 銷量。'}],
    ['SYNTH-ZERO',{asin:'B0TEST0003',units:0,dailyUnits:0,note:'30 天明列銷量為 0。'}],
  ]);
  api.addAsinSales(api.state.sheets,metrics);
  for(const [name,sheet] of Object.entries(api.state.sheets)) {
    const original=before[name];
    const indices=sheet.headers.map((h,i)=>['同 ASIN 合計銷量','同 ASIN 平均日銷'].includes(h)?-1:i).filter(i=>i>=0);
    assert.deepEqual(JSON.parse(JSON.stringify(sheet.rows.map(row=>indices.map(i=>row[i])))),original.rows,name);
  }
  assert.equal(valueFor(main,'SYNTH-KNOWN','同 ASIN 合計銷量'),301);
  assert.equal(valueFor(main,'SYNTH-KNOWN','同 ASIN 平均日銷'),301/30);
  assert.equal(valueFor(main,'SYNTH-KNOWN','過去30天銷量'),30);
  assert.equal(valueFor(main,'SYNTH-KNOWN','入庫月數驗算'),6);
  assert.equal(valueFor(main,'SYNTH-MISSING','同 ASIN 合計銷量'),'');
  assert.equal(valueFor(main,'SYNTH-ZERO','同 ASIN 平均日銷'),0);
  const raw=api.createSheet('主工作表',main,true);
  const daily=raw[addressFor(main,'SYNTH-KNOWN','同 ASIN 平均日銷')];
  assert.equal(daily.v,301/30);
  assert.equal(daily.z,'0.00');
  assert.match(daily.c[0].t,/B0TEST0001/);
  assert.equal(api.displayValue('同 ASIN 平均日銷',301/30,'主工作表'),'10.03');
  assert.equal(api.displayValue('同 ASIN 平均日銷','','主工作表'),'待核對');
  assert.equal(api.isHiddenOutputHeader('同 ASIN 平均日銷'),false);
  const ws=api.createExcelJsWorkbook().sheets[0];
  const row=main.rows.indexOf(rowFor(main,'SYNTH-KNOWN'))+2;
  const exported=ws.getCell(row,main.headers.indexOf('同 ASIN 平均日銷')+1);
  assert.equal(exported.value,301/30);
  assert.equal(exported.numFmt,'0.00');
  assert.match(exported.note,/B0TEST0001/);
  const month=ws.getCell(row,main.headers.indexOf('入庫月數驗算')+1);
  assert.equal(month.value.result,6);
  assert.equal(month.value.formula,api.inboundMonthFormula(main.headers,row));
});

test('actual ASIN sales include off-warehouse siblings without changing stock batches or existing shared coverage', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}});
  const {analyze}=require('../shared-asin-coverage.js');
  const stock=[['SKU','Days of Supply','Reorder Units','Sellable Inventory','Inbound','ASIN','Marketplace','Fulfillment Type','FNSKU'],
    ['A',60,240,30,12,'B0TEST0001','US','FBA','FNSKU-A'],
    ['B',90,48,60,24,'B0TEST0001','US','FBA','FNSKU-B']];
  const sales=[['SKU','(Child) ASIN','Units Ordered','Ordered Product Sales'],
    ['A','B0TEST0001',180,1800],['B','B0TEST0001',120,600],['OFF-WAREHOUSE','B0TEST0001',1,7]];
  const warehouse=[[],['SKU','總箱數','EXPIRE','QTY','EXPIRE','QTY','箱入數'],
    ['A',12,'12/31/2099',10,'01/01/2020',2,12],['B',7,'12/31/2099',7,'','',12]];
  const helium=api.parseHelium(stock), business=api.parseBusinessReport(sales).data;
  const {groups,salesBySku}=analyze({heliumRows:stock,businessRows:sales,periodDays:30});
  const sheets=api.processInventory(helium,warehouse,{},business,groups).sheets;
  const before=JSON.stringify(sheets);
  const rawBusiness=JSON.stringify(business), rawHelium=JSON.stringify(helium.records);
  api.addAsinSales(sheets,salesBySku);
  assert.equal(valueFor(sheets['主工作表'],'A','同 ASIN 合計銷量'),301);
  assert.equal(valueFor(sheets['主工作表'],'B','同 ASIN 平均日銷'),301/30);
  assert.equal(valueFor(sheets['已過期'],'A','同 ASIN 合計銷量'),301);
  const withoutReferences=Object.fromEntries(Object.entries(sheets).map(([name,sheet])=>{
    if(!sheet.asinSales) return [name,sheet];
    const indices=sheet.headers.map((h,i)=>['同 ASIN 合計銷量','同 ASIN 平均日銷'].includes(h)?-1:i).filter(i=>i>=0);
    const project=row=>indices.map(i=>row[i]);
    const {asinSales,...original}=sheet;
    original.headers=indices.map(i=>sheet.headers[i]); original.rows=sheet.rows.map(project);
    if(sheet.groups) original.groups=sheet.groups.map(group=>({...group,rows:group.rows.map(project)}));
    return [name,original];
  }));
  assert.equal(JSON.stringify(withoutReferences),before);
  assert.equal(JSON.stringify(business),rawBusiness);
  assert.equal(JSON.stringify(helium.records),rawHelium);
});

test('omitting Business Report adds no ASIN reference columns', () => {
  const api=loadRestock(); buildFixture(api);
  const before=JSON.stringify(api.state.sheets);
  api.addAsinSales(api.state.sheets,new Map());
  assert.equal(JSON.stringify(api.state.sheets),before);
});

test('main sheet sorts and hides using original SKU days while audit retains independent estimates', () => {
  const api=loadRestock();
  const source=[['Z-LOWER',250],['OLD-SHORT',2],['A-SOLO',44],['NO-DAYS','']];
  const helium=api.parseHelium([heliumHeaders,...source.map(([sku,days])=>[sku,days,0,300,0])]);
  const warehouse=[[],['SKU','總箱數','EXPIRE','QTY','箱入數'],...source.map(([sku])=>[sku,10,'12/31/2099',10,12])];
  const groups=[
    {asin:'B0TEST0001',skus:['Z-LOWER','OFF1'],status:'short',daysMin:43.9,daysMax:47},
    {asin:'B0TEST0002',skus:['OLD-SHORT','OFF2'],status:'review',daysMin:119,daysMax:122}
  ];
  const sheets=api.processInventory(helium,warehouse,{},{},groups).sheets;
  const main=sheets['主工作表'], audit=sheets['共用庫存複核'];
  assert.deepEqual(Array.from(main.rows,row=>row[0]),['OLD-SHORT','A-SOLO','Z-LOWER','NO-DAYS']);
  assert.equal(valueFor(main,'Z-LOWER','供貨天數'),250);
  assert.equal(valueFor(main,'OLD-SHORT','供貨天數'),2);
  assert.equal(valueFor(main,'NO-DAYS','供貨天數'),'');
  assert.equal(main.headers.includes('可供天數'),false);
  assert.equal(api.shouldHideSupplyRow(main,rowFor(main,'OLD-SHORT')),false);
  assert.equal(api.shouldHideSupplyRow(main,rowFor(main,'Z-LOWER')),true);
  assert.deepEqual(Array.from(audit.rows,row=>row[0]),['B0TEST0001','B0TEST0002']);
  assert.equal(audit.rows[0][audit.headers.indexOf('可供天數')],'43.9–47');
  assert.equal(audit.rows[1][audit.headers.indexOf('可供天數')],'119–122');
  assert.equal(audit.sharedCoverage.get('B0TEST0002').decision,'待核對');
});

test('both workbook exporters preserve SKU days and month formulas alongside independent audit evidence', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}});
  const helium=api.parseHelium([heliumHeaders,['LISTED',252,0,800,0],['OTHER',50,0,800,0],['SOLO',60,84,60,0]]);
  const warehouse=[[],['SKU','總箱數','EXPIRE','QTY','箱入數'],['LISTED',10,'12/31/2099',10,12],['SOLO',10,'12/31/2099',10,12]];
  const business=api.parseBusinessReport([businessHeaders,['LISTED',111,555],['OTHER',439,5000],['SOLO',100,800]]).data;
  const report={periodDays:31,units:551,sellableMin:800,sellableMax:811,daysMin:800*31/551,daysMax:811*31/551,source:'Business Report + Helium 10',reason:'庫存讀值有差異'};
  const short={asin:'B0TEST0001',skus:['LISTED','OTHER'],members:[{sku:'LISTED',units:111},{sku:'OTHER',units:439}],fnsku:'B0TEST0001',
    units:550,sellableMin:800,sellableMax:800,inboundMin:0,inboundMax:0,daysMin:800*30/550,daysMax:800*30/550,
    status:'short',source:'Seller Central',reason:'',periodDays:30,reportEstimate:report};
  api.state.businessData=business;
  const sheets=api.processInventory(helium,warehouse,{},business,[short]).sheets;
  api.state.sheets=sheets;
  const main=sheets['主工作表'], audit=sheets['共用庫存複核'], extra=sheets['未使用SKU'], sku='LISTED';
  assert.equal(valueFor(main,sku,'供貨天數'),252);
  assert.equal(valueFor(main,sku,'補貨箱數建議'),0);
  assert.deepEqual(Array.from(main.headers.slice(0,2)),['SKU','供貨天數']);
  for(const sheet of Object.values(sheets)) assert.equal(sheet.headers.some(h=>h.includes('補貨判斷')),false);
  assert.deepEqual(Array.from(main.rows,row=>row[0]),['SOLO','LISTED']);
  assert.equal(valueFor(extra,'OTHER','供貨天數'),50);
  assert.equal(valueFor(main,'SOLO','供貨天數'),60);
  assert.equal(main.headers.includes('可供天數'),false);
  assert.equal(valueFor(main,sku,'後台月數驗算'),800/111);
  assert.equal(valueFor(extra,'OTHER','後台月數驗算'),800/439);
  assert.equal(main.headers.some(h=>h.includes('下限')||h.includes('上限')||h==='合併銷量'),false);
  assert.equal(api.isHiddenOutputColumn('主工作表',main.headers,main.headers.indexOf('供貨天數')),false);
  assert.equal(api.isHiddenOutputColumn('共用庫存複核',audit.headers,audit.headers.indexOf('可售庫存')),false);
  assert.equal(valueFor(main,sku,'入庫計畫'),'');
  assert.equal(api.shouldHideSupplyRow(main,rowFor(main,sku)),true);
  assert.ok(audit.rows[0][audit.headers.indexOf('各 SKU 銷量')].includes('OTHER · 439'));
  assert.deepEqual(Array.from(audit.headers.slice(0,3)),['子 ASIN','可供天數','可出貨 SKU']);
  assert.equal(audit.rows[0][audit.headers.indexOf('銷量期間')],'30 天');
  assert.equal(audit.rows[0][audit.headers.indexOf('銷量')],550);
  assert.equal(audit.rows[0][audit.headers.indexOf('可售庫存')],800);
  const comparison=audit.rows[0][audit.headers.indexOf('原報表對照')];
  assert.match(comparison,/31 天 · 銷量 551 · 可售 800–811 · 可供 45.01–45.63 天/);
  assert.equal(api.displayValue('可供天數',short.daysMin,'主工作表'),'44');
  const raw=api.createSheet('主工作表',main,true);
  assert.equal(raw[addressFor(main,sku,'供貨天數')].v,252);
  assert.equal(raw[addressFor(main,sku,'供貨天數')].z,'0');
  const workbook=api.createExcelJsWorkbook(), ws=workbook.sheets.find(sheet=>sheet.name==='主工作表');
  const detail=workbook.sheets.find(sheet=>sheet.name==='共用庫存複核');
  const row=main.rows.indexOf(rowFor(main,sku))+2;
  assert.equal(raw[addressFor(main,sku,'入庫月數驗算')].f,api.inboundMonthFormula(main.headers,row));
  assert.equal(raw[addressFor(main,sku,'入庫月數驗算')].v,'');
  assert.equal(ws.getRow(row).hidden,true);
  const daysCell=ws.getCell(row,main.headers.indexOf('供貨天數')+1);
  assert.equal(daysCell.value,252);
  assert.equal(daysCell.numFmt,'0');
  assert.equal(daysCell.note,undefined);
  assert.equal(ws.getCell(row,main.headers.indexOf('後台月數驗算')+1).value,800/111);
  const months=ws.getCell(row,main.headers.indexOf('入庫月數驗算')+1).value;
  assert.equal(months.formula,api.inboundMonthFormula(main.headers,row));
  assert.equal(months.result,'');
  const auditDays=detail.getCell(2,audit.headers.indexOf('可供天數')+1);
  assert.equal(auditDays.value,short.daysMin);
  assert.doesNotMatch(auditDays.numFmt,/天/);
  assert.equal(auditDays.fill.fgColor.argb,'FFF3E8FF');
  assert.match(auditDays.note,/需補貨/);
  assert.deepEqual(Array.from(api.quickRestockRows(),r=>r.sku),['SOLO']);
});

test('audit membership leaves SKU plans, literal month calculations and quick restock unchanged', () => {
  const api=loadRestock({ExcelJS:{Workbook:FakeWorkbook}});
  const helium=api.parseHelium([heliumHeaders,['A',252,240,30,12],['B',115,48,60,24]]);
  const warehouse=[[],['SKU','總箱數','EXPIRE','QTY','箱入數'],['A',10,'12/31/2099',10,12],['B',7,'12/31/2099',7,12]];
  const business=api.parseBusinessReport([businessHeaders,['A',180,1800],['B',120,600]]).data;
  const group={asin:'B0TEST0002',skus:['A','B'],members:[{sku:'A',units:180},{sku:'B',units:120}],units:300,periodDays:30,
    daysMin:3,daysMax:6,sellableMin:30,sellableMax:60,inboundMin:12,inboundMax:24,status:'short',source:'測試',reason:'庫存讀值有差異'};
  api.state.businessData=business;
  api.state.sheets=api.processInventory(helium,warehouse,{},business,[group]).sheets;
  const main=api.state.sheets['主工作表'], audit=api.state.sheets['共用庫存複核'];
  assert.equal(valueFor(main,'A','供貨天數'),252);
  assert.equal(valueFor(main,'B','供貨天數'),115);
  assert.equal(valueFor(main,'A','入庫計畫'),10);
  assert.equal(valueFor(main,'A','入庫包數'),120);
  assert.equal(valueFor(main,'A','AWD板數'),10/24);
  assert.equal(valueFor(main,'A','補貨箱數建議'),20);
  assert.equal(valueFor(main,'B','補貨箱數建議'),4);
  for(const column of ['入庫計畫','入庫包數','AWD板數','入庫月數驗算']) assert.equal(valueFor(main,'B',column),'');
  assert.ok(Math.abs(valueFor(main,'A','後台月數驗算')-1.5666667)<0.0000001);
  assert.equal(valueFor(main,'A','入庫月數驗算'),0.9);
  assert.equal(valueFor(main,'B','後台月數驗算'),1.1);
  const raw=api.createSheet('主工作表',main,true), workbook=api.createExcelJsWorkbook();
  const exported=workbook.sheets.find(sheet=>sheet.name==='主工作表');
  for(const [sku,header,expected] of [['A','後台月數驗算',1.5666667],['A','入庫月數驗算',0.9],['B','後台月數驗算',1.1]]){
    assert.ok(Math.abs(raw[addressFor(main,sku,header)].v-expected)<0.0000001);
    const row=main.rows.indexOf(rowFor(main,sku))+2, cell=exported.getCell(row,main.headers.indexOf(header)+1);
    assert.ok(Math.abs((header==='入庫月數驗算'?cell.value.result:cell.value)-expected)<0.0000001);
    if(header==='入庫月數驗算') assert.equal(cell.value.formula,api.inboundMonthFormula(main.headers,row));
  }
  assert.deepEqual(Array.from(api.quickRestockRows(),row=>[row.sku,row.boxes,row.units]),[['A',10,120]]);
  assert.equal(audit.rows.length,1);
  assert.equal(audit.rows[0][audit.headers.indexOf('可供天數')],'3–6');
  assert.match(audit.rows[0][audit.headers.indexOf('核對說明')],/已排入庫 A × 10 箱/);
  assert.match(audit.rows[0][audit.headers.indexOf('各 SKU 銷量')],/A · 180、B · 120/);

  for(const enteredBoxes of [0,3]){
    const previouslyPlanned=api.processInventory(helium,warehouse,{},business).sheets;
    const original=previouslyPlanned['主工作表'], plan=original.headers.indexOf('入庫計畫');
    rowFor(original,'A')[plan]='';
    rowFor(original,'B')[plan]=enteredBoxes;
    const before=JSON.stringify({headers:original.headers,rows:original.rows});
    api.addSharedCoverage(previouslyPlanned,[group]);
    assert.equal(JSON.stringify({headers:original.headers,rows:original.rows}),before);
    assert.equal(valueFor(original,'A','入庫計畫'),'');
    assert.equal(valueFor(original,'B','入庫計畫'),enteredBoxes);
    const detail=previouslyPlanned['共用庫存複核'];
    assert.ok(detail.rows[0][detail.headers.indexOf('核對說明')].includes(`已排入庫 B × ${enteredBoxes} 箱`));
  }
});

async function smartFixture(count, amend = () => {}) {
  const api = loadRestock({
    window: {FBACore, FBASharedAsin:require('../shared-asin-coverage.js')},
    document: {getElementById: () => ({value: '30'})},
  });
  const stock = [[...heliumHeaders, 'ASIN', 'Marketplace', 'Fulfillment Type']];
  const inventory = [[], ['SKU','總箱數','EXPIRE','QTY','箱入數']];
  for(let i=0; i<count; i++){
    const sku='TEST-'+i;
    stock.push([sku,20+i,240,120,0,i<2?'B0TEST0001':'X'+String(i).padStart(9,'0'),'US','FBA']);
    inventory.push([sku,10,'12/31/2099',10,12]);
  }
  amend(inventory);
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(inventory),'合成測試');
  const bytes=XLSX.write(book,{type:'array',bookType:'xlsx'});
  const checked=await api.validateInventoryFile({name:'inventory.xlsx',lastModified:Date.now(),arrayBuffer:async()=>bytes});
  Object.assign(api.preflightChecks.helium,{status:'valid',rows:stock});
  Object.assign(api.preflightChecks.inventory,{status:'valid',...checked});
  return api;
}

test('smart batches include the remaining SKUs and leave the ordinary quick selection at 25',async()=>{
  const api=await smartFixture(28);
  const planner=require('../smart-plan.js');
  const inputs=api.smartInputs(), plan=planner.create(inputs);
  assert.deepEqual(planner.split(plan.rows).map(part=>part.length),[25,3]);
  assert.deepEqual(plan.groups[0].skus,['TEST-0','TEST-1']);
  assert.equal(plan.rows[0].dailyUnits,null);
  assert.equal(api.state.sheets,null);
  api.state.sheets=inputs.sheets;
  assert.equal(api.quickRestockRows().length,25);
  assert.equal(api.quickRestockRows()[24].sku,'TEST-24');
});

test('smart handoff never rounds a fractional warehouse carton into a shippable box',async()=>{
  const api=await smartFixture(2,rows=>{rows[2][1]=rows[2][3]=4.6;});
  const result=require('../smart-plan.js').create(api.smartInputs());
  assert.deepEqual(result.rows.map(row=>row.sku),['TEST-1']);
  assert.ok(result.issues.some(issue=>issue.sku==='TEST-0'&&issue.detail.includes('整數')));
});
