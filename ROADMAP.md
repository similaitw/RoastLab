# 開發路線
0. （與硬體並行）protocol + 黃金測試向量、roast-engine（RoR、狀態機、指標）、確定性模擬器與故障注入、CI。
1. 確認板型與接線，逐一驗證三感測器、LCD、USB；USB 先提供 Artisan TC4 相容模式。
2. 完成取樣、SD 記錄、狀態機、故障處理、Wi-Fi/BLE 與補傳。
3. ESP32 內建 Web 頁：即時曲線、RoR、事件；模擬器端對端測試。
4. HTTPS PWA（Web Serial／Web Bluetooth）、階段分析、參考曲線。
5. Android、桌面直接通訊及多端同步。
6. 歷史紀錄、編輯、版本、匯出、比較。
7. 曲線設計器、警示、Artisan 匯入驗證。
8. 實機烘焙、校正、長時間及斷線測試。
9. 選用雲端備份與外殼；自動控制另立安全評估。
里程碑對應：M0＝步驟 0；M1＝步驟 1–2；M2＝步驟 3；M3＝步驟 4、6。詳見 [TECH_REVIEW](TECH_REVIEW.md)。
目前：M0 軟體部分完成；步驟 3 的 Web 介面完成第二版版面（通道開關、階段進度、操作改善）並以模擬器驗證（尚未部署到 ESP32、尚無 Playwright 自動化 E2E）。韌體 native 測試待 M1 建立 PlatformIO 專案時接上共用向量。
