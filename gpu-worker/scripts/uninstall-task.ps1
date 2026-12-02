# pixel-forge GPU 워커의 작업 스케줄러 등록을 지우고, 돌고 있는 워커를 멈춘다. 관리자 PowerShell에서 실행:
#   powershell -ExecutionPolicy Bypass -File gpu-worker\scripts\uninstall-task.ps1
# (절전 설정은 되돌리지 않는다. 필요하면 설정 → 시스템 → 전원에서 바꾼다)

$taskName = 'pixel-forge GPU worker'
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "등록을 지웠습니다: $taskName" -ForegroundColor Green
} else {
    Write-Host "등록된 작업이 없습니다: $taskName"
}
# 작업을 멈춰도 남은 워커 프로세스(이 레포의 .venv python)가 있으면 끝낸다.
$root = Split-Path -Parent $PSScriptRoot
Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" |
    Where-Object { $_.ExecutablePath -like (Join-Path $root '.venv\*') -and $_.CommandLine -like '*-m worker*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; Write-Host "워커 프로세스를 멈췄습니다: $($_.ProcessId)" }
