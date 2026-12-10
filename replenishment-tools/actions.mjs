// Shared public contract: coarse, monotone counts; never return an ID, price, or recipient.
export const actions=Object.freeze({
  format4x6:{title:'全部箱標設為 4×6',fields:['formatted','boxVerified','csvVerified'],targets:[1,0,0],done:'本機已讀回：本批全部為 4×6。這個動作沒有下載文件。'},
  downloadVerified:{title:'下載並驗完箱標、裝箱單',fields:['formatted','boxVerified','csvVerified'],targets:[1,1,1],done:'本機已驗完：每票各一份箱標與一份 Amazon 裝箱單。'},
  postDownloads:{title:'下載並驗完棧板標籤、提單',fields:['palletVerified','bolVerified','bolCovered'],targets:[1,'n+1',1],done:'棧板標籤和 N+1 份提單都已驗過；PDF 內的提單號碼涵蓋每一票。'},
  exportZip:{title:'整理並匯出 ZIP',fields:['filesVerified'],targets:[4],done:'桌面 ZIP 與分類資料夾已逐檔核對，一票四份。'},
  outlookDraft:{title:'備妥 Outlook 草稿',fields:['draftVerified'],targets:['one'],done:'Outlook 草稿及附件已核對，未寄出。'}
});
export const actionIds=Object.freeze(Object.keys(actions));
export function emptyCounts(action,expected){return {expected,...Object.fromEntries(actions[action].fields.map(k=>[k,0]))};}
export function receipt(action,p,complete=false,prior=null){
  if(!actionIds.includes(action)||!p)return null;
  const {expected:n}=p,spec=actions[action];if(!Number.isSafeInteger(n)||n<1||n>100||prior&&prior.expected!==n)return null;
  const out={expected:n};
  for(let i=0;i<spec.fields.length;i++){
    const k=spec.fields[i],v=p[k],t=spec.targets[i],target=t==='one'?1:t==='n+1'?n+1:n*t;
    if(!Number.isSafeInteger(v)||v<0||v>target||complete&&v!==target||prior&&v<prior[k])return null;
    out[k]=v;
  }
  if(action==='postDownloads'&&out.bolCovered>out.bolVerified)return null;
  return out;
}
export function countsText(action,c){const n=c.expected;
  if(action==='postDownloads')return `棧標 ${c.palletVerified}/${n}｜已驗提單 ${c.bolVerified}/${n+1}｜涵蓋 ${c.bolCovered}/${n} 票`;
  if(action==='exportZip')return `已核對分類檔 ${c.filesVerified}/${4*n}`;
  if(action==='outlookDraft')return c.draftVerified?'1 封未寄草稿已核對':'草稿尚未核對';
  return `格式 ${c.formatted}/${n}｜已驗箱標 ${c.boxVerified}/${n}｜已驗裝箱單 ${c.csvVerified}/${n}`;
}
