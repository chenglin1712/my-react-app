# 搬到學校 Windows 主機：安裝與啟動

這份文件讓專案在「學校的 Windows 主機」跑起來，同時不影響本機開發。
原則：**程式與設定寫法只有一份**，兩台電腦的差異只放在 `.env`（不進版控）。路徑一律相對於專案根目錄，專案放在哪個磁碟、哪個資料夾都可以。

## 一、在本機先準備（搬家前）

1. 確認最新程式已 push，且 CI 通過。
2. 匯出資料庫：

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\windows\db-export.ps1
   ```

   會在 `backups\` 產生 `yuanyu_django-*.dump` 與 `yuanyu_dictionary-*.dump`。
3. 準備要帶走的東西（用隨身碟，**不要上傳雲端**，因為含使用者資料與私鑰）：

   | 項目 | 說明 |
   |---|---|
   | 整個專案資料夾 | 可用 `git clone`，或直接拷貝；**不要帶** `node_modules`、`.venv`、`dist`、`logs`。外層資料夾含 `.git` 與 `.github`，要整個拷 |
   | `.env` | 秘密值的來源，學校主機的 `.env` 以它為基礎改（見下方第三步） |
   | `serviceAccountKey.json` | 放專案根目錄（Firebase 私鑰） |
   | `backups\*.dump` | 兩個資料庫的匯出檔 |
   | （選用）`%USERPROFILE%\.cache\torch\hub\checkpoints\wav2vec2_fairseq_base_ls960.pth` | 語音比對的模型權重。沒帶也可以，第一次使用語音比對時會自動下載數百 MB |

## 二、學校主機安裝軟體（一次性，以系統管理員開 PowerShell）

```powershell
winget install Python.Python.3.12
winget install OpenJS.NodeJS
winget install PostgreSQL.PostgreSQL.18
winget install Gyan.FFmpeg
winget install Git.Git
```

- **Python 必須是 3.12**（3.13 以上不支援）。
- PostgreSQL 安裝時會要你設定 `postgres` 帳號的密碼，記下來，下一步要用。
- 裝完後**關掉 PowerShell 再重開**，PATH 才會更新。
- 若 PowerShell 說「禁止執行指令碼」，在該視窗輸入 `Set-ExecutionPolicy -Scope Process Bypass`（只對目前視窗有效）。

## 三、設定 `.env`

1. 把 `.env.school.example` 複製成 `.env`。
2. 照檔案裡的說明，把「從本機 .env 抄過來」的那些值填上。
3. 資料庫兩行的密碼改成學校主機 PostgreSQL 的密碼。
4. 對照表：

   | 變數 | 本機 `.env` | 學校主機 `.env` |
   |---|---|---|
   | `FIREBASE_SERVICE_ACCOUNT_PATH` | 可維持絕對路徑 | `serviceAccountKey.json`（相對於專案根目錄） |
   | `LOG_DIR` | 可維持 | **刪掉**（預設寫到專案內的 `logs\`） |
   | `FFMPEG_PATH` | 可維持 | **刪掉**（ffmpeg 已在 PATH） |
   | `DATABASE_URL`、`DICTIONARY_DATABASE_URL` | 本機資料庫 | 學校主機資料庫（密碼不同） |
   | `VITE_WATCH_POLLING` | 專案在網路磁碟時維持預設（`true`） | `false` |

## 四、安裝與啟動

在專案根目錄開 PowerShell：

```powershell
# 1. 預檢：檢查軟體、.env、連接埠（只讀取，不改東西）。
#    第一次執行時，「資料庫連線」那幾項失敗是正常的（資料庫還沒匯入），其他項目要先全部通過
powershell -ExecutionPolicy Bypass -File scripts\windows\check-env.ps1

# 2. 安裝套件（建立 .venv、pip、npm ci；資料庫還沒匯入就加 -SkipDb）
powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1 -SkipDb

# 3. 匯入資料庫（會建立資料庫；已有資料時不覆蓋，要覆蓋加 -Force）
powershell -ExecutionPolicy Bypass -File scripts\windows\db-import.ps1

# 4. 再跑一次 setup，補上資料庫結構更新（migrate）
powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1

# 5. 啟動（開三個視窗，並自動開啟瀏覽器）
powershell -ExecutionPolicy Bypass -File scripts\windows\start.ps1
```

啟動後請用 **http://localhost:5173** 開啟。要用 `localhost`，不要用 `127.0.0.1` 或區網 IP，因為 Firebase 登入的授權網域預設只有 `localhost`。要從別台電腦或手機連線，需先在 Firebase 主控台把該網域加進授權網域，並調整 `ALLOWED_ORIGINS`，本文件不涵蓋。

關閉：把「Django 8000」「FastAPI 8001」「前端 5173」三個視窗關掉。

## 五、之後本機持續開發，學校主機怎麼同步

1. 本機：開發、commit、push。
2. 學校主機：`git pull`，再執行 `scripts\windows\setup.ps1`（已裝的套件會略過，只補新套件與新的 migration）。
3. 資料有更動時：本機 `db-export.ps1` → 隨身碟 → 學校 `db-import.ps1 -Force`（會覆蓋學校主機的資料）。
4. `.env` 新增了變數：先看 `.env.example` 與 `.env.school.example` 有沒有新增項目，再執行 `check-env.ps1`（它只檢查必要的幾項，不會列出所有缺的變數）。

## 六、Docker 備案（原生安裝有問題時才用）

需要 Docker Desktop（Compose 2.24 以上），且學校主機的 PostgreSQL 要允許 Docker 連線：

1. `postgresql.conf` 的 `listen_addresses` 設 `'*'`（或至少包含 Docker 的網段），`pg_hba.conf` 加一行允許 Docker 網段，重啟 PostgreSQL 服務。
2. 在 `.env` 加兩行（給容器用，主機名稱是 `host.docker.internal`）：

   ```
   DATABASE_URL_DOCKER=postgresql://postgres:密碼@host.docker.internal:5432/yuanyu_django
   DICTIONARY_DATABASE_URL_DOCKER=postgresql://postgres:密碼@host.docker.internal:5432/yuanyu_dictionary
   ```
3. 啟動：

   ```powershell
   docker compose -f docker-compose.yml -f docker-compose.school.yml up --build
   ```

   Docker 只啟動 Django（8000）與 FastAPI（8001）；前端仍用 `npm run dev` 另外開。

## 七、疑難排解

| 現象 | 處理 |
|---|---|
| `check-env` 說找不到 Python 3.12 | 安裝 3.12 後重開 PowerShell；`py -3.12 --version` 要能顯示版本 |
| pip 安裝失敗 | 確認是 Python 3.12，且主機能連外網 |
| 埠被佔用 | 關掉佔用的程式（可能是前一次啟動的視窗沒關） |
| 網頁開得起來但登入失敗 | 確認網址是 `localhost:5173`，並檢查 `.env` 的 Firebase 設定與 `serviceAccountKey.json` |
| 資料庫連不上 | 確認 PostgreSQL 服務（`postgresql-x64-18`）已啟動、密碼與 `.env` 一致 |
| 語音比對失敗 | ffmpeg 沒在 PATH，安裝後重開 PowerShell；其他功能不受影響 |
| 啟動就報 `LOG_DIR`／`FFMPEG_PATH` 路徑錯誤 | 這是從本機 `.env` 抄來的值，刪掉那兩行 |

## 八、給之後開發的人

- 程式碼不得寫死本機路徑。`scripts/check_no_local_paths.py` 會掃描已追蹤的檔案，CI 會執行；真的需要例外時在該行加 `# local-path-ok`。
- 新增路徑類設定時，相對路徑請以專案根目錄為基準（參考 `backend/config/firebase_init.py` 的 `resolve_service_account_path`）。
