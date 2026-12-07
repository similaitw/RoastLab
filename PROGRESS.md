# RoastLab 開發進度
更新：2026-12-08（台灣時間）。最新規格見 [HANDOFF.md](HANDOFF.md)，其單探針要求優先於舊三通道規格。

| 項目 | 狀態 | 證據／限制 |
|---|---|---|
| ESP32 + MAX31855 單探針 GPIO27 | 實機已驗證 | 常溫測試 |
| V0.4 USB 115200 / READ | 實機已驗證 | VER 回 V0.4；TEMP BT 19.00、AT 28.19；READ 28.19,-1.00,20.00 |
| V0.4 Artisan 連線 | 曾實機成功 | 作基準，不再依賴 Artisan |
| V0.4 韌體 GitHub 保存 | 待查核 | 保留原版，不覆蓋 |
| V0.5 雙探針 | 暫停 | 測試版，未完整驗收；P26 預留 ET |
| LCD1602 | 暫停 | 0x3F 掃描及初始化成功，未顯示文字，缺電位轉換 |
| PR #5 | 已合併 main | 2a56b323911d5f3cc92c43879cfdc11e002383cc |
| 既有 Web / RoR / 模擬器 | 已有程式及文件 | 模擬驗證，未重新執行測試 |
| IndexedDB、歷史比較、參考疊圖、CSV/JSON | 已有第一版 | PR #5 文件，待實機整合 |
| Playwright E2E | 已有架構 | 模擬資料，未重新執行 CI |
| V0.6 單探針 Web Serial | 待實作及實機驗證 | 本次優先 |
| 真實高溫、30分鐘連續烘焙 | 待驗證 | 不宣稱正式穩定 |
| Wi-Fi/BLE、Android、同步 | 後續 | 不阻礙 V0.6 |

下一步：依 HANDOFF.md 盤點最新 repository，沿用現有 React/uPlot 與共用 roast-engine，新增 V0.4 USB adapter（READ 每500ms、第三欄 BT、ET/XT 隱藏），實作斷線/缺值、原始資料持久化、曲線與事件，執行測試及提交。LCD、Artisan、雙探針不列入目前必要條件。

本文件只記錄已知進度，不代表 V0.6 已完成或部署。
