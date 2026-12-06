# 技術評估與加速方案
版本：0.1（2026-12-06）。本文件審查既有規格，提出可加速開發的技術與規劃調整；標「待實測」者需原型驗證後才可定案。

## 一、規格審查發現的問題
|#|問題|影響|調整|
|---|---|---|---|
|1|ESP32 以 HTTP 提供 UI 時不是安全來源（secure context），Service Worker、Web Bluetooth、Web Serial 皆不可用|「ESP32 提供 PWA」無法安裝或離線快取|ESP32 頁面定位為免安裝 HTTP 網頁（資料來源即 ESP32，本身不需離線快取）；PWA 另以 HTTPS 託管|
|2|HTTPS 託管頁面連 `ws://` 區域網路裝置屬混合內容，瀏覽器封鎖|HTTPS PWA 無法經 Wi‑Fi 連 ESP32|HTTPS PWA 只走 Web Serial／Web Bluetooth；Wi‑Fi 走 ESP32 自帶頁面或 Android 原生 App|
|3|ECharts 完整版體積大，ESP32 Flash 有限|韌體分割區不足、手機載入慢|即時曲線改用 uPlot（體積小、專為時間序列）；ECharts 僅供歷史分析頁按需載入|
|4|RoR、狀態機、指標須同時存在於韌體（C++，LCD 顯示）與前端（TS，重算歷史）|兩份實作容易不一致|定義單一演算法規格 + 共用黃金測試向量（fixtures），兩端同跑同一批測試|
|5|規格範圍大，未定義 MVP|開發失焦、長期無可用成果|切出 M0–M3 里程碑（見第三節）|
|6|路線圖第 1 步即依賴硬體|硬體未定前全部卡住|模擬器、協定、演算法提前且與硬體並行|
|7|未定義 SD 寫入格式與斷電恢復策略|斷電可能損毀整份紀錄|採附加寫入（append-only）、逐筆 CRC、每批次獨立檔（見第二節）|
|8|Artisan `.alog` 為 Python 字面值（dict repr）文字，不是 JSON|直接 `JSON.parse` 會失敗|匯入器需實作 Python 字面值解析子集；以實際檔案測試|
|9|未決定授權|Artisan 為 GPL-3.0，參考其程式碼的方式受影響|先決定 RoastLab 授權；維持只參考功能、不複製程式碼|

## 二、可加速開發的技術
### 1. 先相容 Artisan，立即可用（最大加速）
韌體 USB 序列埠額外實作 Artisan 支援的 TC4 相容指令（Artisan 端選 TC4、115200 baud）。如此硬體一接好，筆電就能直接用 Artisan 監控、記錄與畫曲線，RoastLab 自家 App 可逐步補上，不會出現長期無工具可用的空窗。
- 限制：TC4 模式下序列埠不得輸出其他內容，與 NDJSON 協定需以開機模式或指令切換，不可混送。
- READ 回應欄位順序（第一欄為環境溫度）需對照 Artisan 原始碼與實機確認，待實測。
- Artisan 另有 WebSocket 裝置（Meter → WebSocket），可作為 Wi‑Fi 相容方案，訊息格式待查證。

### 2. 單一事實來源的協定與測試向量
- `packages/protocol`：以 TypeScript + Zod 定義訊息，產出 JSON Schema。
- `packages/protocol/fixtures/`：黃金 JSON 範例（正常、斷偶、重送、亂序、版本不符）。Vitest 與韌體 PlatformIO native 測試讀同一批檔案。
- RoR／狀態機同樣以 `fixtures/roast-engine/*.json`（輸入樣本 → 預期輸出）驗證 C++ 與 TS 兩份實作。

### 3. 韌體不需實機的測試
- 將取樣、狀態機、RoR、SD 記錄格式寫成不依賴 Arduino API 的純 C++ 模組，透過介面注入感測器與時鐘。
- `pio test -e native` 在電腦上跑 Unity 測試，GitHub Actions 可自動執行。
- 可選：Wokwi 模擬 ESP32 與 LCD；熱電偶模組可能需自訂晶片模型，待評估。

### 4. 模擬器作為虛擬裝置
`simulator` 以 Node 實作，透過相同協定提供 WebSocket 與虛擬序列埠（NDJSON），內含：可設定種子的熱力模型（入豆回溫、一爆前 RoR 下降）、故障注入（斷偶、漏樣、重開機、斷線、重複送、亂序）、播放歷史 CSV。前端在無硬體下開發，所有模擬資料一律標示「模擬」。

### 5. 韌體架構
- FreeRTOS：取樣任務獨立且高優先權，經佇列交給 LCD／SD／通訊任務；通訊或 SD 卡住不影響取樣。
- BLE 用 NimBLE-Arduino（記憶體占用較原生 Bluedroid 小，利於 Wi‑Fi 與 BLE 並存）。
- 網路：ESPAsyncWebServer + WebSocket；JSON 用 ArduinoJson。
- LCD：已選 1602 字元型，I2C 背板用 LiquidCrystal_I2C 類函式庫（版本待鎖定）；版面見 HARDWARE。
- 板型：已選 ESP32（傳統款）。RAM 較 S3 小，Wi‑Fi＋BLE 並存更需 NimBLE；USB 經板載 USB‑UART 晶片，非原生 USB。未定開發板前不指定腳位。
- 時間：無 RTC 時由主機於 hello 後下發時間；樣本仍以單調 `elapsed_ms` 為準。

### 6. SD 紀錄格式
每批次一個 NDJSON 檔，逐行含 `seq` 與 CRC32；只附加不覆寫；定期 flush（間隔待測，兼顧壽命與資料遺失量）。開機時掃描最後完整行恢復，未結束批次標記中斷。可直接重用協定訊息格式，補傳時免轉換。

### 7. 前端
- pnpm workspace 管理 monorepo（`apps/*`、`packages/*`）；Vite + React + TypeScript。
- 即時圖：uPlot；歷史分析：ECharts 按需載入。
- 本機資料：IndexedDB（Dexie）。
- 測試：Vitest、fast-check（以隨機序列驗證去重、重送、亂序、補傳的屬性）、Playwright（以模擬器跑端對端）。
- ESP32 內建頁面：獨立精簡建置（gzip 後設體積上限，數值待分割區確定）。

### 8. 平台分工（取代「單一 PWA」假設）
|平台|Wi‑Fi|USB|BLE|形式|
|---|---|---|---|---|
|任何瀏覽器|ESP32 內建 HTTP 頁面|—|—|免安裝|
|筆電 Chrome/Edge|—|Web Serial|Web Bluetooth|HTTPS PWA|
|Android|Capacitor 原生 WebSocket|原生 USB 外掛|原生 BLE 外掛|App|
|筆電離線完整功能|Tauri（後期）|〃|〃|App|
Android Chrome 的 Web Bluetooth 可用；Web Serial on Android 支援程度待實測。Capacitor／Tauri 延後，先以前兩列涵蓋需求。

### 9. 工程流程
GitHub Actions：lint、Vitest、`pio test -e native`、`pio run`（ESP32 建置）。版本以 lockfile 鎖定；新增依賴需記錄授權。重大決策以 `docs/adr/` 簡短記錄。

## 三、建議 MVP 里程碑
|里程碑|內容|需硬體|
|---|---|---|
|M0|protocol + fixtures、roast-engine（RoR、狀態機、指標）、模擬器、CI|否|
|M1|ESP32 讀三通道 + USB：TC4 相容（可用 Artisan）+ NDJSON；SD 紀錄；LCD|是|
|M2|ESP32 內建 Web 頁：Wi‑Fi 即時曲線、RoR、事件；多端同步與補傳|是（可先用模擬器）|
|M3|HTTPS PWA（Web Serial／BLE）、歷史、匯出、比較|否|
|後續|Android App、曲線設計器、`.alog` 匯入、Tauri、雲端備份|—|

## 四、與 roast-master 的關係
`H:\AI_Project\roast-master` 為早期原型（Arduino 雙通道 `BT,ET` 文字輸出 + Node SerialPort/Socket.io + React + Supabase）。其資料格式無序號、無無效值表示，不符本規格；不直接沿用，僅參考其模擬升溫段落與 UI 想法。

## 五、待使用者決定
1. ~~板型與 LCD~~：已選 ESP32 與 LCD 1602（2026-12-06）；開發板確切型號、I2C 背板待確認。
2. ~~授權~~：MIT（2026-12-06）。
3. 是否同意 M1 先做 Artisan TC4 相容。
