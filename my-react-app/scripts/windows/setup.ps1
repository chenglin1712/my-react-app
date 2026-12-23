# 安裝：建立專案內的 .venv、安裝 Python 與前端套件、建立／更新資料庫結構。可重複執行（已裝的會略過）。
#   powershell -ExecutionPolicy Bypass -File scripts\windows\setup.ps1
#   -SkipDb：只裝套件，不跑資料庫 migrate（資料庫還沒匯入時使用）
param([switch]$SkipDb)
. "$PSScriptRoot\_common.ps1"
Set-Location $script:Root

Write-Title '1/4 Python 虛擬環境（.venv）'
$venvPy = Get-VenvPython
if (-not (Test-Path $venvPy)) {
    $py = Find-Python312
    if (-not $py) { throw '找不到 Python 3.12。請先執行：winget install Python.Python.3.12（3.13 以上不支援）' }
    $exe = $py[0]; $a = @(); if ($py.Count -gt 1) { $a = $py[1..($py.Count - 1)] }
    & $exe @a -m venv (Join-Path $script:Root '.venv')
    if (-not (Test-Path $venvPy)) { throw '建立 .venv 失敗，請確認 Python 3.12 安裝完整' }
}
Write-Ok '.venv 就緒'

Write-Title '2/4 安裝 Python 套件（第一次較久，會下載 torch）'
# 不能直接 pip install -r requirements.txt：httpx 與 firebase-admin 的版本要求互相衝突，專案（含 CI）改用鎖定檔安裝。
# 鎖定檔含雜湊且已列出所有相依套件，所以用 --no-deps；Windows 專用的少數套件與 CPU 版 torch 另外補。
$env:PYTHONUTF8 = '1'   # 鎖定檔內有中文註解，Windows 預設編碼讀不了
& $venvPy -m pip install --upgrade pip --quiet
& $venvPy -m pip install --no-deps --require-hashes -r (Join-Path $script:Root 'requirements-dev.lock')
if ($LASTEXITCODE -ne 0) { throw 'pip 安裝失敗，請確認網路與 Python 版本（需 3.12）' }
$req = Get-Content (Join-Path $script:Root 'requirements.txt') -Encoding UTF8
$torch = ($req | Where-Object { $_ -match '^torch==' } | Select-Object -First 1)
$audio = ($req | Where-Object { $_ -match '^torchaudio==' } | Select-Object -First 1)
& $venvPy -m pip install --no-deps $torch $audio --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw 'torch 安裝失敗，請確認主機能連外網（download.pytorch.org）' }
# colorama：Windows 上 pytest 等套件需要；tzdata：Windows 沒有系統時區資料庫，Django 需要。兩者鎖定檔不含（鎖定檔是在 Linux 產生），故另裝
& $venvPy -m pip install colorama==0.4.6 tzdata
if ($LASTEXITCODE -ne 0) { throw 'pip 安裝 colorama／tzdata 失敗' }
& $venvPy -m pip check
if ($LASTEXITCODE -ne 0) { Write-Warn 'pip check 回報相依問題，請把上面的訊息給開發者' }

Write-Title '3/4 安裝前端套件（npm ci）'
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw '找不到 npm，請先安裝 Node.js：winget install OpenJS.NodeJS' }
& npm ci
if ($LASTEXITCODE -ne 0) { throw 'npm ci 失敗' }

Write-Title '4/4 資料庫結構'
if ($SkipDb) { Write-Warn '已略過（-SkipDb）。資料匯入後請再執行一次不帶 -SkipDb 的 setup.ps1' }
else {
    Push-Location (Join-Path $script:Root 'backend')
    try {
        & $venvPy manage.py migrate --noinput
        if ($LASTEXITCODE -ne 0) { throw 'Django migrate 失敗，請先執行 check-env.ps1 檢查資料庫連線' }
        & $venvPy manage.py seed_feature_flags
    } finally { Pop-Location }
}
Write-Host "`n安裝完成。下一步：scripts\windows\start.ps1" -ForegroundColor Green
