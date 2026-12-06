# RoastLab CLI

開發用命令列工具：產生模擬資料、驗證協定訊息、分析與匯出。**僅監測與分析，不控制加熱。**

## 需求與安裝
- Node.js ≥ 22.18（直接執行 TypeScript，不需編譯）。
- 開發依賴版本鎖定：`typescript 5.9.3`（Apache-2.0）、`@types/node 22.20.7`（MIT），僅用於型別檢查；執行期無第三方依賴。

```bash
npm ci
```

```bash
npm run check
```

## 指令
```bash
node apps/cli/bin/roastlab.ts help
```

|指令|用途|
|---|---|
|`simulate`|輸出模擬 NDJSON（hello 標示 `source: "simulator"`）|
|`validate [檔案\|-] [--strict]`|驗證每行訊息；回報無效行、序號重複、衝突、缺口、時間倒退|
|`analyze [檔案\|-] [--window 秒] [--json]`|事件、階段時間、DTR、BT RoR 摘要；缺事件顯示「未知」|
|`export csv [檔案\|-] [--window 秒]`|每筆樣本含 BT/ET RoR；無效值為空白儲存格|

結束碼：0 正常；1 資料錯誤（無效行、衝突、時間倒退，或 `--strict` 下有缺口）；2 用法錯誤。

### 範例
產生含 XT 斷偶、1% 遺失與重送的模擬資料並分析：
```bash
node apps/cli/bin/roastlab.ts simulate --seed 7 --fault xt:open@120-180 --drop-rate 0.01 --dup-rate 0.01 > /tmp/sim.ndjson
```

```bash
node apps/cli/bin/roastlab.ts validate /tmp/sim.ndjson
```

```bash
node apps/cli/bin/roastlab.ts analyze /tmp/sim.ndjson
```

管線串接：
```bash
node apps/cli/bin/roastlab.ts simulate | node apps/cli/bin/roastlab.ts export csv > /tmp/sim.csv
```

## 模組
|路徑|內容|
|---|---|
|`packages/protocol`|訊息型別、驗證、NDJSON 編解碼、序號去重與缺口、指令冪等帳本|
|`packages/roast-engine`|RoR 線性迴歸、烘焙狀態機、階段時間與 DTR、TP 輔助偵測|
|`simulator`|確定性模擬器（seed）、故障注入、遺失與重送|
|`apps/cli`|命令列介面|

## 設計決策（待確認）
- **RoR**：視窗 `(t − window, t]` 僅用過去資料；有效點少於 3 點或跨度不足視窗一半時為 null。
- **狀態機**：`idle → preheat → roasting → cooling → done`；「下豆」以 DROP 事件作為轉換點，未另設停留狀態。
- **事件時間**：TP 事件時間為最低點本身（偵測較晚發生）；其餘事件順序須不早於先前事件。
- **重複事件**：同一事件第二次記錄會被拒絕，修正須另建衍生版本（尚未實作）。
- **補傳起點**：`contiguousUntil` 回傳自 seq 0 起連續收到的最後序號；尚未收到 seq 0 時為 null，此時需請求完整歷史（協定欄位待定）。
- **協定擴充**：`event.source`（manual / auto_detect / simulator）、`hello.source`（hardware / simulator）為本次新增欄位，已同步至 PROTOCOL.md。

## 限制
- 模擬器為簡化一階熱傳模型，參數為手調，**曲線不代表任何實測或特定烘豆機**。
- 尚未實作：command 傳輸層、BLE 分片、WebSocket、SD 儲存、metadata、衍生版本、Artisan 匯入、PNG 匯出。
- `analyze` 將整個檔案載入記憶體；2 小時 2 Hz 約 1.4 萬筆，尚屬可行，未做長時間壓力測試。
- 未在 Windows/macOS 驗證；僅於 Linux、Node 22 測試。
