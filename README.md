# RoastLab 咖啡烘豆監控系統

以 Artisan 為功能標竿，重新開發離線優先、跨平台、三通道熱電偶監控系統。ESP32 優先，Arduino Nano 備用；支援 Android、筆電、平板同步，Wi-Fi、BLE、USB，LCD 獨立顯示與本機紀錄。

目前為規格與模擬階段：已有開發用 [CLI](docs/CLI.md)（模擬器、協定驗證、RoR 與階段分析），尚無韌體或應用程式，亦無任何實測資料。

## 文件
- [開發規格](SPEC.md)
- [硬體](HARDWARE.md)
- [架構](ARCHITECTURE.md)
- [通訊協定](PROTOCOL.md)
- [開發路線](ROADMAP.md)
- [測試計畫](TEST_PLAN.md)
- [Agent 規範](AGENTS.md)
- [CLI 工具](docs/CLI.md)

參考：[Artisan](https://github.com/artisan-roaster-scope/artisan)。初期僅監控與紀錄，不控制加熱器。
