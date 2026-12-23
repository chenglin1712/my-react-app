# 預檢：檢查這台電腦能不能跑專案（只讀取，不改任何東西）。
#   powershell -ExecutionPolicy Bypass -File scripts\windows\check-env.ps1
. "$PSScriptRoot\_common.ps1"
Write-Host "專案位置：$script:Root"

Write-Title '軟體'
$py = Find-Python312
if ($py) { Write-Ok 'Python 3.12' } else { Write-Bad '找不到 Python 3.12（3.13 以上不支援）' 'winget install Python.Python.3.12' }
$nodeV = try { (& node -v) -replace '^v', '' } catch { $null }
if ($nodeV) {
    $parts = $nodeV.Split('.') | ForEach-Object { [int]$_ }
    if (($parts[0] -gt 22) -or ($parts[0] -eq 22 -and $parts[1] -ge 12) -or ($parts[0] -eq 20 -and $parts[1] -ge 19)) { Write-Ok "Node $nodeV" }
    else { Write-Bad "Node $nodeV 太舊（需要 20.19 以上或 22.12 以上）" 'winget install OpenJS.NodeJS' }
} else { Write-Bad '找不到 Node.js' 'winget install OpenJS.NodeJS' }
if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { Write-Ok 'ffmpeg 在 PATH 內' } else { Write-Warn '找不到 ffmpeg：只有「語音比對」功能不能用，其他不受影響（winget install Gyan.FFmpeg）' }
$pg = Find-PgBin
if ($pg) { Write-Ok "PostgreSQL 工具：$pg" } else { Write-Bad '找不到 PostgreSQL（psql／pg_dump）' 'winget install PostgreSQL.PostgreSQL.18' }

Write-Title '.env 設定'
$envFile = Join-Path $script:Root '.env'
if (-not (Test-Path $envFile)) {
    Write-Bad '專案根目錄沒有 .env' '複製 .env.school.example 為 .env，再從本機 .env 抄過秘密值'
} else {
    $e = Read-DotEnv
    foreach ($k in 'DJANGO_SECRET_KEY', 'ANTHROPIC_API_KEY', 'DATABASE_URL', 'DICTIONARY_DATABASE_URL', 'VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_PROJECT_ID', 'CLOUD_API_KEY', 'INTERNAL_API_SECRET') {
        if ($e[$k]) { Write-Ok "$k 已設定" } else { Write-Bad "$k 沒有設定" '從本機 .env 抄過來' }
    }
    $sa = $e['FIREBASE_SERVICE_ACCOUNT_PATH']
    if (-not $sa) { $sa = 'serviceAccountKey.json' }
    $saFull = if ([IO.Path]::IsPathRooted($sa)) { $sa } else { Join-Path $script:Root $sa }
    if (Test-Path $saFull -PathType Leaf) { Write-Ok "服務帳戶金鑰存在（$sa）" } else { Write-Bad "找不到服務帳戶金鑰：$saFull" '把 serviceAccountKey.json 放到專案根目錄' }
    foreach ($k in 'LOG_DIR', 'FFMPEG_PATH') {
        $v = $e[$k]
        if ($v -and [IO.Path]::IsPathRooted($v) -and -not (Test-Path (Split-Path $v -Parent))) {
            Write-Bad "$k 指向這台電腦上不存在的位置：$v" "把 $k 這一行刪掉（這是從別台電腦抄來的）"
        }
    }
    if ($e['AUTH_DEV_BYPASS'] -eq 'True') { Write-Warn 'AUTH_DEV_BYPASS=True：登入驗證被略過，只適合開發' }
}

Write-Title '資料庫連線'
if ($pg -and (Test-Path $envFile)) {
    foreach ($k in 'DATABASE_URL', 'DICTIONARY_DATABASE_URL') {
        if (-not $e[$k]) { continue }
        $d = $null
        try { $d = Split-DbUrl $e[$k] } catch { Write-Bad "$k 格式不正確" '格式：postgresql://帳號:密碼@localhost:5432/資料庫名' }
        if (-not $d) { continue }
        $env:PGPASSWORD = $d.Password
        # psql 連不上時會寫 stderr；在 Windows PowerShell 5.1 搭配 Stop 會變成例外，所以這段改成 Continue，只看輸出與結束碼
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $out = & (Join-Path $pg 'psql.exe') -h $d.Host -p $d.Port -U $d.User -d $d.Database -tAc 'select 1' 2>&1
        $code = $LASTEXITCODE
        $ErrorActionPreference = $prev
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
        if ($code -eq 0 -and "$out".Trim() -eq '1') { Write-Ok "$k 連得上（資料庫 $($d.Database)）" }
        else { Write-Bad "$k 連不上資料庫 $($d.Database)" '確認 PostgreSQL 服務已啟動、帳密正確；資料庫還沒建立的話，先執行 db-import.ps1（第一次預檢時這項失敗是正常的）' }
    }
}

Write-Title '連接埠'
foreach ($p in 5173, 8000, 8001) {
    if (Test-PortFree $p) { Write-Ok "埠 $p 可用" } else { Write-Bad "埠 $p 已被佔用" '關掉佔用的程式，或是專案已經在跑了' }
}

Write-Host ""
if ($script:Failures -eq 0) { Write-Host '預檢全部通過。' -ForegroundColor Green; exit 0 }
Write-Host "有 $script:Failures 項失敗，請依「修法」處理後再執行一次。" -ForegroundColor Red; exit 1
