# RoastLab 咖啡烘豆監控系統

以 Artisan 為功能標竿，重新開發離線優先、跨平台、三通道熱電偶監控系統。ESP32 優先，Arduino Nano 備用；支援 Android、筆電、平板同步，Wi-Fi、BLE、USB，LCD 獨立顯示與本機紀錄。

已完成 M0（協定、RoR／狀態機／指標引擎、可重現模擬器）與 Web 監控介面初版（接模擬器），以及烘焙紀錄第一版（存在瀏覽器本機、歷史比較、JSON／CSV 匯出）。尚無韌體，亦無任何實測資料。硬體選定 ESP32 + LCD 1602。

## 目前版本：V0.6 單探針 USB 監控（測試版）
最新實機條件與需求以 [HANDOFF.md](HANDOFF.md) 為準，進度見 [PROGRESS.md](PROGRESS.md)；下方原三通道、LCD、Wi‑Fi 敘述為長期規劃。

- 硬體：NodeMCU-32S（CH340）+ MAX31855 ×1 + K 型熱電偶 ×1，BT 接 GPIO27。韌體 V0.4 原檔保存在 [firmware/esp32-v04](firmware/esp32-v04/)（常溫實機驗證，請勿覆蓋）。
- 使用：電腦版 Chrome／Edge 開啟 GitHub Pages 網址（HTTPS，網址列加 `?serial` 亦可），按「連接 ESP32 (USB)」選 ESP32 的 COM 埠。先關閉 Arduino IDE 序列埠監控與 Artisan，否則埠會被占用。
- Android 手機（測試版，未實機驗證）：手機版 Chrome 的 Web Serial 清單多半只列藍牙裝置，所以 Android 一律改用 WebUSB，直接驅動板上的 USB 晶片（CH340／CH341、CP2102 等 CP210x、CH9102／CH343 與 ESP32 內建 USB 等 CDC-ACM）。用 OTG 轉接頭接 ESP32，開同一個網址，按「連接 ESP32 (USB)」後選清單裡的晶片；清單是空的就按「列出全部 USB 裝置」，若晶片不支援，畫面會顯示 VID:PID 方便回報。iPhone 沒有 WebUSB，無法使用。
- 連線流程：開埠後等 ESP32 重新開機約 1.5 秒 → 送 `STOP`、`UNITS,C`、`VER` 確認攝氏與韌體版本 → 每約 500ms 送 `READ`，等到回應或 1 秒逾時才送下一筆。逾時、斷偶、拔線都記為缺值（null），不補 0、不沿用上一筆；斷線會在曲線留下缺口。
- 曲線：BT 平滑預設 EMA 3 秒（可改 SMA、中位數或原始值，視窗 1–8 秒，依實際時間計算），RoR 為 15 秒線性迴歸（°C/min）。平滑只影響畫面與 RoR，紀錄保留原始溫度。
- 本機：`pnpm web` 開 http://localhost:5173 預設即為 USB 模式；接模擬器請加 `?ws=ws://localhost:8765`，展示模式加 `?demo`。
- 自動化測試（含瀏覽器內模擬 V0.4 序列埠的 E2E）不等於實機驗證；Web Serial 實機連線、高溫與 30 分鐘連續運作尚未驗證。

## 開發
需要 Node 20+ 與 pnpm。
```
pnpm install
pnpm check                         # typecheck + 全部測試
pnpm sim -- --ws 8765              # 模擬器 WebSocket（模擬資料，非實測）
pnpm sim -- --stdout --fast        # 直接輸出一整批模擬烘焙 NDJSON
pnpm sim -- --ws 8765 --fault xt-open --fault drop   # 故障注入；xt-open@10-30 可指定批次第 10–30 秒
pnpm e2e                           # Playwright 端對端（Web + 模擬器；首次需 pnpm exec playwright install chromium）
pnpm gen:schema                    # 由 Zod 產生 JSON Schema
pnpm sim -- --stdout --fast > sim.ndjson
pnpm roastlab -- validate sim.ndjson         # 驗證：無效行、重複、衝突、缺口
pnpm roastlab -- analyze sim.ndjson          # 事件、階段、DTR、RoR 摘要
pnpm roastlab -- export csv sim.ndjson       # CSV（無效值為空白）
```
### 用模擬器測試 Web 介面
開兩個終端機：
```
pnpm dev:sim                       # 模擬器（手動模式，等網頁下命令）；加 -- --speed 5 可 5 倍速
pnpm web                           # 開啟 http://localhost:5173/?ws=ws://localhost:8765
```
介面：右上 ⚙ 可開關 ET／XT 通道（未安裝探棒時關閉，只影響畫面與警示，原始資料照常記錄）、RoR 線與視窗、深淺主題，設定存在瀏覽器。事件按鈕會標示「下一步」與已標記時間；筆電可用鍵盤 C 入豆、1–6 烘焙事件、D 下豆、E 冷卻完成。手機直拿時讀數黏在頂端、事件鈕與下豆固定在底部拇指區；橫拿時左邊整個高度是曲線，右欄放讀數，按鈕固定在右下角。火力／風門／轉速紀錄往下捲就有。
烘焙紀錄：烘焙進入「完成」（冷卻完成）時自動存檔，冷卻中或斷線時也可按頂列「儲存紀錄」；同一批次只存一次。右上 ☰ 開啟紀錄列表，可改標題與備註（原始溫度與事件不會被改）、刪除（介面內確認）、勾選 2–3 筆以入豆對齊比較 BT（可加 ET、BT RoR）並對照各里程碑時間與發展時間比例；單筆可匯出 JSON（完整資料）或 CSV，也可匯入 JSON。**紀錄只存在這台裝置的瀏覽器（IndexedDB），不會上傳**；換瀏覽器或清除網站資料就會看不到，無痕視窗關閉後即消失，重要紀錄請匯出 JSON 備份。模擬資料在列表、比較圖與匯出檔（`simulated` 欄、檔名 `-SIMULATED`）都會標示。
參考曲線：曲線區的「參考曲線」可從已儲存紀錄選一筆，或匯入 RoastRecord JSON（樣本與事件逐筆驗證）。參考以入豆對齊，虛線疊在圖上並標出參考里程碑，讀數區顯示「與參考差」與下一個參考里程碑倒數。匯入的參考檔只在當次頁面使用，不會存進紀錄。`apps/web/test/fixtures/reference-sim.json` 是模擬器產生的示範參考（模擬資料，非實測）。
線上展示：HTTPS 網址（GitHub Pages／Vercel）預設為 USB Web Serial 模式；加 `?demo` 進入「展示模式」，在瀏覽器內執行模擬器（可調 1–20 倍速、自動操作、重新開始），資料皆為模擬、非實測。HTTPS 頁面不能連不加密的 `ws://`，要連 WebSocket 裝置請以 `?ws=wss://…` 指定。
手機測試：電腦與手機連同一個 Wi‑Fi，改用 `pnpm web:lan`，手機瀏覽器開終端機顯示的 Network 網址（如 `http://192.168.x.x:5173`），網頁會自動連到同一台電腦的模擬器（8765 埠）。電腦防火牆需允許 5173、8765。以 http://IP 連線時瀏覽器不允許保持螢幕常亮，介面會提示；localhost 或 HTTPS 才會自動常亮。
流程：開始監測 → 入豆 → 轉黃 → 一爆 → 下豆 → 冷卻完成。可停掉再重開模擬器以外的連線（例如重新整理頁面、關閉 Wi‑Fi）觀察補傳；`pnpm sim -- --ws 8765 --manual --fault xt-open --fault drop` 測試斷偶與傳輸中斷。連到其他位址用 `?ws=ws://主機:埠`。
|目錄|內容|
|---|---|
|packages/protocol|訊息定義（Zod）、NDJSON 編解碼、序號去重與缺口追蹤；`fixtures/` 黃金範例；`schema/` JSON Schema|
|packages/roast-engine|RoR 線性迴歸、烘焙狀態機、階段指標與 DTR、TP 建議；`fixtures/` 黃金向量（解析解產生）|
|simulator|虛擬裝置（熱力模型、命令冪等、補傳、故障注入）與 CLI|
|packages/lcd|LCD 1602 版面參考實作與黃金向量|
|apps/cli|`roastlab` 命令列：validate／analyze／export csv，檢查與分析 NDJSON 紀錄|
|firmware/esp32-v04|ESP32 V0.4 韌體原檔（Arduino IDE，實機驗證版，僅保存不修改）|
|apps/web|Web 監控介面（React + uPlot）：即時曲線、RoR、事件、LCD 預覽、階段分析、斷線補傳、參考曲線疊圖（第一版）|

## 文件
- [開發規格](SPEC.md)
- [硬體](HARDWARE.md)
- [架構](ARCHITECTURE.md)
- [通訊協定](PROTOCOL.md)
- [開發路線](ROADMAP.md)
- [測試計畫](TEST_PLAN.md)
- [技術評估與加速方案](TECH_REVIEW.md)
- [接線草案（未實測）](docs/WIRING.md)
- [Agent 規範](AGENTS.md)

參考：[Artisan](https://github.com/artisan-roaster-scope/artisan)（GPL-3.0，僅作功能參考，不複製程式碼）。初期僅監控與紀錄，不控制加熱器。

授權：[MIT](LICENSE)。
