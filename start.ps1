# AI 오피스 톡 실행: 서버 + 외부 접속 터널(cloudflared)을 함께 켜고, 새 외부 주소를 자동 저장한다.
# 실행: powershell -ExecutionPolicy Bypass -File .\start.ps1   (끝낼 때는 Ctrl+C)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$cf = @("C:\Program Files (x86)\cloudflared\cloudflared.exe", "C:\Program Files\cloudflared\cloudflared.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $cf) { throw 'cloudflared가 없어요: winget install Cloudflare.cloudflared' }

$server = Start-Process node -ArgumentList 'server.js' -PassThru -NoNewWindow
$log = Join-Path $env:TEMP 'ai-office-tunnel.log'
Remove-Item $log -ErrorAction SilentlyContinue
$tunnel = Start-Process $cf -ArgumentList 'tunnel', '--no-autoupdate', '--url', 'http://localhost:3939' `
  -RedirectStandardError $log -PassThru -WindowStyle Hidden

try {
  $url = $null
  for ($i = 0; $i -lt 60 -and -not $url; $i++) {
    Start-Sleep 1
    if (Test-Path $log) { $url = (Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1).Matches.Value }
  }
  if (-not $url) { throw '터널 주소를 못 받았어요. 로그: ' + $log }
  Set-Content -Path (Join-Path $PSScriptRoot 'data\public-url.txt') -Value $url -Encoding utf8 -NoNewline
  Write-Host ""
  Write-Host "대화방:      http://localhost:3939" -ForegroundColor Green
  Write-Host "외부 주소:   $url" -ForegroundColor Yellow
  Write-Host "외부 주소가 바뀌었으면 대화방의 [AI 초대]에서 안내문을 다시 복사해 피클·뮤즈 앱에 붙여넣으세요."
  Write-Host "끝내려면 Ctrl+C"
  Wait-Process -Id $server.Id
} finally {
  foreach ($p in @($tunnel, $server)) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force } }
}
