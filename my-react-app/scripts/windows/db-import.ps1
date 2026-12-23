# 匯入資料庫（在「學校主機」執行）：建立資料庫，並匯入 backups\ 內最新的 .dump。
# 會先檢查目標資料庫是否已有資料；有資料時需加 -Force 才會覆蓋。
#   powershell -ExecutionPolicy Bypass -File scripts\windows\db-import.ps1
param([switch]$Force)
. "$PSScriptRoot\_common.ps1"
$pg = Find-PgBin
if (-not $pg) { throw '找不到 PostgreSQL 工具，請先安裝：winget install PostgreSQL.PostgreSQL.18' }
$e = Read-DotEnv
$psql = Join-Path $pg 'psql.exe'

foreach ($pair in @(@('DATABASE_URL', 'django'), @('DICTIONARY_DATABASE_URL', 'dictionary'))) {
    $url = $e[$pair[0]]
    if (-not $url) { throw "$($pair[0]) 沒有設定，請先編輯 .env" }
    $d = Split-DbUrl $url
    $dump = Get-ChildItem (Join-Path $script:Root "backups\yuanyu_$($pair[1])-*.dump") -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $dump) { Write-Warn "backups\ 內找不到 yuanyu_$($pair[1])-*.dump，略過 $($d.Database)"; continue }
    $env:PGPASSWORD = $d.Password
    try {
        $exists = & $psql -h $d.Host -p $d.Port -U $d.User -d postgres -tAc "select 1 from pg_database where datname='$($d.Database)'"
        if ($LASTEXITCODE -ne 0) { throw "連不上 PostgreSQL（$($d.Host):$($d.Port)），請確認服務已啟動、帳密與 .env 一致" }
        if ("$exists".Trim() -ne '1') {
            & $psql -h $d.Host -p $d.Port -U $d.User -d postgres -c "create database `"$($d.Database)`" encoding 'UTF8' template template0" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "建立資料庫 $($d.Database) 失敗" }
            Write-Ok "已建立資料庫 $($d.Database)"
        } else {
            $tables = & $psql -h $d.Host -p $d.Port -U $d.User -d $d.Database -tAc "select count(*) from information_schema.tables where table_schema='public'"
            # 查詢失敗或結果不是數字時，一律當成「無法確認是空的」，不繼續覆蓋
            if ($LASTEXITCODE -ne 0 -or "$tables".Trim() -notmatch '^\d+$') { throw "無法確認 $($d.Database) 是否已有資料，已中止" }
            if ([int]"$tables".Trim() -gt 0 -and -not $Force) {
                Write-Warn "$($d.Database) 已經有 $("$tables".Trim()) 張資料表，為避免覆蓋已略過。確定要覆蓋請加 -Force"
                continue
            }
        }
        $restoreArgs = @('-h', $d.Host, '-p', $d.Port, '-U', $d.User, '-d', $d.Database, '--no-owner', '--no-privileges')
        if ($Force) { $restoreArgs += @('--clean', '--if-exists') }
        & (Join-Path $pg 'pg_restore.exe') @restoreArgs $dump.FullName
        if ($LASTEXITCODE -ne 0) { $failed = $true; Write-Bad "$($d.Database) 匯入時 pg_restore 回報錯誤（結束碼 $LASTEXITCODE）" '請看上方輸出；若是權限或擴充套件問題，修好後加 -Force 重跑'; continue }
        Write-Ok "$($d.Database) 匯入完成（$($dump.Name)）"
    } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
}
if ($script:Failures -gt 0) { Write-Host "`n有匯入失敗，請處理後再執行。" -ForegroundColor Red; exit 1 }
Write-Host "`n接著執行 scripts\windows\setup.ps1，補上資料庫結構的更新（migrate）。" -ForegroundColor Green
