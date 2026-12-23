# 匯出資料庫（在「本機開發機」執行）：把兩個 PostgreSQL 資料庫存成 backups\*.dump，帶到學校主機匯入。
#   powershell -ExecutionPolicy Bypass -File scripts\windows\db-export.ps1
. "$PSScriptRoot\_common.ps1"
$pg = Find-PgBin
if (-not $pg) { throw '找不到 pg_dump，請確認 PostgreSQL 已安裝' }
$e = Read-DotEnv
$outDir = Join-Path $script:Root 'backups'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'

foreach ($pair in @(@('DATABASE_URL', 'django'), @('DICTIONARY_DATABASE_URL', 'dictionary'))) {
    $url = $e[$pair[0]]
    if (-not $url) { Write-Warn "$($pair[0]) 沒有設定，略過"; continue }
    $d = Split-DbUrl $url
    $file = Join-Path $outDir "yuanyu_$($pair[1])-$stamp.dump"
    $env:PGPASSWORD = $d.Password
    try {
        & (Join-Path $pg 'pg_dump.exe') -h $d.Host -p $d.Port -U $d.User -d $d.Database -Fc --no-owner --no-privileges -f $file
        if ($LASTEXITCODE -ne 0) { throw "pg_dump 失敗：$($d.Database)" }
    } finally { Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue }
    Write-Ok ("{0} -> {1}（{2:N1} MB）" -f $d.Database, $file, ((Get-Item $file).Length / 1MB))
}
Write-Host "`n把 backups\ 裡最新的兩個 .dump 帶到學校主機的 backups\ 資料夾（資料含使用者資料，請用隨身碟，不要上傳雲端）。" -ForegroundColor Yellow
