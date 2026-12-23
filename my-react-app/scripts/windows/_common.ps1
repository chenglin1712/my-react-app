# 共用函式（被其他腳本以 . "$PSScriptRoot\_common.ps1" 載入）。
# 所有路徑都以「這個腳本所在位置往上兩層」＝專案根目錄為準，專案放在哪個磁碟或資料夾都可以。
$ErrorActionPreference = 'Stop'
$script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$script:Failures = 0

function Write-Ok($msg)   { Write-Host "  [通過] $msg" -ForegroundColor Green }
function Write-Bad($msg, $fix) {
    $script:Failures++
    Write-Host "  [失敗] $msg" -ForegroundColor Red
    if ($fix) { Write-Host "         修法：$fix" -ForegroundColor Yellow }
}
function Write-Warn($msg) { Write-Host "  [注意] $msg" -ForegroundColor Yellow }
function Write-Title($msg) { Write-Host ""; Write-Host "== $msg ==" -ForegroundColor Cyan }

# 讀 .env（KEY=VALUE，忽略註解與空行）；不存在回傳空 hashtable。值不會被印出。
function Read-DotEnv([string]$Path = (Join-Path $script:Root '.env')) {
    $map = @{}
    if (-not (Test-Path $Path)) { return $map }
    foreach ($line in Get-Content -Path $Path -Encoding UTF8) {
        if ($line -match '^\s*#' -or $line -notmatch '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { continue }
        $map[$Matches[1]] = $Matches[2].Trim().Trim('"').Trim("'")
    }
    return $map
}

# 專案用的 Python：優先用專案內 .venv，其次 py -3.12，最後 PATH 上的 python（必須是 3.12）
function Get-VenvPython { Join-Path $script:Root '.venv\Scripts\python.exe' }
function Find-Python312 {
    $candidates = @()
    # 可用環境變數 PYTHON312 直接指定 python.exe（py 啟動器找不到 3.12 時使用）
    if ($env:PYTHON312 -and (Test-Path $env:PYTHON312)) { $candidates += ,@($env:PYTHON312) }
    if (Get-Command py -ErrorAction SilentlyContinue) { $candidates += ,@('py', '-3.12') }
    if (Get-Command python -ErrorAction SilentlyContinue) { $candidates += ,@('python') }
    foreach ($c in $candidates) {
        try {
            $exe = $c[0]; $args2 = @(); if ($c.Count -gt 1) { $args2 = $c[1..($c.Count - 1)] }
            $v = & $exe @args2 -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
            if ($v -eq '3.12') { return ,$c }
        } catch { }
    }
    return $null
}

# PostgreSQL 的 bin 資料夾（psql、pg_dump、pg_restore 所在）：先看 PATH，再找標準安裝位置
function Find-PgBin {
    $cmd = Get-Command pg_dump -ErrorAction SilentlyContinue
    if ($cmd) { return Split-Path $cmd.Source }
    $found = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if ($found) { return $found.DirectoryName }
    return $null
}

# 把 postgresql://user:pass@host:port/db 拆開（密碼只放在 PGPASSWORD，不出現在指令列或畫面上）
function Split-DbUrl([string]$Url) {
    $u = [Uri]$Url
    $userInfo = $u.UserInfo.Split(':', 2)
    [pscustomobject]@{
        User     = [Uri]::UnescapeDataString($userInfo[0])
        Password = if ($userInfo.Count -gt 1) { [Uri]::UnescapeDataString($userInfo[1]) } else { '' }
        Host     = $u.Host
        Port     = if ($u.Port -gt 0) { $u.Port } else { 5432 }
        Database = $u.AbsolutePath.TrimStart('/')
    }
}

function Test-PortFree([int]$Port) {
    $busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
    return -not $busy
}
