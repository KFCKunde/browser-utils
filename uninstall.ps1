# Entfernt die Native-Messaging-Registrierung (heruntergeladene Videos bleiben erhalten).
$HostName = 'com.videodl.host'
foreach ($r in 'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
               'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts',
               'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
               'HKCU:\Software\Chromium\NativeMessagingHosts') {
    $k = Join-Path $r $HostName
    if (Test-Path $k) { Remove-Item $k -Force; Write-Host "Entfernt: $k" }
}
Write-Host 'Fertig. Die Erweiterung selbst unter chrome://extensions bzw. brave://extensions entfernen.'
