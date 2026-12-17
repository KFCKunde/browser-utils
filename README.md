# Browser Utils (Brave & Chrome)

Eine Erweiterung, vier Bereiche – alles im dunklen Menü über das Icon.

## ⬇ Installieren in 1 Minute (Brave, Chrome oder Edge)
1. **[Browser-Utils-Setup.zip herunterladen](https://github.com/KFCKunde/browser-utils/raw/main/Browser-Utils-Setup.zip)**, öffnen und **`Browser-Utils-Setup.bat`** doppelklicken.
   Falls Windows warnt: „Weitere Informationen“ → „Trotzdem ausführen“.
2. Browser auswählen – das Setup holt die neueste Version, prüft die Signatur, richtet alles ein und öffnet die Erweiterungsseite.
3. Im Browser: **Entwicklermodus** an → **Entpackte Erweiterung laden** → **Strg+V** → **Ordner auswählen** → Browser neu starten.

Danach kommen alle Updates automatisch.

## 🔊 Audio
- **Volume Booster:** Lautstärke pro Tab von 0 % bis **1000 %** (Regler + Schnellwahl). Die Stufe steht als Zahl auf dem Icon.
  Wo die Seite es nicht direkt erlaubt (z. B. DRM), wird automatisch der Tab-Ton abgegriffen – Vollbild dann ggf. mit **F11**.
- **Andere Tabs stummschalten:** ein Klick, alle anderen Tabs sind still. „Ton an“ macht genau diese wieder laut.

## 🎬 Video
- **Geschwindigkeit** 0,25× bis 4× für alle Videos im Tab, auf jeder Seite. Auf der Seite: **+** / **−**.
- **Bild-in-Bild:** Video im schwebenden Fenster – auch auf Seiten, die das sonst verbieten. Auf der Seite: **Alt+P**.
- **Standbild:** aktuelles Videobild in voller Auflösung als PNG speichern (Downloads/Browser Utils/Standbilder). Auf der Seite: **Alt+S**.
- **A–B-Schleife:** einen Abschnitt endlos wiederholen. Auf der Seite: **Alt+L** (1× = A, 2× = B, 3× = aus).

## ▶ YouTube & Twitch
- **Sponsoren überspringen:** Werbe-, Eigenwerbungs- und Abo-Aufruf-Abschnitte werden automatisch übersprungen (Community-Daten von SponsorBlock, mit „Zurück“-Knopf). Alle Abschnitte sind farbig in der Zeitleiste markiert. Datenschutz: es werden nur 4 Zeichen eines Hashes der Video-ID gesendet.
- **Dislikes anzeigen:** geschätzte Daumen-runter-Zahl am Dislike-Knopf (Return YouTube Dislike).
- **Shorts ausblenden** (optional).
- **Twitch-Kanalpunkte:** Bonus wird automatisch eingesammelt.

## ⬇ Download
- MP4, WebM, MP3, M4A in Tief / Mittel / Hoch (360p / 720p / bis 4K bzw. 128 / 192 / 320 kbit/s).
- **Nur Ausschnitt:** z. B. von 1:20 bis 2:45 (Knopf „jetzt“ übernimmt die aktuelle Videozeit). In der Leiste über ✂.
- **Livestream-Aufnahme** (Twitch, YouTube live, TikTok live, Kick …): „Aufnehmen“ → läuft mit Zeit + Größe → „■ Stopp & Speichern“.
- Wahlweise Leiste unter dem Video oder nur über das Menü (Einstellung unter Tools).
- Gespeichert wird in `Downloads\Video Downloader`.

## 🧰 Tools
- **Werbeblocker:** nutzt die bekannten Filterlisten **EasyList, EasyList Germany und EasyPrivacy** (wie uBlock Origin / Adblock Plus) plus eine eigene Liste: rund 15.000 Sperrregeln gegen Werbe- und Tracking-Server und über 14.000 Regeln, die Werbeflächen ausblenden – auf allen Seiten, inkl. gesponserter Google-Suchergebnisse. **YouTube:** Werbung wird vorgespult bzw. übersprungen. **Twitch:** Banner-/Overlay-Werbung wird ausgeblendet. Werbung im Stream wird (experimentell) gegen denselben Stream ohne Werbung getauscht – anonym, ohne deine Twitch-Anmeldung. Klappt das nicht, wird die Werbung stumm geschaltet und verdeckt, bis der Stream weiterläuft. Abschaltbar unter „Twitch: werbefreier Ersatz-Stream“. Pro Seite: **Einmal erlauben** (nur dieser Tab, bis du ihn schließt) oder **Immer erlauben**; erlaubte Seiten lassen sich in der Liste wieder entfernen. Ganz abschaltbar über den Schalter. Läuft komplett im Browser, es wird nichts nach außen gesendet.
- **Text aus Bild (OCR):** Bereich auf der Seite aufziehen → Text wird erkannt und in die Zwischenablage kopiert.
  Nutzt die in Windows eingebaute Texterkennung (Deutsch, Englisch, … je nach installierten Sprachen).
- **Bot-Check (Twitch & Kick):** Auf Twitch- und Kick-Livestreams erscheint neben der Zuschauerzahl bzw. dem Folgen-Knopf ein Schild mit einer Verdachtsstufe von 0–100. Ein Klick öffnet die Analyse:
  - Chat-Beteiligung im Vergleich zu Streams ähnlicher Größe
  - Zuschauerkurve mit Raids und unerklärten Sprüngen, unnatürlich flache Kurven
  - Alter der Chatter-Konten, viele am selben Tag erstellte Konten, kopierte Nachrichten, Floskeln, Nachrichten im Takt
  - Verhältnis Zuschauer zu Followern, Verlauf früherer Streams, CSV-Export
  - **Konten:** jedes Chat-Konto mit eigenem Bot-Wert, Suche, Filtern und Details (Alter, Follower, Abo-Monate, Bio, letzte Nachrichten)
  - **Bot-Wellen:** Erstellungsmonate der Konten mit Spitzen-Erkennung, Konten aus derselben Stunde, Stammchatter und Kanal-Hopper
  - **Kick:** zusätzlich, seit wann jeder Chatter dem Kanal folgt, Kick-Level und verlinkte Profile; erkennt Follow-Bots (folgen seit Kontoerstellung) und Fan-Wellen bei Plattformwechseln
  - **Zuschauerliste:** Öffnest du in Twitch die Zuschauerliste (Mods/Streamer sehen sie vollständig), liest der Bot-Check die Namen mit und prüft auch stille Zuschauer, die nicht schreiben
  - **Follow-Bots:** erkennt, wenn die Follower-Zahl ohne Raid sprunghaft steigt
  - **Statistik:** Anteil Abonnenten, Prime, Standard-Profilbilder, leere Konten; zeigt, ob alle Chatter folgen müssen
  Der Chat wird anonym mitgelesen (kein Login nötig), alle Daten bleiben lokal im Browser. Ergebnis ist ein Verdacht, kein Beweis.
- **Einstellungen:** Download-Leiste an/aus, Leiste auf allen Seiten, Tastenkürzel an/aus, Bot-Check an/aus, Sponsoren, Dislikes, Shorts, Kanalpunkte.

Download, Live-Aufnahme und OCR brauchen das kleine Hilfsprogramm (yt-dlp + ffmpeg + Windows-OCR).
Volume Booster, Geschwindigkeit, Bild-in-Bild, Stummschalten, Bilder und Bot-Check funktionieren auch ohne.

## Installation von Hand (ohne Setup)
0. Neueste ZIP aus dem Ordner [`releases`](https://github.com/KFCKunde/browser-utils/tree/main/releases) herunterladen und an einen festen Ort entpacken.
1. **`install.bat`** doppelklicken.
2. `brave://extensions` bzw. `chrome://extensions` → **Entwicklermodus** an → **Entpackte Erweiterung laden** → Ordner `extension`.
3. Browser komplett neu starten.


## Updates
- **Automatisch:** Die Erweiterung schaut alle 6 Stunden auf GitHub nach einer neuen Version und installiert sie, sobald gerade nichts läuft (kein Download, keine Aufnahme, kein Ton). Abschaltbar unter Tools › Updates.
- **Manuell:** Tools › Updates › **Suchen** bzw. **Aktualisieren**.
- Offene Seiten nach einem Update einmal mit **F5** neu laden.
- **Sicherheit:** Jedes Update ist mit einem privaten Schlüssel signiert, der nicht im Internet liegt. Das Hilfsprogramm prüft Signatur und Prüfsumme und lehnt alles andere ab. Eigene Dateien (Einstellungen, yt-dlp, ffmpeg) bleiben unangetastet, die vorige Version wird in `.backup` gesichert.

## Probleme?
- „Hilfsprogramm fehlt“ → `install.bat` ausführen, Browser neu starten.
- YouTube-Fehler → im Download-Bereich unten auf ↻ (yt-dlp aktualisieren).
- „YouTube verlangt einen Bot-Check“ / Altersbeschränkung → am Download auf **Mit YouTube-Anmeldung** klicken (oder in den Einstellungen „YouTube-Anmeldung bei Bot-Check“ einschalten). Dann lädt der Download mit deiner YouTube-Anmeldung aus diesem Browser. Die Cookies gehen nur an das Hilfsprogramm auf deinem PC und werden danach gelöscht.
- Funktion reagiert nicht auf einer Seite → Seite mit F5 neu laden.
- Log: `native-host\host.log` · Entfernen: `uninstall.bat` + Erweiterung im Browser entfernen.

## Für Entwickler: neue Version veröffentlichen
Vorher die Filterlisten aktualisieren: `node tools/adrules.js` (lädt EasyList & Co. und wandelt sie um).

1. Version in `extension/manifest.json` erhöhen und einen Abschnitt in `CHANGELOG.md` schreiben.
2. `node tools/release.js` – baut `releases/Browser-Utils-<version>.zip`, prüft es auf persönliche Daten und signiert es.
3. `git add -A`, `git commit`, `git push` – fertig, alle Installationen holen sich das Update.

Der Signaturschlüssel liegt nur unter `%USERPROFILE%\.browser-utils-signing` (nie ins Repository!). Ohne ihn können keine Updates mehr veröffentlicht werden – also sichern.

Hinweis: Nur Inhalte herunterladen/aufnehmen, die du privat nutzen darfst – Nutzungsbedingungen der Plattformen beachten.
