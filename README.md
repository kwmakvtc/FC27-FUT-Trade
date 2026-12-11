# FC27 FUT Trade Terminal

股票市場風格嘅 **EA Sports FC 27 Ultimate Team** 實時行情、SBC 情報、Rating 最低價（支援 FC27 Item Score）及多時段炒賣分析終端。

## 功能一覽

- **實時股票終端 UI (`public/`)**：
  - 頂部即時滾動行情跑馬燈（WebSocket 實時推送更新，價格變動紅綠閃爍）。
  - 綜合市場指數、Fodder 狗糧指數 (83-88 OVR)、頂級 Meta 指數 (89+ OVR) 走勢圖。
  - 急升榜 / 急跌抄底榜、完整市場篩選器（搜尋、Rating、位置、排序、Sparkline 迷你走勢）。
- **最值得炒賣球員掃描器（4 大時段）**：
  - 支援 **每半小時 (`30m`)、4小時 (`4h`)、12小時 (`12h`)、過去24小時 (`24h`)**。
  - 自動計算區間高低、波幅 %、均值回歸買入點、建議目標賣價、扣除 **EA 5% 轉會市場稅** 後淨利潤與 ROI %，並評出 `Trade Score (0-100)` 及訊號（低位吸納 DIP / 波段炒賣 SWING / 跨平台價差 ARB / 強勢突破）。
- **目前 Rating 上最平球員 & FC27 Item Score**：
  - 涵蓋 `80` 至 `91+` OVR，對比各 Rating 最低 BIN 及 **Coins / Item Score 點數成本**，自動標出性價比最高嘅 SBC 狗糧 Rating。
- **SBC 市場情報 + 自選監察 + 5% 稅率計數機**：
  - 顯示有效 SBC 估計成本、獎勵、倒數時間及受影響 Rating。
  - 支援自選監察名單（買入/賣出目標價提示）及批量 5% 稅率利潤計算。

## 數據來源說明

1. **EA Official Ratings API (`drop-api.ea.com`)**：無需 Cloudflare 驗證，自動載入真實球員評級、位置、球會、聯賽、頭像與卡面。
2. **FUTWIZ / Futbin / FUT.GG**：三者目前均有 Cloudflare 防護，伺服器不會繞過防護；若可正常存取會自動同步，若受 Cloudflare 限制則會清楚顯示狀態。
3. **Chrome / Edge 伴侶擴充插件 (`extension/`)**：
   - 當你平時用自己瀏覽器睇 `futbin.com`、`fut.gg` 或 `futwiz.com` 時，載入 `extension/` 資料夾即可一鍵將頁面內嘅實時價錢、Cheapest by Rating 同 SBC 數據同步入本地 SQLite (`data/fc27_market.db`)，立即覆蓋基準模擬價 (`SIM` → `LIVE`)。

## 安裝與啟動

```bash
npm install
npm start
```

啟動後打開瀏覽器前往：<http://localhost:3727>

## 發佈到 GitHub Pages（自己網上用）

本專案已內建 **雙模式引擎** 同 **GitHub Actions 自動部署**（[.github/workflows/pages.yml](.github/workflows/pages.yml)）：

1. 於 GitHub 建立 Repository `FC27-FUT-Trade`（對應 `origin`: `https://github.com/kwmakvtc/FC27-FUT-Trade.git`）。
2. 推送程式碼到 `main` 分支：
   ```bash
   git push -u origin main
   ```
3. 去 GitHub Repo → **Settings → Pages → Build and deployment → Source** 揀選 **GitHub Actions**。
4. 完成後打開 `https://kwmakvtc.github.io/FC27-FUT-Trade/` 即可使用！GitHub Actions 亦會每 30 分鐘自動抓取最新 EA 官方球員庫並重新生成快照。
5. 如需完整 24 小時在線 Node.js + WebSocket + Chrome 插件同步伺服器，可用附帶嘅 `render.yaml` 部署到 Render 免費方案。
