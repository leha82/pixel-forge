# pixel-forge GPU 워커를 Windows 작업 스케줄러에 등록한다. **관리자 PowerShell**에서 실행:
#   powershell -ExecutionPolicy Bypass -File gpu-worker\scripts\install-task.ps1
#
# - 트리거: 컴퓨터를 켤 때 (로그온 여부와 상관없이, 암호 저장 없이 S4U로 실행)
# - 실행: gpu-worker\scripts\run-worker.ps1 (워커가 죽으면 다시 켬, 로그는 gpu-worker\logs\)
# - 전원: 전원에 꽂혀 있을 때 절전·최대 절전을 끈다(꺼져 있으면 작업을 못 받음)
# 지우기: gpu-worker\scripts\uninstall-task.ps1

$ErrorActionPreference = 'Stop'
$taskName = 'pixel-forge GPU worker'

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    Write-Host '관리자 권한이 필요합니다. 시작 메뉴에서 PowerShell을 오른쪽 클릭 → "관리자 권한으로 실행" 후 다시 실행해 주세요.' -ForegroundColor Yellow
    exit 1
}

$runner = Join-Path $PSScriptRoot 'run-worker.ps1'
$root = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $root '.venv\Scripts\python.exe'))) { throw "가상환경이 없습니다: $root\.venv (gpu-worker\README.md의 설치를 먼저)" }
if (-not (Test-Path (Join-Path $root 'secrets\service-account.json'))) { throw "서비스 계정 키가 없습니다: $root\secrets\service-account.json" }

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$runner`"" `
    -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT1M'   # 부팅 1분 뒤 (네트워크·GPU 드라이버가 준비되도록)
# S4U: 로그온하지 않아도 실행, 암호를 저장하지 않음(인터넷 접속은 됨)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'pixel-forge: Firestore 작업 큐를 지켜보며 AI 도트 생성을 처리하는 연구실 GPU 워커' -Force | Out-Null
Write-Host "작업 스케줄러에 등록했습니다: $taskName" -ForegroundColor Green

# 전원에 꽂혀 있을 때 절전·최대 절전 끄기 (모니터 끄기는 그대로)
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
Write-Host '전원 연결 시 절전·최대 절전을 껐습니다.' -ForegroundColor Green

Start-ScheduledTask -TaskName $taskName
Write-Host '지금 워커를 시작했습니다. 모델을 불러오는 데 1분쯤 걸립니다.' -ForegroundColor Green
Write-Host "로그: $root\logs\worker-$(Get-Date -Format 'yyyyMMdd').log"
