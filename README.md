# RoastLab 咖啡烘豆監控系統

以 Artisan 為功能標竿，重新開發離線優先、跨平台、三通道熱電偶監控系統。ESP32 優先，Arduino Nano 備用；支援 Android、筆電、平板同步，Wi-Fi、BLE、USB，LCD 獨立顯示與本機紀錄。

目前完成 M0（不需硬體的軟體基礎）：協定定義與黃金測試向量、RoR／狀態機／指標引擎、可重現模擬器。尚無韌體與使用者介面，亦無任何實測資料。

## 開發
需要 Node 20+ 與 pnpm。
```
pnpm install
pnpm check                         # typecheck + 全部測試
pnpm sim -- --ws 8765              # 模擬器 WebSocket（模擬資料，非實測）
pnpm sim -- --stdout --fast        # 直接輸出一整批模擬烘焙 NDJSON
pnpm sim -- --ws 8765 --fault xt-open --fault drop   # 故障注入
pnpm gen:schema                    # 由 Zod 產生 JSON Schema
```
|目錄|內容|
|---|---|
|packages/protocol|訊息定義（Zod）、NDJSON 編解碼、序號去重與缺口追蹤；`fixtures/` 黃金範例；`schema/` JSON Schema|
|packages/roast-engine|RoR 線性迴歸、烘焙狀態機、階段指標與 DTR、TP 建議；`fixtures/` 黃金向量（解析解產生）|
|simulator|虛擬裝置（熱力模型、命令冪等、補傳、故障注入）與 CLI|

## 文件
- [開發規格](SPEC.md)
- [硬體](HARDWARE.md)
- [架構](ARCHITECTURE.md)
- [通訊協定](PROTOCOL.md)
- [開發路線](ROADMAP.md)
- [測試計畫](TEST_PLAN.md)
- [技術評估與加速方案](TECH_REVIEW.md)
- [Agent 規範](AGENTS.md)

參考：[Artisan](https://github.com/artisan-roaster-scope/artisan)。初期僅監控與紀錄，不控制加熱器。
