# Änderungen

## 3.10.0
- Behoben: YouTube-Downloads mit „Sign in to confirm you’re not a bot“ oder Altersbeschränkung. Der Download wird dann mit deiner YouTube-Anmeldung aus dem Browser wiederholt.
- Dafür einmal erlauben: Knopf „Mit YouTube-Anmeldung“ am fehlgeschlagenen Download oder Schalter „YouTube-Anmeldung bei Bot-Check“ in den Einstellungen. Die Anmeldedaten gehen nur an das Hilfsprogramm auf deinem PC, werden nicht gespeichert und nach dem Download gelöscht.

## 3.9.0
- Neu (experimentell): Twitch-Stream-Werbung wird gegen einen werbefreien Ersatz-Stream in gleicher Qualität getauscht. Anonym, ohne Twitch-Anmeldung. Fällt der Tausch aus, wird die Werbung wie bisher stumm geschaltet und verdeckt.
- Schalter dafür im Werbeblocker: „Twitch: werbefreier Ersatz-Stream“.

## 3.8.0
- Werbeblocker nutzt jetzt EasyList, EasyList Germany und EasyPrivacy: ~15.000 Sperrregeln und über 14.000 Ausblend-Regeln für alle Seiten.
- Gesponserte Google-Suchergebnisse werden ausgeblendet.
- Twitch: Werbebanner ausgeblendet, Stream-Werbung wird stumm geschaltet und verdeckt.

## 3.7.0
- Neu: Werbeblocker (Tools-Tab). Sperrt Werbe- und Tracker-Netzwerke, blendet Werbeflächen aus und überspringt YouTube-Werbung.
- Pro Seite „Einmal erlauben“ (nur dieser Tab) oder „Immer erlauben“, Liste der erlaubten Seiten mit Entfernen-Knopf, Hauptschalter für alles.

## 3.6.0
- Behoben: Das Bot-Check-Fenster ließ sich nicht mehr schließen. Jetzt per ✕ oder Esc.
- Bot-Check liest die Twitch-Zuschauerliste mit, wenn du sie öffnest (Mods/Streamer), und prüft auch stille Zuschauer.
- Bot-Check erkennt Follow-Bots (Follower-Zahl steigt ohne Raid sprunghaft) und zeigt Follower pro Stunde.
- Neu: YouTube-Sponsoren automatisch überspringen (SponsorBlock) mit Markierungen in der Zeitleiste.
- Neu: Dislikes auf YouTube anzeigen (Return YouTube Dislike), Shorts ausblenden.
- Neu: Standbild in voller Auflösung (Alt+S) und A–B-Schleife (Alt+L).
- Neu: Twitch-Kanalpunkte-Bonus automatisch einsammeln.

## 3.5.0
- Bot-Check funktioniert jetzt auch auf Kick.com – mit Chat, Kontodaten, Verlauf und allen Tabs.
- Kick: Für jeden Chatter sichtbar, seit wann er dem Kanal folgt; neue Filter „Folgt nicht“ und „Neu gefolgt“, Kick-Level und verlinkte Profile.
- Erkennt Follow-Bots (folgen seit dem Tag der Kontoerstellung).
- Weniger Fehlalarme: Konten mit Abo, Mod/VIP oder hohem Level zählen nicht mehr als Bot-Welle; Fan-Wellen (z. B. wenn ein Streamer die Plattform wechselt) werden als solche erkannt.

## 3.4.0
- Bot-Check erkennt Bot-Wellen: Diagramm der Erstellungsmonate mit Spitzen-Erkennung und geschätzter Zahl an Bot-Konten.
- Neu: Konten, die in derselben Stunde erstellt wurden, nie bearbeitete Profile und zufällig wirkende Namen.
- Stammchatter (schon in früheren Streams) und Kanal-Hopper (gleichzeitig in anderen Kanälen) werden erkannt.
- Verteilung echt / unklar / Bot, Verweildauer pro Konto, Export als JSON.

## 3.3.0
- Bot-Check: neuer Tab „Konten“ – jedes Chat-Konto mit eigenem Bot-Wert, Suche, Filtern (Verdächtig, Neu, Leere Konten, Abonnenten …) und Details (Alter, Follower, Abo-Monate, Bio, letzte Nachrichten, Begründung).
- Bot-Check: neuer Tab „Statistik“ mit Abonnenten-, Prime-, Standardbild- und Follower-Anteilen; erkennt, wenn alle Chatter dem Kanal folgen müssen.
- Bot-Check-Fenster liegt jetzt über allem (auch über dem Chat) und lässt sich überall hinziehen.
- Konten als CSV exportieren.

## 3.2.1
- Neues Setup mit einem Doppelklick: Browser auswählen, alles wird geprüft und eingerichtet.

## 3.2.0
- Updates direkt in der Erweiterung: Tools › Updates (automatisch oder per Klick). Nur signierte Pakete werden installiert.
- Twitch Bot-Check: Verdachtsstufe 0–100 für Livestreams mit Begründung, Zuschauerkurve, Konten-Analyse und Verlauf.
- Bilder herunterladen: Thumbnail, Profilbild und Banner in Originalgröße (YouTube, Twitch, TikTok).
