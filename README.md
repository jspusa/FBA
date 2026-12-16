# FBA 工作區

這是一套在瀏覽器中執行的 FBA 出貨工具，流程包含入庫計畫、棧板估算、文件整理、運輸資訊與 Email 草稿。

目前正式版本：V15.2。

## 使用方式

1. 從 `index.html` 進入工作區。
2. 依序完成入庫計畫、棧板估算、文件整理與運輸資訊。
3. 在 Email 草稿頁確認資料來源與更新時間，再複製寄出。
4. 開始另一批貨件前按「開始新批次」，清除瀏覽器中的表單、摘要與文件快取。

在「出貨通知」右側的 [補貨工具](replenishment-tools.html) 可連接 Mac 桌面 Chrome 的團隊補貨助手，準備箱標與裝箱單、棧板標籤與提單、桌面 ZIP 和 Outlook 未寄草稿。需先安裝團隊提供的相容助手。未連線時不開放執行；頁面不讀取工作區表單、原始檔或信箱，也不會提交運費或寄信。

檔案在瀏覽器本機解析，不會由本專案上傳到伺服器。頁面狀態會保存在目前瀏覽器的 localStorage 與 IndexedDB；共用或公用電腦使用完畢後請開始新批次並關閉頁面。

文件整理器支援常見的 Amazon CSV、箱標 PDF 與 BOL PDF。系統會將已確認的不一致標成紅色，無法解析或需要人工確認的項目標成橘色。

加入 Business Report 後，逐 SKU 的補貨工作表會顯示「同 ASIN 合計銷量」與「同 ASIN 平均日銷」。合計涵蓋報表內可確認為同一子 ASIN 的 SKU，包括未列在倉庫表的 SKU；平均日銷依填寫的報表天數計算，留白採 30 天。子 ASIN 可由 Business Report 或 Helium 10 的 SKU 對照辨識，不使用父 ASIN。身分衝突或已知成員缺少銷量時顯示待核對，Excel 保持空白並附說明；明列零銷量則保留 0。

這兩欄是獨立的銷售參考，會在同組各 SKU 列重複顯示，不能再逐列加總。SKU 原始銷量、庫存、效期、預留、補貨建議與月數公式各自保留；主表按 SKU 的 H10 原供貨天數排序。「共用庫存複核」僅供參考，與主表使用同一份銷量結果。若複核限於部分美國 FBA 品項，表內會註明範圍。另匯入的 Seller Central 快照只用於複核，不會更動主表。網頁提示與 Excel 儲存格註解可查看子 ASIN、期間及成員銷量；日銷顯示兩位小數，匯出保留計算精度。

## 智慧區

由上方的 [智慧區](index.html?view=smart) 進入。智慧區與補貨整合共用本批來源檔，可直接切換。只要加入 Helium 10 CSV 和 Inventory Update Excel 就會自動分析。需要同 ASIN 合計銷量和日銷時，再加入 Business Report CSV 並核對報表天數。

1. 先看「需留意」並核對重複來源。系統依 SKU 原供貨天數排序，每批最多 25 個 SKU。可先「暫不排入」個別 SKU，之後再恢復。
2. 同一子 ASIN 有多個 SKU 入選時，先核對實際可出箱數，避免重複動用同一批貨。系統不會合併庫存或分配可出箱數。
3. 按「帶入入庫計畫」，核對箱入數、包數與效期，再下載本批 FBA 模板。出貨通知會採用這一批最後輸出的包數。請在切換下一批之前完成這一批的通知。若要自行修改清單或使用 AWD，可切換一般入庫。
4. 返回智慧區接續下一批。「下載全部清單」提供所有分批的建議與預估包數。分批進度僅表示已產生模板，不代表已向 Amazon 建立貨件或寄出通知。

## 開發與測試

需要 Node.js 22 或相容版本：

```bash
npm test
```

GitHub Actions 會在 push 與 pull request 時執行相同測試。

### 共用產品資料

平常直接使用程式內建產品資料，不需要上傳產品資訊 Excel。Jasper 只維護既有原始 Excel；發布時由 Supply 的匯入工具直接讀取 `AMZ 所有SKU`、`2026`、`罐頭`，再生成 Supply 與 FBA 各自的內建版本，不必新增或維護 `產品主檔` 工作表。

「備用：臨時測試產品資訊」只供發布前驗證；正式內建版本更新後會清除較舊的瀏覽器測試覆蓋。`catalog/fba-product-catalog.snapshot.json` 與 `inbound-plan.html` 的內嵌 catalog 才是日常正式來源。schema v3 會保留每個 Product SKU／Order SKU owner 的完整不可變包裝歷史，並明確記錄新工作預設版本；已停用身分仍可供歷史資料還原，但不進入新入庫列產品庫。公開快照不包含原始 Excel 工作表名稱或列號。

正常發布由 Supply 的 `npm run catalog:release` 一次編排，產生這個 repository 的 snapshot 與 `inbound-plan.html` 內嵌資料。Pages 部署後可執行 `npm run verify:live:catalog -- --version <catalog-version>`，直接核對公開 snapshot 與共用載入程式是否等於本機版本。

發布新的內建資料時，由 canonical Product Catalog 更新 FBA 投影：

```bash
npm run generate:catalog -- --source ../Supply/catalog/product-catalog.json
npm test
```

產生器會拒絕重複 Product SKU、缺少或指向不存在的新工作預設包裝版本、重複包裝版本號或不支援的 schemaVersion，避免包裝資料被靜默覆蓋。schema v3 不會靠 `effectiveTo` 自動猜測預設；即使歷史日期重疊，仍只使用明確指定的 `newOrderPackagingDefaultVersion`。

canonical Product SKU 不得以 `7` 開頭。schema v2 的 `orderSkuAliases` 是 FBA legacy Order SKU lookup 與其專屬包裝的來源；`approved` alias 的 owner 必須與 Product 的 `approvedOrderSkus` 一致，`unmapped-legacy` alias 則保留 `canonicalProductSku: null`，不冒充 Product SKU。更新前會分別檢查既有 Product SKU、已核准 alias 與其他 legacy Order SKU是否仍被保留；既有正值的箱入數、任一外箱尺寸或重量也不可退化為空值。有 migration blocker 時不會改寫目前可用的 FBA snapshot；正值更新成另一個正值則視為有意更新。

入庫列在同一批次會另存穩定 row ID，所以在前方插入新列、排序、修改箱數或人工 Quantity 不會把原列指派到新包裝版本。重複 SKU／效期無法唯一對應時，系統會產生待複查的新身分，不會靜默挪用另一列的包裝指派。
