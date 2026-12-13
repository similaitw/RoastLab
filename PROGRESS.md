# RoastLab 開發進度
更新：2026-12-08 晚間（台灣時間）。最新規格見 [HANDOFF.md](HANDOFF.md)，其單探針要求優先於舊三通道規格。

| 項目 | 狀態 | 證據／限制 |
|---|---|---|
| ESP32 + MAX31855 單探針 GPIO27 | 實機已驗證 | 常溫測試 |
| V0.4 USB 115200 / READ | 實機已驗證 | VER 回 V0.4；TEMP BT 19.00、AT 28.19；READ 28.19,-1.00,20.00 |
| V0.4 Artisan 連線 | 曾實機成功 | 作基準，不再依賴 Artisan |
| V0.4 韌體 GitHub 保存 | 已入庫 | `firmware/esp32-v04/`，原檔未修改 |
| V0.5 雙探針 | 暫停 | 測試版，未完整驗收；P26 預留 ET |
| LCD1602 | 暫停 | 0x3F 掃描及初始化成功，未顯示文字，缺電位轉換 |
| PR #5 | 已合併 main | 2a56b323911d5f3cc92c43879cfdc11e002383cc |
| 既有 Web / RoR / 模擬器 | 已有程式及文件 | 模擬驗證，測試已重新執行通過 |
| IndexedDB、歷史比較、參考疊圖、CSV/JSON | 已有第一版 | PR #5 文件，待實機整合 |
| Playwright E2E | 通過（模擬） | 7 個情境，含 USB mock |
| V0.6 單探針 Web Serial | 已實作，待實機驗證 | 96e6c54 初版；本次補 STOP/UNITS,C/VER 握手、READ 等回應或逾時、逾時/拔線留 null 缺口 |
| 溫度平滑 | 已實作 | 依時間計算，預設 EMA 3 秒，可選 SMA／中位數；RoR 15 秒線性迴歸 |
| 自動化測試 | 通過（模擬） | Vitest 單元測試 + Playwright E2E（含瀏覽器內模擬 V0.4 序列埠），非實機 |
| GitHub Pages 部署 | 已設定 | main 推送自動部署；Web Serial 需電腦版 Chrome／Edge |
| Android 手機 USB（WebUSB 驅動 CH340／CP210x／CDC-ACM） | 使用者回報可連線（12/13） | `apps/web/src/usbSerial.ts`；Android 一律走 WebUSB（Web Serial 清單找不到 OTG 晶片）；12/13 使用者 Android 手機回報 PR #8 後可連線，晶片型號未記錄；高溫與長時間烘焙未驗證；iPhone 不支援 |
| 手機直式／橫式版面 | 已實作，待手機實測 | PR #9：直式底部操作列、橫式左曲線右按鈕；E2E 以 Pixel 7 尺寸（412×839、863×360）檢查全部事件鈕不用捲動、讀數不被蓋住（模擬資料） |
| 真實高溫、30分鐘連續烘焙 | 待驗證 | 不宣稱正式穩定 |
| Wi-Fi/BLE、Android、同步 | 後續 | 不阻礙 V0.6 |

下一步：
1. 實機驗收（需使用者操作）：關閉 Arduino IDE 序列埠監控與 Artisan，Chrome／Edge 開 Pages 網址 → 連接 ESP32 → 確認顯示「韌體 V0.4 · °C 已確認」、室溫讀值、手握探針升溫、BT／RoR、開始／入豆／下豆／儲存／歷史／匯出、拔線後重連、連續 30 分鐘。
2. 依實機結果調整逾時與平滑預設。
3. P1：事件事後編輯、批次欄位（豆名、產區、重量等）、備份提醒。

本文件只記錄已知進度，不代表 V0.6 已通過實機驗收。
