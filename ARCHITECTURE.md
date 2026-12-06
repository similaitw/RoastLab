# 系統架構
熱電偶 → ESP32 感測驅動 → 取樣與烘焙狀態機 → LCD / SD / 通訊管理 → 手機、筆電、平板。
ESP32 為即時時間、序號及事件權威，裝置為副本。Wi-Fi STA/AP 為多端主通道，BLE、USB 為直接備援；三者可並存但操作事件由主控統一確認。斷線從最後序號補傳，重複資料去重。重開機建立新的 boot ID，未完成批次需恢復或明確標記中斷。
## 建議技術
PlatformIO + Arduino Framework + FreeRTOS 任務分離（取樣獨立高優先權）、NimBLE、ESPAsyncWebServer、ArduinoJson；純 C++ 核心以 `pio test -e native` 在電腦測試。前端 pnpm workspace + React/TypeScript/Vite；即時圖 uPlot，歷史分析 ECharts 按需載入；IndexedDB（Dexie）（現況：歷史比較第一版沿用 uPlot，IndexedDB 以原生 API 實作，未加 Dexie）。協定以 Zod 定義並產出 JSON Schema，C++ 與 TS 共用黃金測試向量。選用 Cloudflare Workers D1/R2。皆待原型驗證，評估細節見 [TECH_REVIEW](TECH_REVIEW.md)。
## 平台與安全來源限制
ESP32 以 HTTP 提供的頁面非安全來源，不能用 Service Worker、Web Serial、Web Bluetooth；HTTPS 頁面連 `ws://` 區網裝置會被混合內容封鎖。因此分工為：ESP32 內建免安裝頁面（Wi‑Fi）、HTTPS PWA（筆電 Web Serial／Web Bluetooth）、Android Capacitor App（Wi‑Fi/USB/BLE 原生）、後期 Tauri 桌面版。瀏覽器 USB/BLE 支援不可假設一致；無網際網路須能載入本地 UI。
## Artisan 相容
USB 序列埠提供 TC4 相容模式，可直接以 Artisan 監控；與 NDJSON 模式切換、不可混送。欄位格式待實機確認。
## 目錄
firmware/esp32、firmware/arduino-nano、apps/web、apps/android、apps/desktop、packages/protocol、packages/roast-engine、packages/chart-engine、packages/profile-designer、packages/artisan-importer、profiles、hardware、simulator、tests、docs、cloud。
## 資料模型
批次 UUID、原始樣本、事件、metadata、revision；原始資料不可覆寫，修正另存差異版本。同步衝突採 revision 比對並提示，不靜默覆蓋。雲端不在即時關鍵路徑。
