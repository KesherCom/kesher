# Heim-Testlabor: Plan

Ziel: Kesher zu Hause unter echten Bedingungen testen, mit vielen Geräten,
mehreren Kanälen gleichzeitig und echten Messwerten. Möglichst automatisch:
ein Befehl startet einen Testlauf, am Ende steht ein Bericht.

## Geräte und Rollen

| Gerät | Rolle im Labor |
| --- | --- |
| **Linux-Server** (Ryzen 5 2400G, 16 GB, ohne Grafikkarte) | Kesher-Server. Sonst nichts, damit seine Last sauber messbar ist. |
| **4 alte Linux-PCs** (2011/12) | Stationen (`kesher-node`). Sprechen per virtueller Soundkarte ein Testsignal ein; zwei davon zusätzlich mit echter USB-Soundkarte für die analoge Messung. |
| **Win-11-Tower** (viel Leistung) | Mess-PC mit dem 2-in/2-out-Interface, dazu `loadsim` (50 simulierte Clients) und Browser-Tests. |
| **Alter Win-Laptop** | Desktop-App unter Windows, wechselweise per Kabel und per WLAN. |
| **Dieser Laptop** | Steuerzentrale: SSH zu allen Geräten, startet Testläufe, Desktop-App mit Stream Deck. |

Netz: alles per Kabel am selben Switch. WLAN nur gezielt für einzelne Tests
(alter Win-Laptop, eine Station).

## Was gemessen wird

- **Latenz** Mund-zu-Ohr, Median und 95 %, in beide Richtungen.
- **Sprachqualität** (PESQ / MOS).
- **Aussetzer**, verlorene Pakete, Neuverbindungen.
- **Übersprechen:** Jeder Kanal hat einen eigenen Testton. Taucht er auf
  einem fremden Kanal auf, ist das Routing falsch.
- **Last:** CPU und RAM des Servers, CPU und Temperatur der Stationen.

## Die analoge Messung (echte Kabel)

Das Interface am Win-11-Tower spielt und nimmt im selben Takt auf. Deshalb
braucht es keine synchronen Uhren.

| Interface | Richtung | Station |
| --- | --- | --- |
| Out 1 (Ton 500 Hz) | → über Abschwächer | Mikrofon von **Station A** |
| Out 2 (Ton 1.200 Hz) | → über Abschwächer | Mikrofon von **Station B** |
| In 1 | ← | Kopfhörer von **B** (hört A) |
| In 2 | ← | Kopfhörer von **A** (hört B) |

Interface: **Behringer U-Phoria UMC202HD** (2 in / 2 out, 48 kHz).

- Unter Windows läuft es ohne Treiber (USB Audio Class 2) über WASAPI. Das
  reicht für die Messung, weil die Eigenlatenz abgezogen wird. Den
  Behringer-ASIO-Treiber braucht es nicht.
- Ausgänge sind 6,3-mm-Klinke, Eingänge XLR/Klinke-Kombibuchsen. Kabel:
  6,3 mm ↔ 3,5 mm.
- Eingänge auf **Line** stellen, Gain-Regler niedrig (Kopfhörerausgang der
  Stationen ist laut genug). Phantomspeisung (48 V) **aus**.
- Direct Monitor aus, sonst hört die Aufnahme den eigenen Ausgang mit.
- Eigenlatenz des Interfaces einmal messen (Kabel Out 1 → In 1) und abziehen.
- **Abschwächer** (ca. -30 dB) zwischen Line-Ausgang und Mikrofoneingang,
  sonst übersteuert es.
- Station A und B brauchen je eine **USB-Soundkarte mit Klinkenbuchsen**
  (USB-Headsets haben keine).
- Idee für später: die analoge Messung als fester Befehl im testlab
  (`make lab-analog`), damit sie jeder mit Interface nachbauen kann.

## Szenarien

1. **Grundlinie:** A und B sprechen gleichzeitig miteinander, sonst nichts.
2. **Volles Haus:** alle Stationen sprechen auf verschiedenen Kanälen,
   dazu `loadsim` mit 25, dann 50 Clients. A↔B wird dabei gemessen.
3. **Störungen:** Server-Neustart, Netzwerkkabel einer Station kurz ziehen,
   Station im WLAN.
4. **Dauerlauf:** 2 Stunden wie ein Gottesdienst, um schleichende Fehler zu
   finden (Speicher, Überhitzung).

## Schritte

### Phase 1: Geräte einrichten (du, ca. 20 Min pro PC)

1. Debian-13-Stick erstellen (netinst, amd64).
2. Pro alter PC: Debian 13 installieren, nur „SSH-Server“ und
   „Standard-Systemwerkzeuge“ ankreuzen. Name `kesher-pc1` … `kesher-pc4`,
   Benutzer `kesher`, Root-Passwort leer lassen.
3. Im Router jedem Gerät eine feste IP geben.
4. Win-11-Tower und alter Win-Laptop: OpenSSH-Server einschalten
   (Einstellungen → System → Optionale Features).
5. IPs an Claude schicken.

Bildschirm und Tastatur werden nur für die Installation gebraucht, einer
reicht, von PC zu PC umstecken.

### Phase 2: Fernsteuerung (Claude, ca. 30 Min)

1. Eigenen SSH-Schlüssel `kesher-lab` erzeugen, alle Geräte in
   `~/.ssh/config` eintragen (`ssh kesher-pc1` usw.).
2. Schlüssel einmal pro Gerät übertragen (du gibst das Passwort ein).
3. Auf den Linux-PCs `sudo` ohne Passwort für den Benutzer `kesher`
   (nur im Heimnetz).

### Phase 3: Stationen und Last (Claude, ca. 2 Std)

1. `kesher-node` auf allen Linux-PCs installieren und mit dem Server
   verbinden.
2. Virtuelle Soundkarte (`snd-aloop`) einrichten, Testsignal in
   Dauerschleife einspielen. Die Station hält das für ihr Mikrofon.
3. `loadsim` auf dem Win-11-Tower gegen den Server testen.

### Phase 4: Messskript (Claude, ca. 1 Tag)

1. Skript für den Mess-PC: Testtöne abspielen, beide Eingänge aufnehmen.
2. Auswertung: Latenz je Richtung, PESQ, Aussetzer, Übersprechen.
3. Vorab mit den zwei Windows-Laptops testen, bevor die Linux-PCs fertig
   sind.

### Phase 5: Steuerung und Bericht (Claude, ca. ½ Tag)

1. Ein Befehl startet ein Szenario auf allen Geräten per SSH.
2. Ergebnisse einsammeln, HTML-Bericht mit Tabellen und Verläufen.
3. Läufe vergleichbar ablegen (vorher / nachher).

## Geliehene Macs (Mac mini M4, Mac mini Intel, MacBook Intel)

Die Macs sind nur nach Absprache da und gehen danach in den laufenden
Betrieb zurück. Regel: **nichts am Mac dauerhaft verändern.**

- Desktop-App nicht installieren, sondern aus dem Ordner `~/Downloads`
  starten und danach löschen.
- Kein SSH einschalten. Tests an den Macs von Hand starten; Ergebnisse per
  USB-Stick oder über den Bericht im Browser holen.
- Eigenes USB-Headset bzw. eigene USB-Soundkarte mitbringen, die
  Audio-Einstellungen des Macs nicht umstellen.
- Mikrofon-Freigabe für die App nach dem Test wieder entziehen
  (Systemeinstellungen → Datenschutz → Mikrofon).
- Testprogramm für einen Mac-Termin vorher fertig haben, damit der Mac nur
  so kurz wie nötig da ist: Grundlinie, Volles Haus, WLAN (MacBook).

Checkliste vor dem Zurückbringen:

1. App und heruntergeladene Dateien gelöscht.
2. Mikrofon-Freigabe entfernt.
3. WLAN- und Audio-Einstellungen wie vorher.
4. Mac neu gestartet und angemeldet, läuft wie vorher.

## Einkaufsliste (falls nicht vorhanden)

- 2 × USB-Soundkarte mit Mikrofon- und Kopfhörerbuchse (je ca. 10 €)
- 2 × Abschwächer -30 dB oder ein passendes Kabel (je ca. 5 €)
- Klinkenkabel 3,5 mm und 4 × Adapter/Kabel 6,3 mm ↔ 3,5 mm (für das UMC202HD)
- Eventuell Adapter VGA/DVI für den Installations-Bildschirm

## Offene Fragen

- Erkennen die alten PCs die USB-Soundkarten ohne Zusatzkonfiguration?
  (Wird in Phase 3 geprüft.)
