'use strict';

/* ============================================================
   Demodaten für „Demo ansehen“ – frei erfunden.
   Gleiches Format wie der KI-Export (siehe README):
   - Tage als „Mo-Fr“, „Sa,So“, „Mo-So“ …
   - Schaltpunkte „Uhrzeit: °C“; jede Temperatur gilt bis zum nächsten Schaltpunkt,
     auch über Mitternacht (Mo früh gilt also der letzte Wert vom Sonntag).
   - Mehrere Thermostate: „thermostate: [..]“ + gemeinsamer „zeitplan“
     oder je Thermostat ein eigener „zeitplan“.

   Bewusst eingebautes Sparpotenzial (damit die KI etwas zu tun hat):
   1. Wohnzimmer heizt werktags von 6 bis 22:30 Uhr durch, obwohl bis
      ca. 15:30 Uhr niemand zu Hause ist – und mit 21 °C eher warm.
   2. Arbeitszimmer heizt Mo–Fr, laut Notiz wird es aber nur Mo, Mi, Fr genutzt.
   Die Demo wird nie gespeichert – Änderungen verschwinden mit „Demo beenden“.
   ============================================================ */

const DEMO_DATEN = {
  haushalt: {
    thermostat: 'Smarte Heizkörperthermostate, Schritte zu 0,5 °C',
    notiz: '3 Personen (2 Erwachsene, 1 Kind, 11 Jahre). Einfamilienhaus, Baujahr 1994, ca. 135 m², Gas-Brennwertheizung. '
      + 'Werktags ist von ca. 7:45 bis 15:30 Uhr niemand im Haus – außer im Homeoffice (Mo, Mi, Fr im Arbeitszimmer). '
      + 'Am Wochenende meist den ganzen Tag zu Hause.',
    gaspreis: '11,9',   // ct/kWh
    verbrauch: '16000', // kWh/Jahr fürs Heizen
  },

  raeume: [
    {
      name: 'Wohnzimmer',
      notiz: 'Läuft werktags durch, damit es nachmittags schon warm ist. Großes Fenster nach Süden.',
      thermostate: ['Fenster', 'Terrassentür'], // zwei Thermostate, gleich eingestellt
      zeitplan: {
        'Mo-Fr': { '06:00': 21, '22:30': 18 },
        'Sa,So': { '07:30': 21, '23:00': 18 },
      },
    },
    {
      name: 'Küche',
      notiz: 'Offen zum Essbereich, beim Kochen wird es schnell warm.',
      zeitplan: {
        'Mo-Fr': { '06:00': 20, '07:45': 18, '16:00': 20, '20:00': 18 },
        'Sa,So': { '07:30': 20, '20:00': 18 },
      },
    },
    {
      name: 'Bad',
      notiz: 'Duschen morgens 6:15–7:15, abends Baden/Duschen.',
      zeitplan: {
        'Mo-Fr': { '05:45': 23, '07:30': 18, '18:30': 22, '21:00': 18 },
        'Sa,So': { '07:30': 23, '10:00': 18, '18:00': 22, '20:30': 18 },
      },
    },
    {
      name: 'Schlafzimmer',
      notiz: 'Wir schlafen gerne kühl.',
      zeitplan: {
        'Mo-So': { '06:00': 18, '08:00': 17, '21:30': 18, '23:00': 17 },
      },
    },
    {
      name: 'Arbeitszimmer',
      notiz: 'Homeoffice nur Mo, Mi und Fr. Di und Do steht der Raum leer.',
      zeitplan: {
        'Mo-Fr': { '07:30': 20.5, '17:30': 17 },
        'Sa,So': { '00:00': 17 },
      },
    },
    {
      name: 'Kinderzimmer',
      notiz: 'Nachmittags Hausaufgaben am Schreibtisch.',
      zeitplan: {
        'Mo-Fr': { '06:30': 20, '07:45': 17.5, '13:30': 20, '20:30': 17.5 },
        'Sa,So': { '08:00': 20, '21:00': 17.5 },
      },
    },
  ],
};
