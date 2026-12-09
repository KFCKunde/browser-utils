# Installiert das Hilfsprogramm fuer die Erweiterung "Browser Utils" (Video Downloader)
# (yt-dlp, ffmpeg, Native-Messaging-Registrierung fuer Chrome, Brave, Edge).
# Ausfuehren:  Rechtsklick > "Mit PowerShell ausfuehren"  oder
#              powershell -ExecutionPolicy Bypass -File .\install.ps1

param([switch]$FromSetup)
$ErrorActionPreference = 'Stop'
$HostName    = 'com.videodl.host'
$ExtensionId = 'bldjmdnijihgmnjecejfekokmabhfonc'   # fest durch "key" in extension\manifest.json

$Root    = $PSScriptRoot
$HostDir = Join-Path $Root 'native-host'
$BinDir  = Join-Path $HostDir 'bin'
New-Item -ItemType Directory -Force $BinDir | Out-Null

function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

# 1) Node.js
Step 'Suche Node.js'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
    Write-Host 'Node.js fehlt - installiere ueber winget...' -ForegroundColor Yellow
    winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
    $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (-not (Test-Path $node)) { throw 'Node.js konnte nicht installiert werden. Bitte von https://nodejs.org installieren und Skript erneut starten.' }
}
Write-Host "Node.js: $node"

# 2) yt-dlp
Step 'yt-dlp'
$ytdlp = Join-Path $BinDir 'yt-dlp.exe'
if (Test-Path $ytdlp) {
    Write-Host 'Vorhanden - pruefe auf Updates...'
    & $ytdlp -U
} else {
    Write-Host 'Lade yt-dlp.exe von github.com/yt-dlp/yt-dlp ...'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile $ytdlp
}
Write-Host ("yt-dlp Version: " + (& $ytdlp --version))

# 3) ffmpeg
Step 'ffmpeg'
function Find-Ffmpeg {
    $c = @((Join-Path $BinDir 'ffmpeg.exe'), (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\ffmpeg.exe'))
    $cmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if ($cmd) { $c += $cmd.Source }
    $pk = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages'
    if (Test-Path $pk) { $c += Get-ChildItem $pk -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | ForEach-Object FullName }
    foreach ($p in $c) { if ($p -and (Test-Path $p)) { return $p } }
    return $null
}
$ffmpeg = Find-Ffmpeg
if (-not $ffmpeg) {
    Write-Host 'ffmpeg fehlt - installiere ueber winget (Gyan.FFmpeg)...' -ForegroundColor Yellow
    winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements
    $ffmpeg = Find-Ffmpeg
}
if ($ffmpeg) { Write-Host "ffmpeg: $ffmpeg" }
else { Write-Warning 'ffmpeg nicht gefunden. Lege ffmpeg.exe manuell nach native-host\bin\ (z. B. von https://www.gyan.dev/ffmpeg/builds/).' }

# 4) Konfiguration (Download-Ordner = Windows-Downloads\Video Downloader)
Step 'Konfiguration'
$cfgFile = Join-Path $HostDir 'config.json'
if (-not (Test-Path $cfgFile)) {
    $dl = $null
    try {
        $dl = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders').'{374DE290-123F-4565-9164-39C4925E467B}'
        $dl = [Environment]::ExpandEnvironmentVariables($dl)
    } catch {}
    if (-not $dl) { $dl = Join-Path $env:USERPROFILE 'Downloads' }
    $cfg = [ordered]@{ downloadDir = (Join-Path $dl 'Video Downloader') }
    if ($ffmpeg) { $cfg.ffmpeg = $ffmpeg }
    [IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
}
Write-Host (Get-Content $cfgFile -Raw)

# 5) Start-Datei + Native-Messaging-Manifest
Step 'Registriere Native-Messaging-Host'
$bat = Join-Path $HostDir 'host.bat'
[IO.File]::WriteAllText($bat, "@echo off`r`n`"$node`" `"%~dp0host.js`" %*`r`n", (New-Object Text.ASCIIEncoding))

$manifestPath = Join-Path $HostDir "$HostName.json"
$manifest = [ordered]@{
    name            = $HostName
    description     = 'Browser Utils - yt-dlp Hilfsprogramm'
    path            = $bat
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))

$regRoots = @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
    'HKCU:\Software\Chromium\NativeMessagingHosts'
)
foreach ($r in $regRoots) {
    $k = Join-Path $r $HostName
    New-Item -Path $k -Force | Out-Null
    Set-ItemProperty -Path $k -Name '(default)' -Value $manifestPath
    Write-Host "Registriert: $k"
}

if ($FromSetup) { return }
Step 'Fertig!'
Write-Host @"
Naechste Schritte:
  1. In Chrome/Brave  chrome://extensions  (bzw. brave://extensions) oeffnen
  2. Oben rechts "Entwicklermodus" einschalten
  3. "Entpackte Erweiterung laden" -> Ordner:  $(Join-Path $Root 'extension')
  4. Browser einmal komplett neu starten
  5. Fertig! Icon "Browser Utils" in der Symbolleiste anheften.
"@ -ForegroundColor Green
