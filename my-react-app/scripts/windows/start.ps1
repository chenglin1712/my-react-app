# 啟動：開三個視窗分別跑 Django、FastAPI、前端，然後用瀏覽器開 http://localhost:5173
#   powershell -ExecutionPolicy Bypass -File scripts\windows\start.ps1
# 關閉時把那三個視窗關掉即可。
. "$PSScriptRoot\_common.ps1"
Set-Location $script:Root
$venvPy = Get-VenvPython
if (-not (Test-Path $venvPy)) { throw '還沒安裝，請先執行 scripts\windows\setup.ps1' }

# 用 -NoExit 讓視窗留著，出錯時看得到訊息。路徑用單引號包起來，資料夾名稱有空白也沒問題。
$cmds = @(
    @{ Title = 'Django 8000';  Cmd = "& '$venvPy' run.py" },
    @{ Title = 'FastAPI 8001'; Cmd = "& '$venvPy' run_fastapi.py" },
    @{ Title = '前端 5173';    Cmd = "npm run dev" }
)
foreach ($c in $cmds) {
    $inner = "`$Host.UI.RawUI.WindowTitle = '$($c.Title)'; Set-Location '$script:Root'; $($c.Cmd)"
    Start-Process powershell -ArgumentList '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $inner
}
Write-Host '三個服務啟動中，約 10 秒後開啟瀏覽器…（請用 localhost，登入的授權網域只有 localhost）'
Start-Sleep -Seconds 10
Start-Process 'http://localhost:5173'
