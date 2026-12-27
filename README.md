# Transcribe

Eigenständiges Terminaltool: Videos, Audios, Ordner, Archive und MEGA-Links hinein, Textdateien heraus. Die Spracherkennung läuft lokal mit [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Kein API-Schlüssel erforderlich.

## Öffnen

Im Terminal von jedem Ordner aus:

```sh
transcribe
```

Es öffnet sich eine Übersicht mit Bereitschaftsstatus, Sprache, Modell, Zeitstempeln und der Anzahl gespeicherter Transkripte. „Transkription starten“ wählen, Datei/Ordner ins Terminal ziehen oder Link einfügen. Sprache, Zeitstempel, Modell, Rechenleistung und Ausgabeordner lassen sich unter „Einstellungen“ für die laufende Sitzung ändern. Alternativ `Transcribe.command` in diesem Projekt doppelklicken.

„Gespeicherte Transkripte“ zeigt die Aufnahmen nach Videoname, Datum, Uhrzeit und Dauer. Du kannst Textdateien direkt öffnen oder den jeweiligen Ordner im Finder anzeigen. Während einer Transkription werden die gefundenen Aufnahmen, die aktuelle Datei, der Abschnitt und die verstrichene Zeit angezeigt. Prozentangaben gibt es beim tatsächlichen Downloadfortschritt; die lokale Erkennung zeigt eine laufende Statusanzeige.

## Direkt verwenden

```sh
transcribe "$HOME/Downloads/Aufnahme.ts"
transcribe "$HOME/Downloads/Kurs.zip"
transcribe "$HOME/Downloads/Kurs.part01.rar"
transcribe "$HOME/Downloads/Kurs.7z.001"
transcribe "$HOME/Downloads/Aufnahme.ts.001"
transcribe "$HOME/Downloads/Mein Kurs"
transcribe "https://mega.nz/file/DATEI#VOLLSTAENDIGER_SCHLUESSEL"
transcribe "https://mega.nz/folder/ORDNER#VOLLSTAENDIGER_SCHLUESSEL"
transcribe "/Pfad/Video1.mkv" "/Pfad/Video2.mov" -l de --timestamps --open
```

Links im Terminal immer in Anführungszeichen setzen. MEGA-Dateien und komplette MEGA-Ordner werden heruntergeladen; der Link braucht den vollständigen Freigabeschlüssel hinter dem `#`. Öffentliche direkte HTTP-/HTTPS-Downloadlinks funktionieren ebenfalls. Ein Link auf eine Videoplattform oder Loginseite ist kein direkter Dateidownload.

## Formate und Archive

Die Dateiendung entscheidet nicht über die Erkennung. FFmpeg prüft den tatsächlichen Inhalt und liest die erste Audiospur. Damit funktionieren unter anderem `.ts`/MPEG-TS, MP4, MKV, MOV, WEBM, AVI, M2TS, VOB, FLV, MP3, WAV, FLAC und Medien mit umbenannter oder fehlender Endung, sofern der installierte FFmpeg-Build den enthaltenen Codec lesen kann. Auch rein lokale Playlists mit vorhandenen lokalen Segmenten können verarbeitet werden.

ZIP, RAR, 7z, TAR, GZIP, BZIP2, XZ und verschachtelte Archive werden zunächst mit [7-Zip](https://www.7-zip.org/) entpackt. Danach werden alle enthaltenen Aufnahmen mit Tonspur verarbeitet. PDF-, Bild- und Textdateien werden übersprungen.

Mehrteilige Archive: **Alle Teile müssen vollständig im selben Ordner liegen.** Das Tool erkennt `.001/.002/…`, `.part01.rar/.part02.rar/…`, `.rar/.r00/…` und `.zip/.z01/…`. Du kannst einen beliebigen vorhandenen Teil angeben; Transcribe sucht den Anfang. Doppelt angegebene Teile werden einmal verarbeitet. Nummernlücken werden gemeldet. Bei MEGA-Archivteilen am besten den Ordnerlink verwenden oder alle Teile vorher gemeinsam herunterladen. Ein einzelner Dateilink kann fehlende Geschwisterdateien nicht bereitstellen.

Bei verschlüsselten Archiven wird das vorhandene Passwort verdeckt abgefragt. Für nichtinteraktive Aufrufe kann `TRANSCRIBE_ARCHIVE_PASSWORD` gesetzt werden. Beschädigte Dateien, fehlende Archivteile, unbekannte Codecs und Dateien ohne Tonspur lassen sich nicht durch Umbenennen reparieren; das Tool meldet sie.

Es gibt keine pauschale 500-MB-Grenze. Benötigt wird genügend freier Speicher für Download, entpackte Dateien und die Tonspur. Lange Aufnahmen werden in 30-Minuten-Abschnitten lokal transkribiert und anschließend zusammengefügt. Zeitstempel berücksichtigen die vorangegangenen Abschnitte. Archive dürfen standardmäßig bis zu 100 GB entpackte Daten und 20.000 Einträge enthalten; die Größengrenze lässt sich mit `--max-extract-gb` ändern. Verschachtelung ist auf acht Archivebenen begrenzt.

## Ergebnis

Standardmäßig entstehen neue Unterordner in `Desktop/Transcribe/transcripts/`. Ordner und Textdateien tragen den Videonamen sowie Datum und lokale Uhrzeit bis auf die Minute, beispielsweise `01-Why I Start With Mindset — 2026-12-27_16-06.txt`. Sekunden, Millisekunden und Zufallskennungen entfallen. Bei mehreren Videos erhält der Auftragsordner einen Zusatz wie `+ 2 weitere`. Gleichnamige Aufnahmen und mehrere Starts in derselben Minute bekommen einen Zähler `(2)`, ohne bestehende Ergebnisse zu überschreiben.

Jede Aufnahme erhält eine eigene UTF-8-`.txt`-Datei. Bei mehreren Aufnahmen gibt es außerdem `_ALLE_TRANSKRIPTE.txt`. `_bericht.json` dokumentiert Erfolge, übersprungene Dateien und Fehler. Originaldateien bleiben erhalten. Temporäre Downloads und entpackte Arbeitsdateien werden nach dem Auftrag gelöscht. `--keep-work` behält sie zur Diagnose. Bereits vorhandene Ordner mit dem alten technischen Zeitstempelnamen lassen sich mit `transcribe --organize-history` umbenennen; Textinhalte und zusätzliche Notizen bleiben erhalten, die gespeicherten Dateipfade werden angepasst.

```sh
transcribe "Datei.ts" --output "/Pfad/Meine Texte"
transcribe "Datei.mkv" --timestamps --language de
transcribe "Datei.mov" --model base        # kleineres, schnelleres Modell
transcribe "Datei.ts" --model medium      # größeres Modell
transcribe --setup --model base           # Modell einmalig laden
transcribe --doctor
transcribe --history                     # Verlauf im Terminal auflisten
transcribe --help
```

Standardmodell ist `large-v3-turbo`, mehrsprachig, ca. 1,6 GB. Der erstmalige Modelldownload benötigt Internet. Danach läuft die Erkennung lokal und offline; MEGA-/URL-Downloads benötigen weiterhin Internet. Es wird transkribiert, nicht automatisch ins Englische übersetzt. Die Qualität hängt von Tonqualität, Sprache und Modell ab.

## Installation auf einem anderen Mac

Voraussetzung ist [Homebrew](https://brew.sh). Lade das Repository über GitHub als ZIP herunter und entpacke es oder klone es mit `git clone`. Im heruntergeladenen Projektordner im Terminal:

```sh
./install.sh
```

Der Installer installiert Node.js, FFmpeg, 7-Zip und whisper.cpp über Homebrew, installiert die Node-Abhängigkeiten, richtet `transcribe` in `~/.local/bin` ein und lädt das lokale Standardmodell. Er ergänzt bei Bedarf den Suchpfad in `~/.zprofile`. Danach ein neues Terminal öffnen und `transcribe` eingeben. Den Projektordner an seinem Platz lassen, da der Befehl darauf verweist. Bei einer Neuinstallation wird ein vorhandener Befehl unter `~/.local/bin/transcribe` ersetzt.

Standard ist `large-v3-turbo` für englische und mehrsprachige Kursvideos. Für kleinere Macs kann `transcribe --setup --model small` das kleinere Modell laden; auswählen lässt es sich mit `--model small` oder im Menü für die Sitzung. Der Modell- und Werkzeugdownload benötigt Internet. Danach läuft die Erkennung lokal ohne API-Gebühren. Strom und Speicher werden genutzt. Für MEGA- und HTTP-Links ist Internet nötig.

Alternativ manuell mit `npm ci` und `npm link` installieren. Die Installation benötigt kein OpenAI-Konto.

## Prüfen

```sh
npm test
transcribe --doctor
```

Die Tests erstellen synthetische Medien-/Archivfixtures lokal. Archiv-Erkennung, echte FFmpeg-Konvertierung, Zusammenfügen von Teilen, geschützte Archive, HTTP-/MEGA-Streaming und Textformatierung werden geprüft. Eine echte Erkennung mit einem lokal erzeugten gesprochenen Testtext kann zusätzlich mit dem installierten Modell ausgeführt werden. Exit-Codes: `0` erfolgreich, `1` fehlgeschlagen, `2` teilweise fehlgeschlagen, `130` abgebrochen.
