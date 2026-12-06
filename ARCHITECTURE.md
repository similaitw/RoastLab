# 系統架構
熱電偶 → ESP32 感測驅動 → 取樣與烘焙狀態機 → LCD / SD / 通訊管理 → 手機、筆電、平板。
ESP32 為即時時間、序號及事件權威，裝置為副本。Wi-Fi STA/AP 為多端主通道，BLE、USB 為直接備援；三者可並存但操作事件由主控統一確認。斷線從最後序號補傳，重複資料去重。重開機建立新的 boot ID，未完成批次需恢復或明確標記中斷。
## 建議技術
PlatformIO + Arduino Framework；React/TypeScript/Vite + ECharts + PWA；Android Capacitor 原生 BLE/USB 橋接；桌面 Tauri 或 Serial Bridge；SD/LittleFS、IndexedDB；選用 Cloudflare Workers D1/R2。皆待原型驗證。瀏覽器 USB/BLE 支援不可假設一致；無網際網路須能載入本地 UI。
## 目錄
firmware/esp32、firmware/arduino-nano、apps/web、apps/android、apps/desktop、packages/protocol、packages/roast-engine、packages/chart-engine、packages/profile-designer、packages/artisan-importer、profiles、hardware、simulator、tests、docs、cloud。
## 資料模型
批次 UUID、原始樣本、事件、metadata、revision；原始資料不可覆寫，修正另存差異版本。同步衝突採 revision 比對並提示，不靜默覆蓋。雲端不在即時關鍵路徑。
