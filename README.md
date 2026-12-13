# Heizplan

Kleine Web-App (PWA), um die Zeitpläne smarter Heizkörperthermostate zu pflegen
und sie mit einem Basis-Prompt als YAML/JSON an eine KI zu geben. Die Antwort der
KI kann wieder eingefügt und übernommen werden.

## Funktionen

- Räume mit einem oder mehreren Thermostaten – wahlweise alle gleich eingestellt oder jedes mit eigenem Plan
- Wochenplan je Thermostat (Zeiträume „von–bis → Temperatur“), Tage kopieren
- Pro Raum wählbar, wie gepflegt wird: **Mo–So** (ein Plan für alle Tage), **Mo–Fr, Sa, So** oder **Einzeln** (jeder Tag separat)
- Änderungen an einem Raum und in den Einstellungen werden erst mit **Speichern** übernommen; beim Verlassen mit ungespeicherten Änderungen kommt eine Rückfrage
- Speichern auf dem Gerät (localStorage), offline nutzbar
- Export als YAML oder JSON, gleiche Tage werden zusammengefasst („Mo-Fr“)
- Basis-Prompt (in den Einstellungen anpassbar), Kopieren oder Teilen
- KI-Antwort einfügen → Codeblock wird erkannt → Vorschau → Übernehmen / Rückgängig
- **Demo-Modus** („▶ Demo ansehen“ im leeren Zustand und in den Einstellungen, oder direkt per Link `…/?demo`):
  Beispielhaus mit 6 Räumen, läuft nur im Arbeitsspeicher, echte Daten bleiben unangetastet.
  Die Beispieldaten stehen in `demo-data.js` (gleiches Format wie der KI-Export).
- Sicherung als JSON-Datei speichern und laden; Erinnerung, wenn Änderungen seit 14 Tagen oder 10 Speichervorgängen ungesichert sind („Später“ = 7 Tage Ruhe)

## Auf GitHub Pages veröffentlichen

1. Neues Repository anlegen und alle Dateien dieses Ordners ins Hauptverzeichnis hochladen.
2. Repository → **Settings → Pages** → Source „Deploy from a branch“, Branch `main`, Ordner `/ (root)`.
3. Nach ca. einer Minute läuft die App unter `https://<name>.github.io/<repo>/`.
4. Auf dem Handy öffnen und zum Home-Bildschirm hinzufügen
   (iPhone: Teilen → „Zum Home-Bildschirm“, Android: ⋮ → „App installieren“).

## Updates

Nach Änderungen in `sw.js` die Zeile `const CACHE = 'heizplan-v1'` hochzählen
(`v2`, `v3`, …). Die installierte App lädt den neuen Stand beim nächsten Öffnen mit Internet.

## Wichtig zu den Daten

- Alles liegt nur auf dem einen Gerät, es gibt keinen Server.
- iPhone: Safari und die Home-Bildschirm-App haben getrennte Speicher.
  Daten am besten direkt in der Home-Bildschirm-App eintragen.
- App löschen oder Website-Daten leeren löscht auch den Plan → ab und zu eine Sicherung ablegen.

## Exportformat

```yaml
haushalt:
  thermostat: tado X
  notizen: 2 Personen, Mo–Fr tagsüber außer Haus
raeume:
  - name: Wohnzimmer
    notiz: Nordseite
    zeitplan:
      Mo-Fr:
        "06:00": 21
        "08:00": 18
        "16:30": 21
        "22:00": 17
      Sa,So:
        "08:00": 21
        "23:00": 17
  - name: Bad                 # mehrere Thermostate, alle gleich eingestellt
    thermostate: [Fenster, Tür]
    zeitplan:
      Mo-So:
        "06:00": 22
        "21:00": 18
  - name: Büro                # mehrere Thermostate, einzeln eingestellt
    thermostate:
      - name: Schreibtisch
        zeitplan:
          Mo-Fr: { "07:30": 21, "17:00": 17 }
          Sa,So: { "00:00": 17 }
      - name: Fenster
        zeitplan:
          Mo-So: { "00:00": 17 }
```

Ein Raum mit nur einem Thermostat hat den `zeitplan` direkt am Raum (wie oben beim Wohnzimmer).

Beim Import werden auch Varianten verstanden: `Montag`, `werktags`, `Wochenende`,
`täglich`, Listen wie `- "06:00 21"` oder `- {zeit: "06:00", temp: 21}`.
Räume und Thermostate werden über den Namen zugeordnet; was in der Antwort fehlt, bleibt unverändert.
