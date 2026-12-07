# RoastLab V0.6 — Antigravity 開發交接

更新：2026-12-08（台灣時間）。本文件的最新實機條件優先於舊 SPEC、README、ROADMAP 中的三通道及 LCD 設計。請直接延續現有 repository，不重建專案。

## 目標與限制
獨立於 Artisan 的烘豆監控 Web 介面；第一階段 Windows Chrome/Edge USB Web Serial，本機運算及儲存，不使用付費雲端，不需要 Raspberry Pi、Artisan、AI、自動火力控制或 LCD。繁體中文台灣用語，深淺主題，響應式。未來保留 Android、平板、Wi-Fi/BLE、多裝置及雙探針擴充。V0.4 已實機驗證，不覆蓋、不要求重新燒錄。V0.5 雙探針為暫停的測試版。不要以模擬資料冒充實測。

## 實機硬體與進度
Ai-Thinker NodeMCU-32 V1.3 ESP32-S，Arduino IDE NodeMCU-32S，CH340 USB，曾使用 COM6（不得寫死）。
目前只接 MAX31855 ×1、K 型熱電偶 ×1，BT 固定 GPIO27；VCC=3V3、GND=GND、CLK=GPIO18、DO=GPIO19、CS=GPIO27。GPIO26 預留 ET，不接；21/22 預留 I2C，不接。另有第二塊 MAX31855 及探針備用。LCD1602 I2C 0x3F 曾掃描及 hd44780 初始化成功，但無文字；3.3V 供電疑似不足，缺雙向電位轉換模組，已取消本階段 LCD。不可直接將 5V I2C 拉高接 ESP32。

V0.4 每500ms取樣，USB 115200，Artisan 5.0.0 曾連線成功。最新實際序列監控：
```text
01:51:00.256 -> # RoastLab ESP32 V0.4
01:51:12.131 -> # BT: 19.00 C | AT: 28.19 C | RAW: 0x1301C30
01:51:22.762 -> 28.19,-1.00,20.00
```
常溫、版本、READ 與 USB 通訊已驗證。高溫、30分鐘連續運作及 Web Serial 實機連線未驗證。V0.4 檔案是否已入庫須盤點。

## GitHub 盤點
Repo https://github.com/similaitw/RoastLab，main 已合併 PR #5，merge commit 2a56b323911d5f3cc92c43879cfdc11e002383cc。交接前已讀取 main commit，確認既有 Web 使用 React/TypeScript/Vite/uPlot、pnpm workspace、共用 protocol 與 roast-engine、模擬器、IndexedDB、歷史比較、單條參考曲線及 Playwright E2E。既有測試及歷史功能文件記載以模擬資料驗證，並非真實硬體。尚未重新執行測試。優先沿用 uPlot、共用資料模型、RoR、歷史及模擬器，避免平行重建。舊 README 所載 HTTPS 自動展示模式須新增清楚的 USB 實機模式入口。先查核目前最新分支、工作目錄、韌體及部署；不覆蓋別人的進度。

## USB 通訊協定
115200 baud, 8N1, no flow control, ASCII/UTF-8。使用 navigator.serial.requestPort() 由使用者選擇埠；HTTPS 或 localhost、Chrome/Edge。開啟後允許 ESP32 重啟及穩定，送 STOP、UNITS,C、VER（每個命令以換行結束），確認版本與單位。每約500ms發送 READ\n，等待回應或逾時才發下一筆。回應 AT,ET,BT，例如 28.19,-1.00,20.00。第三欄 BT 為唯一測溫；AT 是冷接點診斷，不是環境溫度；ET 固定 -1，必須隱藏 ET/XT 數值、曲線及未安裝警示。BT=-1 在烘豆情境視為無效；缺值用 null，不得補0或偽造上一筆值。處理半行、多行、開機訊息、# 註解、嚴格三欄有限數字、逾時、拔線、重新連線與資源釋放；VER/# OK 等控制回應另行辨識。以實際主機單調時間記錄取樣，不假定精確500ms。V0.4 無序號、時戳、補傳及事件命令，USB adapter 必須在瀏覽器建立本地 session/seq/event，不可宣稱裝置補傳；斷線明確留下缺口。VER/VERSION、TEMP、DEBUG、STOP、READ、UNITS,C/F、CHAN、FILT 為既有指令，只有必要指令使用。

## P0：直接實作可用 USB 單探針
- 保留既有模擬與 WebSocket 來源，新增 USB adapter 並與共用 protocol/engine 整合。模擬及實機 session、來源、標記、儲存隔離。
- USB 連線／斷線、韌體版本、異常及不支援提示；BT 藍色大數字與即時曲線、RoR 綠色、烘焙時間；溫度及 RoR 雙 Y 軸。
- 單探針隱藏 ET/XT，預留未來 ET 紅色。移除 LCD 在單探針頁面的必要依賴。
- 原始資料持久化；預熱、入豆、事件、下豆、結束；不依賴 Artisan。
- 曲線更新不可每筆重建圖表；缺值顯示缺口，縮放、游標、事件垂直線、階段區塊。
- 明確區分已連線和有效讀值；不接受模擬自動冒充硬體。

## 曲線與 RoR
初始參數：500ms 輪詢、3秒溫度平滑、15秒 RoR 線性迴歸視窗，皆可調；原始值不變。以既有 roast-engine 實作為優先，查核預設與實際效果。可選關閉、移動平均、中位數、EMA；即時只用現在及過去資料；離線可另算平滑。RoR = 依實際時間戳（秒）的線性迴歸斜率 ×60，單位 °C/min；資料不足回 null、允許負值、處理不均勻取樣、斷線、異常及反應延遲。不可僅用兩點差分或視覺 Bezier 假裝平滑。保留原始 timestamp/elapsedTime/rawBT/AT/valid，衍生 filteredBT/rorBT 可重算。感測器解析度0.25°C，RoR顯示0.1°C/min。用相同資料比較曲線品質與延遲。

## P1：沿用並補足烘焙管理
事件 CHARGE、TP、DRY_END、FC_START、FC_END、SC_START、SC_END、DROP（依既有流程支援 COOL_END）。記錄時間、BT、RoR、手動/自動、備註。事後編輯或刪除事件時保留原始紀錄並重算。乾燥 CHARGE→DRY_END，梅納 DRY_END→FC_START，發展 FC_START→DROP；DTR=(DROP−FC_START)/(DROP−CHARGE)×100%，事件不足顯示未知。歷史新增、查詢、編輯、刪除、比較、參考疊圖（灰色虛線）、CSV/JSON 匯出與 JSON 匯入。IndexedDB 優先，備份提醒；資料不可上傳。批次欄位：ID、日期、豆名、產區、處理法、生熟豆重量、設備、時間、原始資料、事件、曲線設定、DTR、備註、杯測。既有未實作項目逐步補齊。
UI：頂列 RoastLab、連線、設定、歷史；大字 BT/RoR/時間；主要空間給圖表；階段比例及快速事件按鈕；深淺主題。模擬模式可預熱、降溫、回溫、升溫、事件、故障、缺口，明示非實測。
P2 後續：Wi-Fi/BLE、Android/平板、多裝置同步、雙探針、LCD/OLED、預測、Artisan 檔案匯入；不阻礙 P0/P1。

## 測試、部署及實機驗收
先 pnpm install --frozen-lockfile，依 repo 指定 Node/pnpm 版本；pnpm check、pnpm exec playwright install chromium、pnpm e2e；沿用既有測試，新增 USB mock parser/timeout/disconnect/fragmented data/invalid/null/單探針及來源隔離測試。RoR 線性向量：固定25→0，+0.1°C/s→6，+0.25→15，+0.5→30，-0.25→-15；測雜訊、量化、缺值、不均勻取樣及延遲。E2E 覆蓋 USB mock、BT/RoR、事件、儲存、參考、比較、匯出、主題、異常。不可把自動化測試當真實 USB 驗證。
既有本機啟動 pnpm web（localhost:5173，依 repo 最新設定）；模擬器 pnpm dev:sim。優先免費既有部署、HTTPS；不支援 Web Serial 顯示提示，不假定 Android 支援。實機：關閉 Arduino IDE Serial Monitor 和 Artisan，Chrome/Edge 開網頁，USB 選 ESP32，確認 V0.4、室溫、握探針升溫、BT/RoR、開始/事件/下豆/儲存/歷史/匯出、拔線與30分鐘運作。高溫測試另做，系統非安全控制器。

## 執行順序與交付
1. 盤點 repo 與測試；2. USB adapter/單探針；3. 曲線及 RoR；4. 整合既有歷史、事件及參考；5. 測試、更新 README/CHANGELOG/PROGRESS、提交 GitHub、提供可操作 URL（若部署成功）或本機啟動指令。
請直接實作，不要只輸出規劃。回報修改檔案、功能、測試實際結果、未驗證事項、Commit SHA/PR、部署網址、實機操作與下一步。未完成實機驗收前 V0.6 仍是測試版。
