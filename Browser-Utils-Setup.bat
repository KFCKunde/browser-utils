<# : Browser Utils Setup (Batch-Kopf startet den PowerShell-Teil darunter)
@echo off
set "BU_SELF=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "iex ([IO.File]::ReadAllText($env:BU_SELF, [Text.Encoding]::UTF8))"
exit /b %errorlevel%
#>

# ============================================================================
#  Browser Utils – Setup
#  Holt die neueste Version von GitHub, prüft die Signatur, installiert alles
#  und öffnet den gewählten Browser. Danach aktualisiert sich alles selbst.
# ============================================================================

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = 'Browser Utils Setup'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = 'KFCKunde/browser-utils'
$Raw  = "https://raw.githubusercontent.com/$Repo/main/"
# Nur Pakete, die mit dem passenden privaten Schlüssel signiert sind, werden installiert.
$PublicKey = @'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA5EwIkLiPVho5ru2dO5GbGvg7A/T+Gx3Tpp/8wr9i4kQ=
-----END PUBLIC KEY-----
'@
$Target = if ($env:BU_SETUP_TARGET) { $env:BU_SETUP_TARGET } else { Join-Path $env:LOCALAPPDATA 'Browser Utils' }
$Keep = @('config.json', 'host.log', 'host.bat', 'com.videodl.host.json', 'bin')

function Title($t) { Write-Host "`n  $t" -ForegroundColor Cyan }
function Info($t)  { Write-Host "    $t" }
function Ok($t)    { Write-Host "    ✓ $t" -ForegroundColor Green }

try {
    Clear-Host
    Write-Host ''
    Write-Host '  ╔══════════════════════════════════════════╗' -ForegroundColor Magenta
    Write-Host '  ║          Browser Utils – Setup           ║' -ForegroundColor Magenta
    Write-Host '  ╚══════════════════════════════════════════╝' -ForegroundColor Magenta

    # ---------------------------------------------------------------- Browser
    $pf86 = ${env:ProgramFiles(x86)}
    $all = @(
        @{ Name = 'Brave';          Url = 'brave://extensions';  Exe = @("$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe", "$pf86\BraveSoftware\Brave-Browser\Application\brave.exe", "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe") },
        @{ Name = 'Google Chrome';  Url = 'chrome://extensions'; Exe = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "$pf86\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") },
        @{ Name = 'Microsoft Edge'; Url = 'edge://extensions';   Exe = @("$pf86\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") }
    )
    $found = @()
    foreach ($b in $all) {
        $exe = $b.Exe | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
        if ($exe) { $found += @{ Name = $b.Name; Url = $b.Url; Exe = $exe } }
    }
    if (-not $found.Count) { throw 'Kein unterstützter Browser gefunden (Brave, Chrome oder Edge).' }

    Title 'In welchen Browser soll Browser Utils?'
    for ($i = 0; $i -lt $found.Count; $i++) { Info "[$($i + 1)] $($found[$i].Name)" }
    $choice = 1
    if ($found.Count -gt 1) {
        $in = Read-Host "`n    Nummer eingeben (Enter = 1)"
        if ($in -match '^\d+$' -and [int]$in -ge 1 -and [int]$in -le $found.Count) { $choice = [int]$in }
    }
    $browser = $found[$choice - 1]
    Ok $browser.Name

    # ---------------------------------------------------------------- Node.js
    Title 'Node.js (für das Hilfsprogramm)'
    $node = (Get-Command node -ErrorAction SilentlyContinue).Source
    if (-not $node -and (Test-Path "$env:ProgramFiles\nodejs\node.exe")) { $node = "$env:ProgramFiles\nodejs\node.exe" }
    if (-not $node) {
        if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw 'Node.js fehlt und winget ist nicht verfügbar. Bitte Node.js von https://nodejs.org installieren und Setup erneut starten.' }
        Info 'Wird installiert (winget)...'
        winget install --id OpenJS.NodeJS.LTS -e --silent --accept-source-agreements --accept-package-agreements | Out-Null
        $node = "$env:ProgramFiles\nodejs\node.exe"
        if (-not (Test-Path $node)) { throw 'Node.js konnte nicht installiert werden. Bitte von https://nodejs.org installieren und Setup erneut starten.' }
    }
    Ok $node

    # ---------------------------------------------------------------- Download + Prüfung
    Title 'Neueste Version holen und prüfen'
    $tmp = Join-Path $env:TEMP ('bu-setup-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory $tmp | Out-Null
    $stamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Invoke-WebRequest -UseBasicParsing "$($Raw)releases/latest.json?t=$stamp" -OutFile "$tmp\latest.json"
    Invoke-WebRequest -UseBasicParsing "$($Raw)releases/latest.json.sig?t=$stamp" -OutFile "$tmp\latest.json.sig"
    $rel = Get-Content -Raw -Encoding UTF8 "$tmp\latest.json" | ConvertFrom-Json
    if ($rel.file -notmatch '^releases/[\w.-]+\.zip$') { throw 'Update-Beschreibung ungültig.' }
    Info "Version $($rel.version) wird geladen..."
    Invoke-WebRequest -UseBasicParsing "$($Raw)$($rel.file)?t=$stamp" -OutFile "$tmp\package.zip"

    [IO.File]::WriteAllText("$tmp\key.pem", $PublicKey)
    [IO.File]::WriteAllText("$tmp\verify.js", @'
const c = require('crypto'), fs = require('fs');
const [dir] = process.argv.slice(2);
const json = fs.readFileSync(dir + '/latest.json');
const sig = Buffer.from(fs.readFileSync(dir + '/latest.json.sig', 'utf8').trim(), 'base64');
if (!c.verify(null, json, c.createPublicKey(fs.readFileSync(dir + '/key.pem', 'utf8')), sig)) { console.log('Signatur ungültig'); process.exit(2); }
const rel = JSON.parse(json);
const hash = c.createHash('sha256').update(fs.readFileSync(dir + '/package.zip')).digest('hex');
if (rel.name !== 'browser-utils' || hash !== rel.sha256) { console.log('Prüfsumme falsch'); process.exit(3); }
console.log('ok');
'@)
    $res = & $node "$tmp\verify.js" $tmp
    if ($LASTEXITCODE -ne 0) { throw "Paket abgelehnt: $res – bitte nicht installieren." }
    Ok 'Signatur und Prüfsumme in Ordnung'

    # ---------------------------------------------------------------- Installieren
    Title 'Installieren'
    Expand-Archive -LiteralPath "$tmp\package.zip" -DestinationPath "$tmp\x" -Force
    $src = Join-Path $tmp 'x\Browser-Utils'
    if (-not (Test-Path "$src\extension\manifest.json")) { throw 'Paket unvollständig.' }
    $update = Test-Path "$Target\extension\manifest.json"
    New-Item -ItemType Directory -Force $Target | Out-Null
    if (Test-Path "$Target\extension") { Remove-Item -LiteralPath "$Target\extension" -Recurse -Force }
    Copy-Item -LiteralPath "$src\extension" -Destination "$Target\extension" -Recurse
    New-Item -ItemType Directory -Force "$Target\native-host" | Out-Null
    Get-ChildItem -LiteralPath "$src\native-host" -File | Where-Object { $Keep -notcontains $_.Name } | Copy-Item -Destination "$Target\native-host" -Force
    Get-ChildItem -LiteralPath $src -File | Copy-Item -Destination $Target -Force
    Copy-Item -LiteralPath $env:BU_SELF -Destination "$Target\Browser-Utils-Setup.bat" -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $tmp -Recurse -Force
    Ok "Dateien in $Target"

    if ($env:BU_SETUP_SKIP_HELPER) { Info '(Hilfsprogramm übersprungen)' }
    else {
        Title 'Hilfsprogramm einrichten (yt-dlp, ffmpeg) – kann 1-2 Minuten dauern'
        & (Join-Path $Target 'install.ps1') -FromSetup
        Ok 'Hilfsprogramm bereit'
    }

    # ---------------------------------------------------------------- Browser öffnen
    $extPath = Join-Path $Target 'extension'
    Set-Clipboard -Value $extPath
    Write-Host ''
    Write-Host '  ════════════════════════════════════════════' -ForegroundColor Green
    if ($update) {
        Write-Host "   Fertig! Browser Utils $($rel.version) ist aktualisiert." -ForegroundColor Green
        Write-Host '   Den Browser einmal neu starten – fertig.' -ForegroundColor Green
    } else {
        Write-Host "   Fast fertig! Jetzt nur noch in $($browser.Name):" -ForegroundColor Green
        Write-Host ''
        Write-Host '   1. Oben rechts "Entwicklermodus" einschalten'
        Write-Host '   2. "Entpackte Erweiterung laden" anklicken'
        Write-Host '   3. Strg+V drücken (Pfad ist schon kopiert) und'
        Write-Host '      "Ordner auswählen" klicken'
        Write-Host '   4. Browser einmal neu starten'
        Write-Host ''
        Write-Host '   Updates kommen danach automatisch.' -ForegroundColor Green
    }
    Write-Host '  ════════════════════════════════════════════' -ForegroundColor Green
    Write-Host "   Ordner: $extPath" -ForegroundColor DarkGray
    if (-not $update -and -not $env:BU_SETUP_NO_BROWSER) {
        Start-Process -FilePath $browser.Exe -ArgumentList $browser.Url
    }
    Write-Host ''
    if (-not $env:BU_SETUP_NO_PAUSE) { Read-Host '  Enter zum Schließen' | Out-Null }
    exit 0
}
catch {
    Write-Host ''
    Write-Host "  ✗ Fehler: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ''
    if (-not $env:BU_SETUP_NO_PAUSE) { Read-Host '  Enter zum Schließen' | Out-Null }
    exit 1
}
