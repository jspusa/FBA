(function installSmartArea(root){
  'use strict';
  const $=id=>document.getElementById(id);
  const el=(tag,text,cls)=>{
    const node=document.createElement(tag);
    if(text!==undefined) node.textContent=text;
    if(cls) node.className=cls;
    return node;
  };
  const number=n=>n==null?'—':n.toLocaleString('zh-TW',{maximumFractionDigits:2});
  const total=rows=>rows.reduce((n,r)=>n+r.boxes,0);
  const read=key=>{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
  const prefix='fba-workspace:smart-';
  const sources={helium:'Helium 10',inventory:'Inventory Update',business:'Business Report'};
  const keys=Object.keys(sources);
  const fileInfo=file=>file?[file.name,file.size,file.lastModified]:null;
  const skuLabel='SKU\t入庫計畫\t入庫包數\tEXPIRE';
  const tsv=rows=>[skuLabel,...rows.map(r=>[r.sku,r.boxes,r.units,r.expiry].join('\t'))].join('\n');
  const hash=async data=>{
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data)));
    return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  };

  function mount(api){
    const smart=$('smartArea'), regular=$('restockArea');
    const smartLink=document.querySelector('.top-tabs a[href="index.html?view=smart"]');
    const regularLink=document.querySelector('.top-tabs a[href="index.html"]');
    const issueCard=$('issueCard'), originalPosition=document.createComment('來源核對位置');
    issueCard.before(originalPosition);
    const originalTitle=document.title;
    const checks=api.checks;
    let active=false, ready=false, uploading=false, generation=0, timer;
    let model=null, selected=1, view='plan', excluded=new Set(), parts=[], receipts=[], planId='', baseId='';
    let batchId='', savedPeriod='', filesOpen=true, currentNotice='', reviewKey='';
    let previousPlan=false, periodTouched=false;
    $('sharedPeriodDays').addEventListener('input',()=>{periodTouched=true;});
    function restorePeriod(){
      if(!active||!ready||periodTouched||!hasSales()||$('sharedPeriodDays').value)return;
      const prior=read(prefix+'period');
      if(prior?.batchId===batchId&&JSON.stringify(prior.file)===JSON.stringify(fileInfo(checks.business.file))){
        $('sharedPeriodDays').value=prior.days||'';
      }
    }
    const current=()=>parts[selected-1]||[];
    const hasSales=()=>checks.business.status==='valid';
    const setMessage=(message,error=false)=>{
      $('smartStatus').textContent=message;
      $('smartStatus').classList.toggle('sm-error',error);
    };
    const warning=message=>{
      $('smartResultWarning').textContent=message;
      $('smartResultWarning').hidden=!message;
    };
    function showFiles(expand){
      filesOpen=expand;
      $('smartUpload').hidden=!expand;
      $('smartToggleFiles').setAttribute('aria-expanded',String(expand));
      $('smartToggleFiles').textContent=expand?'收合檔案':'查看或更換檔案';
    }
    function switchView(){
      active=new URL(location.href).searchParams.get('view')==='smart';
      smart.hidden=!active; regular.hidden=active;
      for(const [link,chosen] of [[smartLink,active],[regularLink,!active]]){
        link.classList.toggle('active',chosen);
        if(chosen) link.setAttribute('aria-current','page'); else link.removeAttribute('aria-current');
      }
      document.title=active?'智慧區 · FBA 補貨工作台':originalTitle;
      if(active){
        restorePeriod();
        $('smartReviewSlot').append(issueCard);
        refresh();
      }else{
        originalPosition.after(issueCard);
        clearTimeout(timer); generation++;
      }
    }
    for(const link of [smartLink,regularLink]) link.addEventListener('click',e=>{
      if(e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
      e.preventDefault();
      if(location.href!==link.href) history.pushState({},'',link.href);
      switchView(); window.scrollTo({top:0,behavior:'instant'});
    });
    window.addEventListener('popstate',switchView);
    window.addEventListener('pageshow',e=>{if(e.persisted&&active) refresh();});
    $('smartSources').onclick=()=>{
      $('openRestockSources').click();
      $('smartSourceFeedback').replaceChildren($('sourceOpenStatus').textContent,...Array.from($('sourceFallbacks').children,a=>a.cloneNode(true)));
    };
    function displayFiles(){
      const list=$('smartFileList');
      list.replaceChildren();
      for(const key of keys){
        const item=checks[key], valid=item.status==='valid', invalid=item.status==='invalid';
        const row=el('li'), body=el('div'), name=el('strong',sources[key]);
        const label=key==='business'?'選填 · CSV':key==='inventory'?'必要 · Excel':'必要 · CSV';
        const state=valid?'✓':invalid?'!':item.status==='checking'?'…':key==='business'?'3':key==='inventory'?'2':'1';
        row.dataset.state=item.status;
        const detail=el('small',item.error||item.file?.name||label);
        detail.title=detail.textContent;
        body.append(name,detail);
        row.append(el('b',state),body);
        if(item.file){
          const clear=el('button','移除','sm-text'); clear.type='button';
          clear.setAttribute('aria-label',`移除 ${sources[key]}`); clear.disabled=uploading;
          clear.onclick=()=>{currentNotice='';api.clear(key);};
          row.append(clear);
        }
        list.append(row);
      }
      const n=keys.filter(k=>checks[k].status==='valid').length;
      $('smartFileCount').textContent=n+' / 3';
      $('smartPeriod').hidden=!hasSales();
      $('smartDays').value=$('sharedPeriodDays').value;
      $('smartDrop').disabled=uploading||!ready;
      $('smartToggleFiles').hidden=!model;
      $('smartReview').hidden=issueCard.hidden;
      $('smartReviewTitle').textContent='來源資料核對 · '+$('issueCount').textContent;
    }
    function problem(){
      if(!batchId||batchId!==api.currentBatchId()) return '批次已變更，請重新整理後再分析。';
      if(!root.FBASmartPlan) return '智慧區未載入完成，請重新整理。';
      if(uploading||keys.some(k=>checks[k].status==='checking')) return '正在辨識檔案並核對欄位…';
      const bad=keys.find(k=>checks[k].status==='invalid');
      if(bad) return `${sources[bad]} 無法使用，請更換或移除檔案。`;
      const missing=keys.slice(0,2).filter(k=>checks[k].status!=='valid');
      if(missing.length) return `請加入 ${missing.map(k=>sources[k]).join(' 和 ')}。Business Report 可選填。`;
      if(!api.pairStats()?.matched) return '兩份檔案找不到相同 SKU，請確認資料來源。';
      return api.inputIssue();
    }
    function reset(){
      generation++; clearTimeout(timer);
      model=null; planId=''; parts=[]; receipts=[];
      $('smartResult').hidden=true;
      $('smartStart').hidden=false;
      $('smartHandoff').disabled=true;
    }
    function refresh(){
      if(!active||!ready)return;
      reset();
      displayFiles();
      const reason=problem();
      $('smartAnalyze').disabled=!!reason;
      if(reason){
        showFiles(true); setMessage(currentNotice||reason,!!currentNotice||keys.some(k=>checks[k].status==='invalid'));
        return;
      }
      setMessage('正在整理補貨清單…');
      timer=setTimeout(analyze,100);
    }
    async function upload(files){
      if(!files.length||uploading||!ready) return;
      uploading=true; currentNotice=''; refresh();
      try{
        const incoming=new Map();
        for(const file of files){
          const key=await api.classify(file);
          if(!sources[key])throw Error(`無法辨識 ${file.name}，請檢查檔案內容。`);
          if(incoming.has(key))throw Error(`同時選到兩份 ${sources[key]}，請只選本批使用的一份。`);
          incoming.set(key,file);
        }
        if(incoming.has('helium')||incoming.has('inventory'))reviewKey='';
        await Promise.all([...incoming].map(([key,file])=>api.assign(key,file)));
      }catch(e){currentNotice=e.message||'無法讀取檔案。';}
      finally{
        uploading=false;
        if(currentNotice){
          reset();displayFiles(); showFiles(true);setMessage(currentNotice,true);
          $('smartAnalyze').disabled=!!problem();
        }else refresh();
      }
    }
    $('smartDrop').onclick=()=>$('smartFiles').click();
    $('smartFiles').onchange=e=>{void upload([...e.target.files]);e.target.value='';};
    const drop=$('smartDrop');
    for(const t of ['dragenter','dragover','dragleave','drop'])drop.addEventListener(t,e=>{
      e.preventDefault(); drop.classList.toggle('sm-drag',t==='dragenter'||t==='dragover');
      if(t==='drop') void upload([...e.dataTransfer.files]);
    });
    $('smartToggleFiles').onclick=()=>showFiles(!filesOpen);
    $('smartDays').oninput=()=>{
      $('sharedPeriodDays').value=$('smartDays').value;
      $('sharedPeriodDays').dispatchEvent(new Event('input',{bubbles:true}));
    };
    $('smartAnalyze').onclick=()=>{currentNotice='';void analyze();};
    // A confirmed choice is only reusable with the exact same source rows in this batch.
    function reviewSources(){
      const kinds=['helium','inventory'];
      if(!kinds.some(kind=>checks[kind].decisions.length))return;
      const key=prefix+'review:'+baseId;
      if(key!==reviewKey){
        const saved=read(key);
        for(const kind of kinds){
          for(const decision of checks[kind].decisions){
            const sku=decision.sku;
            if(Object.hasOwn(api.issueConfirmations[kind],sku))continue;
            const choice=saved?.[kind]?.[sku];
            if((kind==='inventory'&&choice==='all')||decision.options.some(o=>o._choiceId===choice)){
              api.issueChoices[kind][sku]=choice;
              api.issueConfirmations[kind][sku]=true;
            }
          }
        }
        reviewKey=key;
        api.renderPreflight();displayFiles();
      }
      const decisions={};
      for(const kind of kinds){
        decisions[kind]=Object.fromEntries(checks[kind].decisions.filter(d=>api.issueConfirmations[kind][d.sku])
          .map(d=>[d.sku,api.issueChoices[kind][d.sku]]));
      }
      localStorage.setItem(key,JSON.stringify(decisions));
    }
    async function analyze(){
      clearTimeout(timer);
      if(!active||!ready||problem()) return;
      reset();
      const epoch=generation;
      setMessage('正在分析補貨需求與效期…');
      try{
        const fingerprint=await hash([batchId,checks.helium.rows,checks.inventory.rows]);
        if(generation!==epoch)return;
        baseId=fingerprint;
        reviewSources();
        const inputs=api.build(), data=root.FBASmartPlan.create(inputs);
        for(const sku of inputs.pending){
          data.issues.push({sku,kind:'來源待確認',detail:'請展開「來源資料核對」，確認採用的資料列後再排入。'});
        }
        model=data;
        const saved=read(prefix+'selections:'+baseId);
        excluded=new Set(Array.isArray(saved)?saved:[]);
        if(hasSales()){
          savedPeriod=$('sharedPeriodDays').value;
          localStorage.setItem(prefix+'period',JSON.stringify({batchId,file:fileInfo(checks.business.file),days:savedPeriod}));
        }
        await regroup(epoch);
        if(epoch!==generation)return;
        $('smartResult').hidden=false; $('smartStart').hidden=true;
        $('smartToggleFiles').hidden=false;
        $('smartAnalyze').textContent='重新分析';
        showFiles(false);
        const count=api.pairStats().matched;
        setMessage(`已對應 ${count} 個 SKU。`+(hasSales()?`銷量期間 ${savedPeriod||30} 天。`:'未加入 Business Report，銷量與日銷留白。'));
        $('smartKind').replaceChildren(new Option('全部',''),...Array.from(new Set(data.issues.map(r=>r.kind)),k=>new Option(k,k)));
        $('smartSearch').value='';
        selectView(parts.length?'plan':data.rows.length?'excluded':'issues');
      }catch(e){
        if(epoch!==generation)return;
        reset();showFiles(true);setMessage(e.message||'分析失敗，請檢查檔案。',true);
      }
    }

    function updateReceipts(){
      receipts=parts.map((_,i)=>{
        const receipt=read(`${prefix}export:v1:${planId}:${i+1}`);
        return receipt?.batchId===batchId&&receipt.planId===planId&&receipt.part===i+1&&receipt.parts===parts.length;
      });
    }
    async function regroup(epoch){
      const next=root.FBASmartPlan.split(model.rows,excluded);
      const id=await hash([batchId,next.map(tsv)]);
      if(generation!==epoch)return;
      planId=id;parts=next;
      updateReceipts();
      const nextPart=receipts.findIndex(done=>!done);
      selected=nextPart>=0?nextPart+1:1;
      const flat=parts.flat();
      const groups=activeGroups();
      const metrics=[
        ['排入 SKU',flat.length,'個'],['預計入庫',total(flat),'箱'],
        ['同 ASIN 多筆',groups.length,'組'],['需留意',model.issues.length,'項'],
      ];
      $('smartMetrics').replaceChildren(...metrics.map(([title,value,unit])=>{
        const tile=el('div'),heading=el('span',title),n=el('strong',number(value));
        n.append(el('small',unit));tile.append(heading,n);
        return tile;
      }));
      $('smartIssueCount').textContent=model.issues.length;
      $('smartExcludedCount').textContent=model.rows.length-flat.length;
      $('smartMethod').textContent='依各 SKU 供貨天數排序。每筆至少 5 箱，限首批有效庫存可供應的數量。ASIN 合計和日銷只供參考，同組數字請勿逐列相加。';
      drawPlan();
    }
    function activeGroups(){
      const included=new Map(parts.flat().map(row=>[row.sku,row]));
      return model.groups.map(group=>({asin:group.asin,rows:group.skus.map(sku=>included.get(sku)).filter(Boolean)}))
        .filter(group=>group.rows.length>1);
    }
    function selectView(name){
      view=name;
      for(const button of $('smartViews').children) button.setAttribute('aria-pressed',String(button.dataset.view===view));
      $('smartPlan').hidden=view!=='plan';
      $('smartExceptions').hidden=view!=='issues';
      $('smartExcluded').hidden=view!=='excluded';
      if(view==='issues')drawIssues();
      if(view==='excluded')drawRemoved();
    }
    function placeholder(body,columns,message){
      const cell=el('td',message,'sm-blank');
      cell.colSpan=columns;
      const row=el('tr');row.append(cell);body.append(row);
    }
    function rowOf(values){
      const row=el('tr');
      for(const value of values){
        const cell=el('td');
        if(value instanceof Node)cell.append(value);else cell.textContent=value;
        row.append(cell);
      }
      return row;
    }
    function drawIssues(){
      const filter=$('smartKind').value, query=$('smartSearch').value.trim().toLowerCase();
      const filtered=model.issues.filter(r=>(!filter||filter===r.kind)&&(!query||`${r.sku} ${r.detail}`.toLowerCase().includes(query)));
      const body=$('smartIssueRows');
      body.replaceChildren(...filtered.map(r=>rowOf([r.sku,el('span',r.kind,'sm-flag'),r.detail])));
      if(!filtered.length) placeholder(body,3,model.issues.length?'沒有符合篩選的項目。':'本批沒有需留意的項目。');
    }
    function selectionButton(sku,remove){
      const button=el('button',remove?'暫不排入':'恢復','sm-text');
      button.type='button'; button.setAttribute('aria-label',`${button.textContent} ${sku}`);
      button.disabled=receipts.some(Boolean);
      button.onclick=async()=>{
        updateReceipts();
        if(receipts.some(Boolean)){drawPlan();return;}
        const epoch=++generation;
        $('smartHandoff').disabled=true;
        if(remove)excluded.add(sku);else excluded.delete(sku);
        try{
          localStorage.setItem(prefix+'selections:'+baseId,JSON.stringify([...excluded]));
          await regroup(epoch);
          if(epoch!==generation)return;
          selectView(parts.length&&(parts.flat().length===model.rows.length||remove)?'plan':'excluded');
        }catch{reset();setMessage('無法儲存分批，請確認瀏覽器可用空間後重新分析。',true);}
      };
      return button;
    }
    function drawRemoved(){
      const body=$('smartRemovedRows');
      body.replaceChildren(...model.rows.filter(r=>excluded.has(r.sku)).map(r=>
        rowOf([r.sku,r.expiry,r.boxes,number(r.units),selectionButton(r.sku,false)])));
      if(!body.children.length)placeholder(body,5,'目前沒有暫不排入的 SKU。');
    }
    function drawGroups(rows){
      const area=$('smartGroups');
      const skus=new Set(rows.map(r=>r.sku));
      const groups=activeGroups().filter(g=>g.rows.some(r=>skus.has(r.sku)));
      area.hidden=!groups.length; area.replaceChildren();
      if(!groups.length)return;
      area.append(el('strong',`同 ASIN 多筆補貨 · ${groups.length} 組`));
      for(const group of groups){
        const p=el('p'), ref=group.rows[0];
        p.append(el('b',group.asin),`　${group.rows.map(r=>`${r.sku} × ${r.boxes} 箱`).join('、')}，共 ${total(group.rows)} 箱`);
        if(ref.asinUnits!==null) p.append(` · 合計銷量 ${number(ref.asinUnits)} 包`);
        area.append(p);
      }
      if(!receipts[selected-1]){
        const label=el('label'),box=el('input');
        box.type='checkbox';box.id='smartAcknowledge';box.dataset.noPersist='';
        box.addEventListener('change',enableHandoff);
        label.append(box,'已核對以上各 SKU 的實際可出箱數，沒有重複使用同一批貨。');
        area.append(label);
      }
    }
    function enableHandoff(){
      const ack=$('smartAcknowledge');
      const previous=$('smartPreviousCheck');
      $('smartHandoff').disabled=!current().length||!!receipts[selected-1]||!!(ack&&!ack.checked)
        ||(previousPlan&&!previous?.checked)||!planId;
    }
    function drawPlan(){
      const rows=current(),done=receipts.filter(Boolean).length;
      const tabs=$('smartParts');
      tabs.replaceChildren(...parts.map((part,i)=>{
        const button=el('button',`${receipts[i]?'✓ ':''}第 ${i+1} 批 · ${part.length} SKU`);
        button.type='button';button.dataset.part=String(i+1);
        button.setAttribute('aria-pressed',String(i+1===selected));
        button.onclick=()=>{selected=i+1;drawPlan();};
        return button;
      }));
      $('smartProgress').textContent=`已產生模板 ${done} / ${parts.length} 批`;
      drawGroups(rows);
      $('smartRows').replaceChildren(...rows.map(r=>{
        const sku=el('div',undefined,'sm-sku');
        sku.append(el('strong',r.sku),el('small',r.asin||'ASIN 待核對'));
        const expiry=el('span',r.expiry,r.urgent?'sm-flag':'');
        if(r.urgent)expiry.title='需儘速入庫';
        return rowOf([sku,number(r.days),number(r.asinUnits),r.dailyUnits==null?'—':r.dailyUnits.toFixed(2),
          expiry,el('strong',number(r.boxes)),number(r.units),selectionButton(r.sku,true)]);
      }));
      $('smartTableWrap').hidden=!rows.length;
      $('smartPlanActions').hidden=!rows.length;
      $('smartEmpty').hidden=!!rows.length;
      $('smartEmpty').textContent=model.rows.length?'所有候選均已暫不排入，可在「暫不排入」恢復。':'沒有符合自動分批條件的 SKU，請查看「需留意」。';
      $('smartPartTotal').textContent=`第 ${selected} 批　${rows.length} 個 SKU · ${number(total(rows))} 箱 · ${number(rows.reduce((sum,r)=>sum+r.units,0))} 包`;
      $('smartPartHint').textContent=done?'已產生模板的批次會保留原分組，請至入庫計畫核對實際數量。':'帶入後仍須核對箱入數、包數與效期。';
      $('smartHandoff').textContent=receipts[selected-1]?'本批已產生模板':'帶入入庫計畫 →';
      $('smartDownload').disabled=!model.issues.length&&!model.rows.length;
      const previous=read(prefix+'export:v1');
      previousPlan=previous?.batchId===batchId&&previous.planId!==planId;
      warning(previousPlan?'本批次已產生過其他清單的模板。請核對新舊清單是否重複排入。':'');
      if(previousPlan){
        const label=el('label'),box=el('input');
        box.type='checkbox';box.id='smartPreviousCheck';box.dataset.noPersist='';
        box.addEventListener('change',enableHandoff);
        label.append(box,'已核對這批與先前產生的模板。');
        $('smartResultWarning').append(label);
      }
      enableHandoff();
    }
    function handoff(){
      const rows=current();
      updateReceipts();
      if(!rows.length||!planId||receipts[selected-1]||$('smartHandoff').disabled)return;
      const previous=read(prefix+'export:v1');
      if(previous?.batchId===batchId && previous.planId!==planId && !$('smartPreviousCheck')?.checked){
        drawPlan(); return;
      }
      if(problem()||JSON.stringify(read(prefix+'selections:'+baseId)||[])!==JSON.stringify([...excluded])){
        refresh();return;
      }
      const payload={batchId,planId,part:selected,parts:parts.length,value:tsv(rows),updatedAt:Date.now()};
      try{
        sessionStorage.setItem(prefix+'inbound:v1',JSON.stringify(payload));
        $('smartHandoff').disabled=true;
        location.assign('inbound-plan.html?smart=1');
      }catch{warning('無法將這批資料帶入入庫計畫，請確認瀏覽器允許本機儲存。');}
    }
    async function download(){
      const button=$('smartDownload');
      button.disabled=true;
      const epoch=generation;
      try{
        const book=new ExcelJS.Workbook();
        function add(name,headers,rows,widths){
          const sheet=book.addWorksheet(name,{views:[{state:'frozen',ySplit:1}]});
          sheet.addRow(headers);sheet.addRows(rows);
          sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
          sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF234769'}};
          widths.forEach((width,i)=>{sheet.getColumn(i+1).width=width;});
          sheet.autoFilter={from:{row:1,column:1},to:{row:1,column:headers.length}};
          return sheet;
        }
        const names=new Map();
        parts.forEach((part,i)=>part.forEach(r=>names.set(r.sku,i+1)));
        const data=parts.flat().map(r=>[names.get(r.sku),r.sku,r.boxes,r.units,r.expiry,r.days,r.asin,r.asinUnits,r.dailyUnits]);
        const sheet=add('智慧分批建議',['分批','SKU','建議箱數','預估包數','EXPIRE','供貨天數','子 ASIN','同 ASIN 合計銷量','同 ASIN 平均日銷'],data,[10,26,14,14,18,14,18,24,24]);
        sheet.getColumn(9).numFmt='0.00';
        sheet.getCell('D1').note='包數依來源檔估算，實際出貨請以核對完成的入庫模板為準。';
        sheet.getCell('H1').note='同組參考值不可逐列加總。';
        add('同 ASIN 核對',['子 ASIN','SKU 與預計箱數','合計箱數'],activeGroups().map(g=>[g.asin,g.rows.map(r=>`${r.sku} × ${r.boxes}`).join('、'),total(g.rows)]),[18,66,14]);
        add('需留意',['SKU','類型','說明'],model.issues.map(r=>[r.sku,r.kind,r.detail]),[26,24,84]);
        add('暫不排入',['SKU','箱數','預估包數','EXPIRE'],model.rows.filter(r=>excluded.has(r.sku)).map(r=>[r.sku,r.boxes,r.units,r.expiry]),[26,14,14,18]);
        const buffer=await book.xlsx.writeBuffer();
        if(epoch!==generation)return;
        const url=URL.createObjectURL(new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        const a=el('a');a.href=url;a.download='智慧補貨建議_'+new Date().toLocaleDateString('sv-SE')+'.xlsx';
        document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);
      }catch{warning('無法產生智慧補貨清單，請重新整理後重試。');}
      finally{button.disabled=false;}
    }
    $('smartHandoff').onclick=handoff;
    $('smartDownload').onclick=download;
    $('smartSearch').oninput=drawIssues;
    $('smartKind').onchange=drawIssues;
    $('smartViews').onclick=e=>{const target=e.target.closest('button[data-view]');if(target)selectView(target.dataset.view);};
    window.addEventListener('storage',e=>{
      if(!active||!model)return;
      if(e.key===prefix+'selections:'+baseId){refresh();return;}
      if(e.key?.startsWith(prefix+'export:v1')){updateReceipts();drawPlan();drawRemoved();}
    });
    switchView();

    return {refresh,ready(){
      ready=true;
      batchId=api.currentBatchId();
      restorePeriod();
      refresh();
    }};
  }
  root.FBASmartArea={mount};
})(window);
