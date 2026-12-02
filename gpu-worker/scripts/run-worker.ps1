# pixel-forge GPU 워커 실행기 (작업 스케줄러가 부팅 때 실행)
# - 워커가 죽으면 30초 뒤 다시 켠다.
# - 이미 다른 워커가 돌고 있으면 바로 끝낸다(모델이 두 번 올라가 VRAM이 모자라지 않게).
# - 로그: gpu-worker\logs\worker-YYYYMMDD.log (14일 지난 것은 지움, git 무시)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot          # gpu-worker\
$python = Join-Path $root '.venv\Scripts\python.exe'
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null

$mutex = New-Object System.Threading.Mutex($false, 'Global\pixelforge-gpu-worker')
if (-not $mutex.WaitOne(0)) {
    Write-Output '다른 pixel-forge 워커가 이미 실행 중이라 끝냅니다.'
    exit 0
}

$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUNBUFFERED = '1'
Set-Location $root

try {
    while ($true) {
        Get-ChildItem $logs -Filter 'worker-*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item -Force
        $log = Join-Path $logs ("worker-{0}.log" -f (Get-Date -Format 'yyyyMMdd'))
        Add-Content -Path $log -Encoding utf8 -Value ("==== {0} 워커 시작 ====" -f (Get-Date -Format 's'))
        # PowerShell 5.1은 네이티브 프로그램의 stderr를 오류 레코드로 감싸므로 cmd로 그대로 넘긴다.
        & cmd.exe /c "`"$python`" -m worker >> `"$log`" 2>&1"
        $code = $LASTEXITCODE
        Add-Content -Path $log -Encoding utf8 -Value ("==== {0} 워커 종료 (코드 {1}), 30초 뒤 다시 시작 ====" -f (Get-Date -Format 's'), $code)
        Start-Sleep -Seconds 30
    }
}
finally {
    $mutex.ReleaseMutex()
}
