# 通訊協定 v0.1 草案
USB 採 UTF-8 NDJSON；Wi-Fi WebSocket 每訊息一個 JSON；BLE GATT 採分片、長度與重組，MTU/UUID 待定。三通道共用邏輯訊息；版本不符須拒絕或協商。
樣本示例（模擬）：
```json
{"v":1,"type":"sample","session_id":"demo","boot_id":"boot-1","seq":42,"elapsed_ms":42000,"bt":125.25,"et":190.5,"xt":null,"faults":{"xt":"open"}}
```
溫度 °C，RoR °C/min，時間毫秒；null 表示無效。序號在 session/boot 範圍單調遞增，樣本與事件可共用序號空間。實際日期以同步 RTC/主機時鐘保存，單調時間不受校時影響。
訊息種類：hello（能力及版本）、status、sample、event、command、ack、error、history_request、history_chunk、history_end。command 含 request_id、session_id、action、參數；ack 含 request_id、結果及正式事件序號；重送同 request_id 不重複執行。補傳請求含 boot/session 及 after_seq，缺資料明確回報。命令與歷史資料傳輸不得阻塞取樣。配對/區域網路控制權限與驗證待實作，不直接暴露未授權控制端點。
## 實作約定
- 單一事實來源：`packages/protocol` 以 Zod 定義，產出 JSON Schema；`packages/protocol/fixtures/` 存放正常、斷偶、重送、亂序、版本不符等黃金範例，韌體與前端測試共用。
- SD 紀錄沿用本協定訊息，每批次一個 NDJSON 檔，逐行含 seq 與 CRC32，只附加不覆寫。
- USB 另有 Artisan TC4 相容模式（115200 baud），該模式下僅輸出 TC4 回應；模式切換方式待定，欄位格式待實機確認。
