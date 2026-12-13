# ESP32 V0.4 韌體（原檔保存）

`RoastLab_V04_ESP32/RoastLab_V04_ESP32.ino` 是使用者 2026-12-08 上傳、已在實機常溫驗證過的 V0.4 韌體，**原樣保存，不修改**（SHA-256 `aa693442ef93f67910350c093fc07d4c08893a520f9393cf766788d994d545c0`）。資料夾名稱與 .ino 同名，Arduino IDE 才能直接開啟。

- 板子：Ai-Thinker NodeMCU-32 V1.3（ESP32-S），Arduino IDE 選 NodeMCU-32S，CH340 USB。
- 接線：MAX31855 VCC=3V3、GND=GND、CLK=GPIO18、DO=GPIO19、CS=GPIO27（軟體 SPI）。
- 序列埠：115200 baud，8N1，指令以換行結束。韌體每 500ms 讀一次 MAX31855。

| 指令 | 回應 |
|---|---|
| `READ` | `AT,ET,BT`，例如 `28.19,-1.00,20.00`；AT 為 MAX31855 冷接點溫度，ET 固定 `-1.00`，BT 異常（斷偶／短路）時為 `-1.00` |
| `VER`／`VERSION` | `# RoastLab ESP32 V0.4` |
| `UNITS,C`／`UNITS,F` | `# OK` |
| `STOP` | `# DEBUG OFF` |
| `DEBUG` | `# DEBUG ON`，之後每 500ms 輸出 `# BT: … | AT: … | RAW: 0x…` |
| `TEMP` | 一行除錯資訊（含故障位元說明） |
| `CHAN`、`CHAN,xxxx` | `# Active channels set to …`（TC4 相容，無實際作用） |
| `FILT…` | `# OK`（TC4 相容，無實際作用） |

Web 介面（V0.6）只用 `STOP`、`UNITS,C`、`VER`、`READ`。韌體沒有序號、時戳或補傳，session、序號與事件都由瀏覽器端建立。

已驗證：常溫、VER、TEMP、READ、USB 通訊、Artisan 5.0.0 連線。未驗證：高溫、30 分鐘連續運作、Web Serial 實機連線。
