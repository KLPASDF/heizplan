'use strict';

/* ============================================================
   Heizplan – Zeitpläne für smarte Heizkörperthermostate
   Daten liegen ausschließlich lokal (localStorage) auf dem Gerät.
   ============================================================ */

const STORAGE_KEY = 'heizplan.state.v1';
const UNDO_KEY = 'heizplan.undo.v1';
const HINT_KEY = 'heizplan.hint.dismissed';
const BACKUP_KEY = 'heizplan.backup.v1';

const DAYS = ['mo', 'di', 'mi', 'do', 'fr', 'sa', 'so'];
const DAY_SHORT = { mo: 'Mo', di: 'Di', mi: 'Mi', do: 'Do', fr: 'Fr', sa: 'Sa', so: 'So' };
const DAY_LONG = { mo: 'Montag', di: 'Dienstag', mi: 'Mittwoch', do: 'Donnerstag', fr: 'Freitag', sa: 'Samstag', so: 'Sonntag' };
// Pflegemodus pro Raum: welche Tage gemeinsam bearbeitet werden
const MODES = {
  woche: { label: 'Mo–So', groups: [DAYS] },
  we: { label: 'Mo–Fr, Sa, So', groups: [DAYS.slice(0, 5), ['sa'], ['so']] },
  einzeln: { label: 'Einzeln', groups: DAYS.map((d) => [d]) },
};
const MODE_ORDER = ['woche', 'we', 'einzeln'];
const ROOM_PRESETS = ['Wohnzimmer', 'Schlafzimmer', 'Büro', 'Bad', 'Klo'];
const T_MIN = 5;
const T_MAX = 30;

const DEFAULT_PROMPT = `Du bist Experte für Heizungssteuerung und Energiesparen. Unten stehen die Zeitpläne meiner smarten Heizkörperthermostate im {FORMAT}-Format.

So ist das Format zu lesen:
- Pro Raum gibt es Wochentage bzw. Tagesgruppen (z. B. „Mo-Fr“ oder „Sa,So“).
- Hat ein Raum mehrere Thermostate, stehen sie unter „thermostate“. Steht dort nur eine Liste mit Namen und darunter ein gemeinsamer „zeitplan“, sind alle Thermostate des Raums gleich eingestellt. Hat jedes Thermostat einen eigenen „zeitplan“, sind sie einzeln eingestellt.
- Darunter stehen Schaltpunkte „Uhrzeit: Zieltemperatur in °C“.
- Jede Temperatur gilt ab ihrer Uhrzeit bis zum nächsten Schaltpunkt, auch über Mitternacht hinweg.
- Unter „haushalt“ und „notiz“ stehen Infos zu meinem Alltag und den Räumen.

Bitte optimiere die Zeitpläne so, dass ich möglichst viel Heizenergie spare, ohne dass es ungemütlich wird. Achte dabei auf:
- übliche Richtwerte je Raumart (z. B. Wohnräume um 20 °C, Schlafzimmer kühler, Bad zur Nutzungszeit wärmer)
- Aufheizzeit: Räume brauchen Vorlauf, Schaltpunkte also rechtzeitig vor der Nutzung setzen
- Absenkungen nicht zu tief (Richtwert nicht unter 16 °C), damit Wände nicht auskühlen und kein Schimmel entsteht
- meine Notizen zum Haushalt und zu den Räumen
- falls angegeben: das Thermostat-Modell

Wenn dir wichtige Infos fehlen (z. B. wann jemand zu Hause ist), stell mir zuerst kurze Rückfragen.

Erkläre mir zuerst kurz und verständlich, was du änderst und warum. Gib danach den kompletten optimierten Plan in genau demselben {FORMAT}-Format und mit denselben Raum- und Thermostatnamen in einem einzigen Codeblock aus, damit ich ihn wieder in meine App importieren kann.`;

/* ---------- Helfer ---------- */

const pad = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isTime = (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const byTime = (a, b) => toMin(a.t) - toMin(b.t);
const todayIdx = () => (new Date().getDay() + 6) % 7;
const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
const hhmm = (m) => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
const fmtNum = (c) => c.toLocaleString('de-DE', { maximumFractionDigits: 1 });
const fmtTemp = (c) => (c == null ? '–' : fmtNum(c) + ' °C');

function normTime(v) {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 24) return pad(v) + ':00';
  const m = String(v ?? '').trim().match(/^(\d{1,2})(?:[:.](\d{2}))?(?:\s*uhr)?$/i);
  if (!m) return null;
  const h = +m[1], mi = +(m[2] || 0);
  if (h > 23 || mi > 59) return null;
  return pad(h) + ':' + pad(mi);
}

function parseTemp(v) {
  if (typeof v === 'number' && isFinite(v)) return Math.round(v * 2) / 2;
  const s = String(v ?? '').trim().toLowerCase();
  if (/^(aus|off|frostschutz)$/.test(s)) return T_MIN;
  const n = parseFloat(s.replace(',', '.'));
  return isFinite(n) ? Math.round(n * 2) / 2 : null;
}

/* ---------- Zustand ---------- */

// Neuer Raum: ein Zeitraum über den ganzen Tag
function defaultDay() { return [{ t: '00:00', c: 20 }]; }

function makeThermo(name, src) {
  const zeitplan = {};
  DAYS.forEach((d) => (zeitplan[d] = src ? src.zeitplan[d].map((p) => ({ ...p })) : defaultDay()));
  return { id: uid(), name, modus: src ? src.modus : 'we', zeitplan };
}

// Raum → mehrere Thermostate. „gemeinsam“: alle Thermostate haben denselben Plan (bearbeitet wird der erste).
function makeRoom(name) {
  return { id: uid(), name, notiz: '', gemeinsam: true, thermostate: [makeThermo('Thermostat 1')] };
}

// Die unterschiedlichen Zeitpläne eines Raums (bei „gemeinsam“ nur einer)
const plansOf = (r) => (r.gemeinsam ? [r.thermostate[0]] : r.thermostate);

function samePlan(a, b) {
  return a.modus === b.modus && DAYS.every((d) => sameDay(sortedPts(a.zeitplan[d]), sortedPts(b.zeitplan[d])));
}

function copyPlan(src, dst) {
  dst.modus = src.modus;
  DAYS.forEach((d) => { dst.zeitplan[d] = src.zeitplan[d].map((p) => ({ ...p })); });
}

function groupLabel(days, long = false) {
  if (days.length === 7) return long ? 'Jeden Tag (Mo–So)' : 'Mo–So';
  const names = long ? DAY_LONG : DAY_SHORT;
  if (days.length === 1) return names[days[0]];
  return `${names[days[0]]}${long ? ' – ' : '–'}${names[days.at(-1)]}`;
}

// Sortiert Schaltpunkte {t, c} bzw. Zeiträume {von, bis, c} nach Uhrzeit
// Zeiträume ohne Uhrzeit (gerade erst angelegt) stehen am Ende
const startMin = (p) => { const v = p.t ?? p.von; return isTime(v) ? toMin(v) : 1e4; };
const sortedPts = (pts) => [...pts].sort((a, b) => startMin(a) - startMin(b) || bisMin(a.bis) - bisMin(b.bis));
// „bis 00:00“ bzw. „bis 24:00“ = bis Mitternacht
const bisMin = (t) => (t == null ? 0 : t === '00:00' || t === '24:00' ? 1440 : isTime(t) ? toMin(t) : 1e4);
const complete = (r) => isTime(r.von) && isTime(r.bis === '24:00' ? '00:00' : r.bis);

// Passt der Zeitplan zum Modus? (alle Tage einer Gruppe gleich)
function fitsMode(zeitplan, mode) {
  return MODES[mode].groups.every((g) => g.every((d) => sameDay(sortedPts(zeitplan[d]), sortedPts(zeitplan[g[0]]))));
}

// Bevorzugten Modus behalten, wenn er passt – sonst den gröbsten passenden wählen
function fitMode(zeitplan, preferred) {
  if (MODES[preferred] && fitsMode(zeitplan, preferred)) return preferred;
  return MODE_ORDER.find((m) => fitsMode(zeitplan, m));
}

function emptyState() {
  return {
    version: 1,
    haushalt: { thermostat: '', notiz: '', gaspreis: '', verbrauch: '' },
    raeume: [],
    prompt: null,
    exportFormat: 'yaml',
    mitPrompt: true,
    updatedAt: null,
  };
}

function normalizeThermo(t, fallbackName) {
  const zeitplan = {};
  DAYS.forEach((d) => {
    const pts = Array.isArray(t?.zeitplan?.[d]) ? t.zeitplan[d] : [];
    zeitplan[d] = pts.filter((p) => p && isTime(p.t) && isFinite(p.c)).map((p) => ({ t: p.t, c: +p.c }));
  });
  return { id: t?.id || uid(), name: String(t?.name || fallbackName), modus: fitMode(zeitplan, t?.modus), zeitplan };
}

function normalizeRooms(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((r) => r && typeof r === 'object').map((r) => {
    // ältere Daten: Zeitplan direkt am Raum → ein Thermostat
    const src = Array.isArray(r.thermostate) && r.thermostate.length
      ? r.thermostate : [{ name: 'Thermostat 1', modus: r.modus, zeitplan: r.zeitplan }];
    const thermostate = src.map((t, i) => normalizeThermo(t, `Thermostat ${i + 1}`));
    const gemeinsam = r.gemeinsam !== false && thermostate.every((t) => samePlan(t, thermostate[0]));
    return { id: r.id || uid(), name: String(r.name || 'Raum'), notiz: String(r.notiz || ''), gemeinsam, thermostate };
  });
}

function normalizeState(s) {
  const base = emptyState();
  if (!s || typeof s !== 'object') return base;
  return {
    ...base,
    haushalt: {
      thermostat: String(s.haushalt?.thermostat ?? ''),
      notiz: String(s.haushalt?.notiz ?? ''),
      gaspreis: String(s.haushalt?.gaspreis ?? ''),
      verbrauch: String(s.haushalt?.verbrauch ?? ''),
    },
    raeume: normalizeRooms(s.raeume),
    prompt: typeof s.prompt === 'string' ? s.prompt : null,
    exportFormat: s.exportFormat === 'json' ? 'json' : 'yaml',
    mitPrompt: s.mitPrompt !== false,
    updatedAt: s.updatedAt || null,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeState(JSON.parse(raw)) : emptyState();
  } catch (e) {
    console.error('Laden fehlgeschlagen', e);
    return emptyState();
  }
}

let state = load();

/* ---------- Demo-Modus ----------
   Die Demo läuft nur im Arbeitsspeicher: Solange sie aktiv ist, schreibt die App nichts in den localStorage.
   Der echte Zustand wartet unverändert in realState und kommt mit „Demo beenden“ zurück. */

let demo = null; // { realState, undo } während der Demo, sonst null
const inDemo = () => demo !== null;

// Demodaten (demo-data.js, im Exportformat) mit dem Import-Parser in den App-Zustand umwandeln
function buildDemoState() {
  const { rooms, warnings } = convertRooms(DEMO_DATEN.raeume);
  if (warnings.length) console.warn('Demodaten:', warnings);
  const days = (zp) => Object.fromEntries(DAYS.map((d) => [d, zp[d] ?? []]));
  const raeume = rooms.map((r) => ({
    name: r.name,
    notiz: r.notiz ?? '',
    gemeinsam: r.kind === 'gemeinsam',
    thermostate: r.kind === 'gemeinsam'
      ? (r.names ?? ['Thermostat 1']).map((name) => ({ name, zeitplan: days(r.zeitplan) }))
      : r.thermos.map((t) => ({ name: t.name, zeitplan: days(t.zeitplan) })),
  }));
  return normalizeState({ haushalt: DEMO_DATEN.haushalt, raeume, updatedAt: null });
}

const ui = {
  view: 'raeume',
  draft: null,      // Arbeitskopie des geöffneten Raums – erst „Speichern“ übernimmt sie
  draftOrig: null,  // Stand beim Öffnen/letzten Speichern (zum Erkennen von Änderungen)
  draftNew: false,  // neuer Raum, noch nie gespeichert
  sDraft: null,     // Arbeitskopie der Einstellungen (Haushalt, Prompt)
  sOrig: null,
  day: todayIdx(),
  thermo: 0,        // gewähltes Thermostat (wenn einzeln eingestellt)
  copyOpen: false,
  copyTargets: new Set(),
  importText: '',
  importPreview: null,
  importError: null,
};

/* ---------- Speichern ---------- */

let saveTimer = null;
let persistAsked = false;

// zaehlt: false für reine Anzeige-Vorlieben (Exportformat usw.), die keine Sicherung brauchen
function commit({ zaehlt = true } = {}) {
  state.updatedAt = new Date().toISOString();
  if (inDemo()) { setSaveStatus(); return; } // Demo: nur im Arbeitsspeicher
  if (zaehlt) noteChange();
  setSaveStatus('pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 250);
}

function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (inDemo()) return; // Demo-Daten nie in den echten Speicher
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    setSaveStatus('saved');
    requestPersist();
  } catch (e) {
    console.error('Speichern fehlgeschlagen', e);
    setSaveStatus('error');
  }
}

async function requestPersist() {
  if (persistAsked || !navigator.storage?.persist) return;
  persistAsked = true;
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* egal */ }
}

/* ---------- Sicherungs-Erinnerung ---------- */

const BACKUP_TAGE = 14;       // erinnern, wenn die älteste ungesicherte Änderung so alt ist …
const BACKUP_AENDERUNGEN = 10; // … oder schon so viele Änderungen ungesichert sind
const BACKUP_SPAETER_TAGE = 7;
const TAG_MS = 86_400_000;

// Liegt bewusst nicht im state, damit es weder in Export noch Sicherung landet
function loadBackupMeta() {
  let m = null;
  try { m = JSON.parse(localStorage.getItem(BACKUP_KEY)); } catch { /* egal */ }
  if (m && typeof m === 'object') return { last: m.last || null, since: m.since || null, changes: +m.changes || 0, snooze: m.snooze || null };
  // Noch nie gemerkt: vorhandene Daten gelten als ungesichert seit der letzten Änderung
  return { last: null, since: state.raeume.length ? state.updatedAt || new Date().toISOString() : null, changes: 0, snooze: null };
}
let backupMeta = loadBackupMeta();

function saveBackupMeta() {
  if (inDemo()) return;
  try { localStorage.setItem(BACKUP_KEY, JSON.stringify(backupMeta)); } catch { /* egal */ }
}

function noteChange() {
  backupMeta.since ??= new Date().toISOString();
  backupMeta.changes++;
  saveBackupMeta();
}

// Aktueller Stand ist gesichert (Sicherung abgelegt oder gerade aus einer Sicherung geladen)
function markBackedUp(when = new Date().toISOString()) {
  backupMeta = { last: when, since: null, changes: 0, snooze: null };
  saveBackupMeta();
}

const backupPending = () => !!backupMeta.since && state.raeume.length > 0;

function backupDue() {
  if (!backupPending()) return false;
  if (backupMeta.snooze && Date.now() < Date.parse(backupMeta.snooze)) return false;
  return Date.now() - Date.parse(backupMeta.since) >= BACKUP_TAGE * TAG_MS || backupMeta.changes >= BACKUP_AENDERUNGEN;
}

const fmtDate = (iso) => new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', year: 'numeric' });

function backupStatusText() {
  const n = backupMeta.changes;
  const seit = n === 1 ? '1 Änderung' : `${n} Änderungen`;
  if (!backupMeta.last) return backupPending() ? 'Noch keine Sicherung abgelegt.' : '';
  return `Letzte Sicherung: ${fmtDate(backupMeta.last)}` + (backupPending() ? ` – seitdem ${n ? seit : 'geändert'}.` : ' – aktuell.');
}

function setSaveStatus(kind) {
  const el = document.getElementById('save-status');
  el.classList.toggle('error', kind === 'error');
  if (inDemo()) el.textContent = ''; // das Demo-Banner sagt schon alles
  else if (kind === 'pending') el.textContent = 'Speichert …';
  else if (kind === 'error') el.textContent = 'Speichern fehlgeschlagen!';
  else if (state.updatedAt) {
    const d = new Date(state.updatedAt);
    el.textContent = '✓ Gespeichert ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  } else el.textContent = '';
}

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && saveTimer) flush(); });
window.addEventListener('pagehide', () => { if (saveTimer) flush(); });

/* ---------- Temperaturbalken ---------- */

function tempColor(c) {
  if (c == null) return 'var(--line)';
  // kalt (blau) → kühl (hellblau) → behaglich (sand) → warm (orange)
  const stops = [[14, [110, 170, 235]], [18, [180, 218, 245]], [20, [250, 210, 125]], [23, [240, 115, 62]]];
  const x = clamp(c, stops[0][0], stops.at(-1)[0]);
  let i = 0;
  while (i < stops.length - 2 && x > stops[i + 1][0]) i++;
  const [t0, a] = stops[i], [t1, b] = stops[i + 1];
  const f = (x - t0) / (t1 - t0);
  return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(' ')})`;
}

function carryIn(room, dayIndex) {
  for (let k = 1; k <= 7; k++) {
    const pts = room.zeitplan[DAYS[(dayIndex - k + 7) % 7]];
    if (pts.length) return [...pts].sort(byTime).at(-1).c;
  }
  return null;
}

function segments(room, dayIndex) {
  const pts = [...room.zeitplan[DAYS[dayIndex]]].sort(byTime);
  const segs = [];
  let cur = 0;
  let temp = carryIn(room, dayIndex);
  for (const p of pts) {
    const m = toMin(p.t);
    if (m > cur) segs.push({ from: cur, to: m, c: temp });
    cur = m;
    temp = p.c;
  }
  if (cur < 1440) segs.push({ from: cur, to: 1440, c: temp });
  return segs;
}

function tempAt(room, dayIndex, minute) {
  return segments(room, dayIndex).find((s) => minute >= s.from && minute < s.to)?.c ?? null;
}

function barHTML(room, dayIndex, nowPct) {
  return segsHTML(segments(room, dayIndex), nowPct);
}

function segsHTML(segs, nowPct) {
  const spans = segs.map((s) => {
    const w = (s.to - s.from) / 14.4;
    const label = w > 11 && s.c != null ? `<em>${fmtNum(s.c)}°</em>` : '';
    if (s.kind) return `<span class="${s.kind}" style="width:${w}%"></span>`;
    return `<span style="width:${w}%;background:${tempColor(s.c)}">${label}</span>`;
  }).join('');
  const now = nowPct != null ? `<i class="now" style="left:${nowPct}%"></i>` : '';
  return `<div class="bar">${spans}${now}</div>`;
}

function weekHTML(plan, activeGroup, interactive = true) {
  const groups = interactive ? MODES[plan.modus].groups : DAYS.map((d) => [d]);
  const rows = groups.map((g, i) => {
    const tag = interactive ? 'button' : 'div';
    const attrs = interactive ? ` data-action="pick-day" data-day="${i}"` : '';
    // im Raum-Editor liegen Zeiträume vor, sonst Schaltpunkte
    const rows = interactive && plan.zeitplan[g[0]];
    const warn = interactive && dayIssues(rows).msgs.length ? ' <b class="warn-mark" title="Lücke oder Überschneidung">!</b>' : '';
    const bar = interactive ? segsHTML(rowSegs(rows)) : barHTML(plan, DAYS.indexOf(g[0]));
    return `<${tag} class="week-row ${interactive && i === activeGroup ? 'active' : ''}"${attrs}><span>${groupLabel(g)}${warn}</span>${bar}</${tag}>`;
  }).join('');
  const ticks = `<div class="ticks"><span></span><div>${[0, 6, 12, 18, 24].map((h) => `<i style="left:${(h / 24) * 100}%">${h}</i>`).join('')}</div></div>`;
  return rows + ticks;
}

/* ---------- Kennzahlen ---------- */

const T_AUSSEN = 5; // angenommene mittlere Außentemperatur in der Heizsaison
const GASPREIS_STANDARD = 12;      // ct/kWh – Ø Haushaltspreis 2026 laut BDEW (≈ 11,9 ct)
const VERBRAUCH_STANDARD = 12000;  // kWh/Jahr – typischer Gasverbrauch fürs Heizen einer Wohnung

const numOr = (v, fallback) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) && n > 0 ? n : fallback; };
const gaspreis = () => numOr(state.haushalt.gaspreis, GASPREIS_STANDARD);
const verbrauch = () => numOr(state.haushalt.verbrauch, VERBRAUCH_STANDARD);
const fmtEuro = (v) => v.toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' €';

// Wochenwerte eines Plans: Wärmeverlust ~ (innen − außen) × Zeit
function planStats(r) {
  const all = DAYS.flatMap((d) => r.zeitplan[d]);
  if (!all.length) return null;
  const tMax = Math.max(...all.map((p) => p.c));
  let min = 0, sumC = 0, lowered = 0, heat = 0;
  for (let i = 0; i < 7; i++) {
    for (const s of segments(r, i)) {
      if (s.c == null) continue;
      const dt = s.to - s.from;
      min += dt;
      sumC += s.c * dt;
      if (s.c < tMax) lowered += dt;
      heat += Math.max(0, s.c - T_AUSSEN) * dt;
    }
  }
  if (!min) return null;
  return { avg: sumC / min, loweredPerDay: lowered / 60 / 7, heat, ref: Math.max(0, tMax - T_AUSSEN) * min };
}

// Raum = Mittel seiner Thermostat-Pläne, damit jeder Raum gleich viel zählt
function roomStats(r) {
  const st = plansOf(r).map(planStats).filter(Boolean);
  if (!st.length) return null;
  const mean = (k) => st.reduce((a, s) => a + s[k], 0) / st.length;
  return { avg: mean('avg'), loweredPerDay: mean('loweredPerDay'), heat: mean('heat'), ref: mean('ref') };
}

function kpiHTML() {
  const stats = state.raeume.map(roomStats).filter(Boolean);
  if (!stats.length) return '';
  const ref = stats.reduce((a, s) => a + s.ref, 0);
  const saved = ref > 0 ? Math.max(0, 1 - stats.reduce((a, s) => a + s.heat, 0) / ref) : 0;
  const avg = stats.reduce((a, s) => a + s.avg, 0) / stats.length;
  // Der Jahresverbrauch ist der Verbrauch MIT Plan; ohne Absenkung wäre er verbrauch / (1 − gespart)
  const savedKwh = saved < 1 ? verbrauch() * saved / (1 - saved) : 0;
  const euro = savedKwh * gaspreis() / 100;
  return `<div class="kpis">
      <button class="kpi good wide" data-action="go-kosten" aria-label="Gaspreis und Verbrauch in den Einstellungen ändern">
        <span class="kpi-main"><strong>${Math.round(saved * 100)} %</strong><b>≈ ${fmtEuro(euro)} / Jahr</b></span>
        <span>Energie gespart</span>
        <span class="kpi-link">${fmtNum(gaspreis())} ct/kWh · ${verbrauch().toLocaleString('de-DE')} kWh/Jahr ›</span>
      </button>
      <div class="kpi"><strong>${fmtNum(Math.round(avg * 10) / 10)} °C</strong><span>Ø Temperatur</span></div>
    </div>
    <p class="muted kpi-note">Schätzung, verglichen mit Dauerheizen auf der wärmsten Temperatur jedes Raums, bei ${T_AUSSEN} °C draußen.</p>`;
}

/* ---------- Export ---------- */

function sameDay(a, b) {
  return a.length === b.length && a.every((p, i) => p.t === b[i].t && p.von === b[i].von && p.bis === b[i].bis && p.c === b[i].c);
}

function groupDays(zeitplan) {
  const groups = [];
  DAYS.forEach((d) => {
    const pts = [...zeitplan[d]].sort(byTime);
    const g = groups.find((x) => sameDay(x.pts, pts));
    if (g) g.days.push(d); else groups.push({ days: [d], pts });
  });
  return groups;
}

function dayKey(days) {
  const idx = days.map((d) => DAYS.indexOf(d));
  const parts = [];
  let start = idx[0], prev = idx[0];
  for (let k = 1; k <= idx.length; k++) {
    const cur = idx[k];
    if (cur === prev + 1) { prev = cur; continue; }
    const a = DAY_SHORT[DAYS[start]], b = DAY_SHORT[DAYS[prev]];
    parts.push(start === prev ? a : prev - start === 1 ? `${a},${b}` : `${a}-${b}`);
    start = prev = cur;
  }
  return parts.join(',');
}

function exportObject() {
  const h = state.haushalt;
  const haushalt = {};
  if (h.thermostat.trim()) haushalt.thermostat = h.thermostat.trim();
  if (h.notiz.trim()) haushalt.notizen = h.notiz.trim();

  const obj = {};
  if (Object.keys(haushalt).length) obj.haushalt = haushalt;
  const planExport = (t) => {
    const zp = {};
    groupDays(t.zeitplan).forEach((g) => {
      const m = {};
      g.pts.forEach((p) => (m[p.t] = p.c));
      zp[dayKey(g.days)] = m;
    });
    return zp;
  };
  obj.raeume = state.raeume.map((r) => {
    const o = { name: r.name };
    if (r.notiz.trim()) o.notiz = r.notiz.trim();
    const ts = r.thermostate;
    if (ts.length === 1) {
      o.zeitplan = planExport(ts[0]);
    } else if (r.gemeinsam) {
      o.thermostate = ts.map((t) => t.name);
      o.zeitplan = planExport(ts[0]);
    } else {
      o.thermostate = ts.map((t) => ({ name: t.name, zeitplan: planExport(t) }));
    }
    return o;
  });
  return obj;
}

function buildData(fmt) {
  const obj = exportObject();
  return fmt === 'json'
    ? JSON.stringify(obj, null, 2)
    : jsyaml.dump(obj, { lineWidth: -1, noRefs: true, quotingType: '"' }).trimEnd();
}

function currentPrompt() { return state.prompt ?? DEFAULT_PROMPT; }

function buildExportText() {
  const fmt = state.exportFormat;
  const data = buildData(fmt);
  if (!state.mitPrompt) return data;
  const prompt = currentPrompt().replaceAll('{FORMAT}', fmt.toUpperCase()).trim();
  return `${prompt}\n\n\`\`\`${fmt}\n${data}\n\`\`\``;
}

/* ---------- Import (Antwort der KI) ---------- */

function parseDayKey(key) {
  const s = String(key).toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[–—]/g, '-')
    .replace(/bis/g, '-')
    .replace(/und|&|\+|\/|;/g, ',');
  if (['täglich', 'taeglich', 'alle', 'alletage', 'jedertag', 'immer'].includes(s)) return [...DAYS];
  if (['werktags', 'wochentags', 'arbeitstage'].includes(s)) return DAYS.slice(0, 5);
  if (['wochenende'].includes(s)) return ['sa', 'so'];

  const idxOf = (x) => (x ? DAYS.indexOf(x.slice(0, 2)) : -1);
  const out = new Set();
  for (const part of s.split(',').filter(Boolean)) {
    const [a, b] = part.split('-');
    const ia = idxOf(a);
    const ib = b !== undefined ? idxOf(b) : ia;
    if (ia < 0 || ib < 0) return [];
    for (let i = ia; ; i = (i + 1) % 7) { out.add(DAYS[i]); if (i === ib) break; }
  }
  return DAYS.filter((d) => out.has(d));
}

function parsePoints(val, label, warnings) {
  const raw = [];
  if (Array.isArray(val)) {
    val.forEach((it) => {
      if (typeof it === 'string') {
        const m = it.match(/(\d{1,2}[:.]\d{2})\D+?(\d{1,2}(?:[.,]\d)?)/);
        raw.push(m ? [m[1], m[2]] : [it, null]);
      } else if (it && typeof it === 'object') {
        const t = it.zeit ?? it.uhrzeit ?? it.time ?? it.t;
        const c = it.temp ?? it.temperatur ?? it.temperature ?? it.c;
        if (t != null) raw.push([t, c]); else Object.entries(it).forEach((e) => raw.push(e));
      }
    });
  } else if (val && typeof val === 'object') {
    Object.entries(val).forEach((e) => raw.push(e));
  } else if (val != null) {
    warnings.push(`${label}: Schaltpunkte nicht lesbar.`);
    return [];
  }

  const pts = [];
  for (const [t, c] of raw) {
    const tt = normTime(t);
    const cc = parseTemp(c);
    if (!tt || cc == null) { warnings.push(`${label}: „${t}: ${c}“ übersprungen.`); continue; }
    if (cc < T_MIN || cc > T_MAX) warnings.push(`${label}: ${fmtTemp(cc)} wirkt ungewöhnlich.`);
    pts.push({ t: tt, c: cc });
  }
  pts.sort(byTime);
  return pts.filter((p, i, a) => i === a.length - 1 || a[i + 1].t !== p.t);
}

// Liefert {mo: [...] | null, …} oder null, wenn gar nichts lesbar war
function parseZeitplan(zp, label, warnings) {
  const zeitplan = {};
  DAYS.forEach((d) => (zeitplan[d] = null));
  if (!zp || typeof zp !== 'object' || Array.isArray(zp)) {
    warnings.push(`${label}: Zeitplan nicht lesbar.`);
    return null;
  }
  for (const [key, val] of Object.entries(zp)) {
    const days = parseDayKey(key);
    if (!days.length) { warnings.push(`${label}: „${key}“ ist kein erkannter Wochentag.`); continue; }
    const pts = parsePoints(val, `${label} (${key})`, warnings);
    days.forEach((d) => { zeitplan[d] = pts.map((p) => ({ ...p })); });
  }
  const missing = DAYS.filter((d) => !zeitplan[d]);
  if (missing.length === 7) { warnings.push(`${label}: kein Zeitplan gefunden – übersprungen.`); return null; }
  if (missing.length) warnings.push(`${label}: keine Angaben für ${missing.map((d) => DAY_SHORT[d]).join(', ')} – bleibt wie bisher.`);
  return zeitplan;
}

function convertRooms(list) {
  const warnings = [];
  const rooms = [];
  list.forEach((r, idx) => {
    if (!r || typeof r !== 'object') { warnings.push(`Eintrag ${idx + 1} ist kein Raum – übersprungen.`); return; }
    const name = String(r.name ?? r.raum ?? `Raum ${idx + 1}`).trim();
    const notiz = r.notiz != null ? String(r.notiz) : null;
    const ts = r.thermostate ?? r.thermostats;
    const isObj = (t) => t && typeof t === 'object' && !Array.isArray(t);
    if (Array.isArray(ts) && ts.some((t) => isObj(t) && (t.zeitplan || t.schedule))) {
      // jedes Thermostat mit eigenem Plan
      const thermos = ts.filter(isObj).map((t, i) => {
        const tname = String(t.name ?? `Thermostat ${i + 1}`).trim();
        return { name: tname, zeitplan: parseZeitplan(t.zeitplan ?? t.schedule, `${name} / ${tname}`, warnings) };
      }).filter((t) => t.zeitplan);
      if (!thermos.length) return;
      rooms.push({ name, notiz, kind: 'einzeln', thermos });
    } else {
      const zeitplan = parseZeitplan(r.zeitplan ?? r.schedule, name, warnings);
      if (!zeitplan) return;
      const names = Array.isArray(ts)
        ? ts.map((t) => (isObj(t) ? t.name : t)).filter((n) => n != null && String(n).trim()).map((n) => String(n).trim())
        : null;
      rooms.push({ name, notiz, kind: 'gemeinsam', zeitplan, names: names?.length ? names : null });
    }
  });
  return { rooms, warnings };
}

function parseImport(text) {
  const blocks = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) blocks.push(m[1]);
  if (!blocks.length) blocks.push(text);

  let result = null;
  let lastErr = 'Kein Plan gefunden. Ist der Codeblock mit „raeume“ vollständig eingefügt?';
  for (const block of blocks) {
    let data;
    try { data = JSON.parse(block); } catch {
      try { data = jsyaml.load(block); } catch (e) { lastErr = 'Text konnte nicht gelesen werden: ' + (e.reason || e.message); continue; }
    }
    if (!data || typeof data !== 'object') continue;
    const list = Array.isArray(data) ? data : (data.raeume ?? data['räume'] ?? data.rooms);
    if (!Array.isArray(list)) continue;
    const converted = convertRooms(list);
    if (converted.rooms.length) result = converted; // letzter gültiger Block gewinnt
  }
  if (!result) throw new Error(lastErr);
  return result;
}

function mergeImported(imported) {
  // Räume und Thermostate werden über den Namen zugeordnet. Was nicht in der Antwort vorkommt, bleibt unverändert.
  const next = state.raeume.map(cloneRoom);
  const status = [];
  const norm = (n) => n.trim().toLowerCase();
  const fill = (zp, prev) => {
    const out = {};
    DAYS.forEach((d) => (out[d] = (zp[d] ?? prev?.zeitplan[d] ?? []).map((p) => ({ ...p }))));
    return out;
  };
  for (const ir of imported.rooms) {
    const existing = next.find((r) => norm(r.name) === norm(ir.name));
    const before = existing ? snapRoom(existing) : null;
    const old = existing ? existing.thermostate : [];
    let thermostate, gemeinsam;
    if (ir.kind === 'gemeinsam') {
      // ein Plan für alle Thermostate des Raums
      const prev = old[0];
      const zeitplan = fill(ir.zeitplan, prev);
      const modus = fitMode(zeitplan, prev?.modus);
      const names = ir.names ?? (old.length ? old.map((t) => t.name) : ['Thermostat 1']);
      thermostate = names.map((n) => ({ id: old.find((t) => norm(t.name) === norm(n))?.id ?? uid(), name: n }));
      old.forEach((t) => { if (!thermostate.some((x) => x.id === t.id)) thermostate.push({ id: t.id, name: t.name }); });
      thermostate.forEach((t) => { t.modus = modus; t.zeitplan = fill(zeitplan); });
      gemeinsam = true;
    } else {
      thermostate = old.map((t) => cloneRoom(t));
      for (const it of ir.thermos) {
        const t = thermostate.find((x) => norm(x.name) === norm(it.name));
        const zeitplan = fill(it.zeitplan, t);
        if (t) { t.zeitplan = zeitplan; t.modus = fitMode(zeitplan, t.modus); }
        else thermostate.push({ id: uid(), name: it.name, modus: fitMode(zeitplan), zeitplan });
      }
      gemeinsam = thermostate.length === 1;
    }
    if (existing) {
      existing.thermostate = thermostate;
      existing.gemeinsam = gemeinsam;
      if (ir.notiz != null && ir.notiz.trim()) existing.notiz = ir.notiz.trim();
      status.push({ room: existing, kind: snapRoom(existing) !== before ? 'chg' : 'same' });
    } else {
      const room = { id: uid(), name: ir.name, notiz: ir.notiz?.trim() || '', gemeinsam, thermostate };
      next.push(room);
      status.push({ room, kind: 'new' });
    }
  }
  const untouched = next.filter((r) => !status.some((s) => s.room === r));
  return { rooms: next, status, untouched };
}

/* ---------- Ansichten ---------- */

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const canShare = () => typeof navigator.share === 'function';
const room = () => ui.draft;
const cloneRoom = (r) => JSON.parse(JSON.stringify(r));
const snapRoom = (r) => JSON.stringify([r.name, r.notiz, r.gemeinsam,
  r.thermostate.map((t) => [t.name, t.modus, DAYS.map((d) => sortedPts(t.zeitplan[d]))])]);
const snapSettings = (d) => JSON.stringify([d.haushalt.thermostat, d.haushalt.notiz, d.haushalt.gaspreis, d.haushalt.verbrauch, d.prompt]);
const roomDirty = () => !!ui.draft && (ui.draftNew || snapRoom(ui.draft) !== ui.draftOrig);
const settingsDirty = () => !!ui.sDraft && snapSettings(ui.sDraft) !== ui.sOrig;
const isDirty = () => (ui.view === 'raum' ? roomDirty() : ui.view === 'einstellungen' ? settingsDirty() : false);

function openSettingsDraft() {
  ui.sDraft = { haushalt: { ...state.haushalt }, prompt: state.prompt };
  ui.sOrig = snapSettings(ui.sDraft);
}

function saveBarHTML(text, discardAction, saveAction) {
  return `<div class="savebar-space"></div>
    <div class="savebar" id="savebar" ${isDirty() ? '' : 'hidden'}>
      <div><span class="small">${text}</span>
        <button class="btn ghost" data-action="${discardAction}">Verwerfen</button>
        <button class="btn primary" data-action="${saveAction}">Speichern</button></div>
    </div>`;
}

function updateSaveBar() {
  const el = document.getElementById('savebar');
  if (el) el.hidden = !isDirty();
  document.body.classList.toggle('has-savebar', isDirty());
}

// Vor dem Verlassen von Raum bzw. Einstellungen nachfragen, falls etwas nicht gespeichert ist
function confirmLeave() {
  if (!isDirty()) return true;
  if (ui.view === 'einstellungen') return confirm('Änderungen an den Einstellungen wurden nicht gespeichert. Verwerfen?');
  return confirm(ui.draftNew
    ? `Der neue Raum „${ui.draft.name}“ wurde noch nicht gespeichert. Verwerfen?`
    : `Änderungen an „${ui.draft.name}“ wurden nicht gespeichert. Verwerfen?`);
}
const groupsOf = (t) => MODES[t.modus].groups;
const groupIndexOf = (t, day) => groupsOf(t).findIndex((g) => g.includes(day));
// Thermostat, dessen Plan gerade bearbeitet wird
const curThermo = () => { const r = room(); return r.gemeinsam ? r.thermostate[0] : r.thermostate[ui.thermo] ?? r.thermostate[0]; };
const curGroup = () => groupsOf(curThermo())[ui.day];
const curPts = () => curThermo().zeitplan[curGroup()[0]]; // im Editor: Zeiträume

// Zeitplan des ersten Tags der Gruppe auf die übrigen Tage der Gruppe übertragen
// und bei „alle gleich eingestellt“ auf alle Thermostate des Raums
function syncGroup() {
  const t = curThermo();
  const [first, ...rest] = curGroup();
  rest.forEach((d) => { t.zeitplan[d] = t.zeitplan[first].map((p) => ({ ...p })); });
  const r = room();
  if (r.gemeinsam) r.thermostate.slice(1).forEach((x) => copyPlan(t, x));
}

/* ---------- Zeiträume (Raum-Editor) ----------
   Im Editor wird jeder Tag als Liste „von–bis → °C“ gepflegt. Gespeichert werden weiterhin Schaltpunkte,
   weil Thermostate und KI-Export so arbeiten. Umgewandelt wird beim Öffnen und beim Speichern. */

// Schaltpunkte → Zeiträume (je Tagesgruppe aus dem ersten Tag, wie im Editor angezeigt)
function toDraft(r) {
  const d = cloneRoom(r);
  d.thermostate.forEach((t, k) => {
    const src = r.thermostate[k];
    MODES[t.modus].groups.forEach((g) => {
      const rows = segments(src, DAYS.indexOf(g[0])).map((s) => ({ von: hhmm(s.from), bis: hhmm(s.to), c: s.c ?? 20 }));
      g.forEach((day) => { t.zeitplan[day] = rows.map((x) => ({ ...x })); });
    });
  });
  return d;
}

// Zeiträume → Schaltpunkte (setzt einen lückenlosen Tag voraus)
function fromDraft(d) {
  const r = cloneRoom(d);
  r.thermostate.forEach((t) => DAYS.forEach((day) => {
    t.zeitplan[day] = sortedPts(t.zeitplan[day]).map((x) => ({ t: x.von, c: x.c }));
  }));
  return r;
}

// Abschnitte für den Balken; Lücken und Überschneidungen werden markiert
function rowSegs(rows) {
  const iv = rows.filter(complete).map((r) => ({ a: toMin(r.von), b: bisMin(r.bis), c: r.c })).filter((x) => x.b > x.a);
  const cuts = [...new Set([0, 1440, ...iv.flatMap((x) => [x.a, x.b])])].sort((x, y) => x - y);
  const segs = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const from = cuts[k], to = cuts[k + 1];
    const cov = iv.filter((x) => x.a <= from && x.b >= to);
    segs.push({ from, to, c: cov.length === 1 ? cov[0].c : null, kind: !cov.length ? 'gap' : cov.length > 1 ? 'over' : '' });
  }
  return segs;
}

// Prüft einen Tag: Lücken, Überschneidungen, „bis“ vor „von“. bad = Indizes betroffener Zeilen
function dayIssues(rows) {
  const msgs = [];
  const bad = new Set();
  rows.forEach((r, i) => {
    if (complete(r)) return;
    bad.add(i);
    msgs.push('Neuer Zeitraum: bitte „von“ und „bis“ eintragen.');
  });
  const iv = rows.map((r, i) => ({ i, a: toMin(r.von), b: bisMin(r.bis) })).filter((x) => complete(rows[x.i]));
  iv.filter((x) => x.b <= x.a).forEach((x) => {
    bad.add(x.i);
    msgs.push(`${hhmm(x.a)}–${rows[x.i].bis}: „bis“ muss nach „von“ liegen.`);
  });
  let end = 0, endIdx = -1;
  for (const x of iv.filter((v) => v.b > v.a).sort((p, q) => p.a - q.a || p.b - q.b)) {
    if (x.a > end) msgs.push(`Lücke ${hhmm(end)}–${hhmm(x.a)}: hier ist keine Temperatur festgelegt.`);
    if (x.a < end) {
      msgs.push(`${hhmm(x.a)}–${hhmm(Math.min(end, x.b))} ist doppelt belegt.`);
      bad.add(x.i).add(endIdx);
    }
    if (x.b > end) { end = x.b; endIdx = x.i; }
  }
  if (end < 1440) msgs.push(rows.length ? `Lücke ${hhmm(end)}–24:00: hier ist keine Temperatur festgelegt.` : 'Noch kein Zeitraum eingetragen.');
  return { msgs, bad };
}

const issuesHTML = (rows) => {
  const { msgs } = dayIssues(rows);
  return msgs.length ? `<div class="warn"><ul>${msgs.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>` : '';
};

function updateIssues() {
  const rows = curPts();
  const { bad } = dayIssues(rows);
  const box = document.getElementById('issues');
  if (box) box.innerHTML = issuesHTML(rows);
  document.querySelectorAll('.points .point').forEach((el, i) => el.classList.toggle('issue', bad.has(i)));
}

function installHint() {
  let dismissed = false;
  try { dismissed = localStorage.getItem(HINT_KEY) === '1'; } catch { /* egal */ }
  if (isStandalone() || dismissed || inDemo()) return '';
  return `<div class="hint">
    <p><strong>Tipp:</strong> Auf dem iPhone über <em>Teilen → Zum Home-Bildschirm</em>, auf Android über <em>⋮ → App installieren</em> wird daraus eine App.</p>
    <p>Wichtig beim iPhone: Die App auf dem Home-Bildschirm hat einen eigenen Speicher. Trag die Daten am besten erst dort ein.</p>
    <button data-action="dismiss-hint">Verstanden</button>
  </div>`;
}

function backupHint() {
  if (inDemo() || !backupDue()) return '';
  const text = backupMeta.last
    ? `Deine letzte Sicherung ist vom ${fmtDate(backupMeta.last)}, seitdem gab es Änderungen.`
    : 'Du hast noch keine Sicherung abgelegt.';
  return `<div class="hint">
    <p><strong>Sicherung:</strong> ${text} Die Daten liegen nur auf diesem Gerät – eine Sicherungsdatei schützt vor Verlust.</p>
    <div class="hint-actions">
      <button data-action="backup">Jetzt sichern</button>
      <button data-action="snooze-backup">Später</button>
    </div>
  </div>`;
}

function viewRooms() {
  if (!state.raeume.length) {
    // Demo-Karte ganz oben, damit sie auch auf dem Handy ohne Scrollen sichtbar ist
    return `<div class="demo-teaser">
        <div><strong>Neu hier?</strong>
          <p class="muted small">Schau dir ein Beispielhaus mit 6 Räumen an – mit Ersparnis und KI-Export. Nichts davon wird gespeichert.</p></div>
        <button class="btn demo-btn" data-action="demo-start">▶ Demo ansehen</button>
      </div>` + installHint() + `<div class="empty">
      <h2>Noch keine Räume</h2>
      <p class="muted">Leg deine Räume an, ordne ihnen ihre Thermostate zu und trag dort denselben Zeitplan ein wie am Thermostat.</p>
      <div class="chips">${ROOM_PRESETS.map((n) => `<button class="chip" data-action="add-room" data-name="${esc(n)}">+ ${esc(n)}</button>`).join('')}</div>
      <button class="btn primary" data-action="add-room">Eigenen Raum anlegen</button>
    </div>`;
  }
  const d = todayIdx();
  const m = nowMin();
  const cards = state.raeume.map((r) => {
    const plans = plansOf(r);
    const n = r.thermostate.length;
    const info = n > 1 ? `<p class="muted small thermo-info">${n} Thermostate${r.gemeinsam ? ' · gleich eingestellt' : ''}</p>` : '';
    const body = plans.length === 1
      ? `<div class="room-head"><strong>${esc(r.name)}</strong><span class="muted small">jetzt ${fmtTemp(tempAt(plans[0], d, m))}</span></div>
         ${info}${barHTML(plans[0], d, m / 14.4)}`
      : `<div class="room-head"><strong>${esc(r.name)}</strong></div>${info}
         ${plans.map((t) => `<div class="thermo-line"><span class="small">${esc(t.name)}</span><span class="muted small">jetzt ${fmtTemp(tempAt(t, d, m))}</span></div>
         ${barHTML(t, d, m / 14.4)}`).join('')}`;
    return `<button class="card" data-action="open-room" data-id="${r.id}">
      ${body}
      ${r.notiz ? `<p class="muted small clamp">${esc(r.notiz)}</p>` : ''}
    </button>`;
  }).join('');
  return backupHint() + installHint() + kpiHTML() + `<h1 class="title">Räume</h1>
    <p class="muted small">Heute, ${DAY_LONG[DAYS[d]]}</p>
    <div class="list">${cards}</div>
    <button class="btn block" data-action="add-room">+ Raum hinzufügen</button>`;
}

function copyPanel(t) {
  const quick = [['Mo–Fr', DAYS.slice(0, 5)], ['Sa + So', ['sa', 'so']], ['Alle', DAYS]];
  const groups = groupsOf(t);
  return `<div class="card">
    <p class="small" style="margin-top:0">Zeiträume von <strong>${groupLabel(groups[ui.day], true)}</strong> übernehmen für:</p>
    <div class="chips">${groups.map((g, i) => i === ui.day ? '' : `
      <label class="chip check"><input type="checkbox" value="${i}" data-field="copy-target" ${ui.copyTargets.has(i) ? 'checked' : ''}>${groupLabel(g)}</label>`).join('')}
    </div>
    ${t.modus === 'einzeln' ? `<div class="chips">${quick.map(([label, days]) => `<button class="chip" data-action="copy-quick" data-days="${days.join(',')}">${label}</button>`).join('')}</div>` : ''}
    <div class="row"><button class="btn primary" data-action="do-copy">Übernehmen</button><button class="btn ghost" data-action="toggle-copy">Abbrechen</button></div>
  </div>`;
}

function viewRoom() {
  const r = room();
  if (!r) { ui.view = 'raeume'; return viewRooms(); }
  if (!(ui.thermo >= 0 && ui.thermo < r.thermostate.length)) ui.thermo = 0;
  const t = curThermo();
  const ts = r.thermostate;
  const groups = groupsOf(t);
  if (!(ui.day >= 0 && ui.day < groups.length)) ui.day = 0;
  const g = groups[ui.day];
  // nach „von“ sortiert anzeigen (beim Tippen wird nicht umsortiert, erst beim Verlassen des Felds)
  const pts = t.zeitplan[g[0]];
  pts.splice(0, pts.length, ...sortedPts(pts));
  const { bad } = dayIssues(pts);
  const rows = pts.map((p, i) => `
    <div class="point ${bad.has(i) ? 'issue' : ''}">
      <span class="swatch" style="background:${tempColor(p.c)}"></span>
      <div class="range">
        <input type="time" step="60" value="${p.von}" data-field="pt-von" data-i="${i}" aria-label="Von (Uhrzeit)">
        <span class="muted">–</span>
        <input type="time" step="60" value="${p.bis === '24:00' ? '00:00' : p.bis}" data-field="pt-bis" data-i="${i}" aria-label="Bis (Uhrzeit)">
      </div>
      <div class="stepper">
        <button data-action="temp" data-i="${i}" data-delta="-0.5" aria-label="kälter">−</button>
        <output>${fmtTemp(p.c)}</output>
        <button data-action="temp" data-i="${i}" data-delta="0.5" aria-label="wärmer">+</button>
      </div>
      ${pts.length > 1 ? `<button class="icon" data-action="del-pt" data-i="${i}" aria-label="Zeitraum löschen">×</button>` : '<span class="icon-space"></span>'}
    </div>`).join('');

  return `
    <button class="link" data-action="back">‹ Alle Räume</button>
    <label class="field"><span>Name</span><input data-field="room-name" value="${esc(r.name)}" autocomplete="off"></label>
    <label class="field"><span>Notiz für die KI <em class="muted">(optional)</em></span>
      <textarea data-field="room-notiz" rows="2" placeholder="z. B. nur abends genutzt, Nordseite, Fenster oft gekippt">${esc(r.notiz)}</textarea></label>

    <h2 class="sub">Thermostate</h2>
    <div class="thermos">${ts.map((x, i) => `
      <div class="thermo-row">
        <input data-field="th-name" data-i="${i}" value="${esc(x.name)}" autocomplete="off" aria-label="Name des Thermostats">
        ${ts.length > 1 ? `<button class="icon" data-action="del-thermo" data-i="${i}" aria-label="Thermostat entfernen">×</button>` : ''}
      </div>`).join('')}
    </div>
    <div class="row"><button class="btn" data-action="add-thermo">+ Thermostat</button></div>
    ${ts.length > 1 ? `<label class="toggle">Alle gleich eingestellt <input type="checkbox" data-field="gemeinsam" ${r.gemeinsam ? 'checked' : ''}></label>` : ''}

    <h2 class="sub">Woche${ts.length > 1 ? (r.gemeinsam ? ' – alle Thermostate' : '') : ''}</h2>
    ${ts.length > 1 && !r.gemeinsam ? `<div class="chips">${ts.map((x, i) => `<button class="chip ${i === ui.thermo ? 'active' : ''}" data-action="pick-thermo" data-i="${i}">${esc(x.name)}</button>`).join('')}</div>` : ''}
    <div class="seg small">${MODE_ORDER.map((m) => `<button class="${t.modus === m ? 'active' : ''}" data-action="mode" data-mode="${m}">${MODES[m].label}</button>`).join('')}</div>
    <div class="week ${t.modus !== 'einzeln' ? 'wide' : ''}" id="week">${weekHTML(t, ui.day)}</div>

    <h2 class="sub">${groupLabel(g, true)}</h2>
    <p class="muted small">Die Zeiträume sollen den ganzen Tag von 00:00 bis 24:00 lückenlos abdecken. „bis 00:00“ heißt bis Mitternacht.</p>
    <div class="points">${rows}</div>
    <div id="issues">${issuesHTML(pts)}</div>
    <div class="row">
      <button class="btn" data-action="add-pt">+ Zeitraum</button>
      ${groups.length > 1 ? `<button class="btn" data-action="toggle-copy">${groupLabel(g)} kopieren …</button>` : ''}
    </div>
    ${ui.copyOpen && groups.length > 1 ? copyPanel(t) : ''}
    ${ui.draftNew ? '' : '<div class="row" style="margin-top:28px"><button class="btn ghost danger" data-action="del-room">Raum löschen</button></div>'}
    ${saveBarHTML(ui.draftNew ? 'Neuer Raum – noch nicht gespeichert' : 'Ungespeicherte Änderungen', 'discard', 'save-room')}`;
}

function previewHTML() {
  const p = ui.importPreview;
  const label = { new: ['neu', 'new'], chg: ['geändert', 'chg'], same: ['unverändert', ''] };
  const cards = p.status.map((s) => `
    <div class="card preview">
      <div class="room-head"><strong>${esc(s.room.name)}</strong><span class="badge ${label[s.kind][1]}">${label[s.kind][0]}</span></div>
      ${plansOf(s.room).map((t) => `${s.room.thermostate.length > 1 ? `<p class="small thermo-label">${esc(s.room.gemeinsam ? s.room.thermostate.map((x) => x.name).join(', ') : t.name)}</p>` : ''}
      <div class="week">${weekHTML(t, -1, false)}</div>`).join('')}
    </div>`).join('');
  const untouched = p.untouched.length
    ? `<p class="muted small">Nicht in der Antwort, bleibt wie es ist: ${p.untouched.map((r) => esc(r.name)).join(', ')}</p>` : '';
  const warnings = p.warnings.length
    ? `<div class="warn"><strong>Hinweise</strong><ul>${p.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '';
  return `<h2 class="sub">Vorschau</h2>${warnings}${cards}${untouched}
    <div class="row"><button class="btn primary" data-action="apply-import">Übernehmen</button><button class="btn ghost" data-action="cancel-import">Verwerfen</button></div>`;
}

// Stand vor dem letzten Import – in der Demo nur im Arbeitsspeicher
function getUndo() {
  if (inDemo()) return demo.undo;
  try { return localStorage.getItem(UNDO_KEY); } catch { return null; }
}
function setUndo(v) {
  if (inDemo()) { demo.undo = v; return; }
  try { v == null ? localStorage.removeItem(UNDO_KEY) : localStorage.setItem(UNDO_KEY, v); } catch { /* egal */ }
}
const hasUndo = () => !!getUndo();

function viewExport() {
  if (!state.raeume.length) {
    return `<h1 class="title">KI-Export</h1><p class="muted">Leg zuerst mindestens einen Raum an.</p>
      <div class="row">
        <button class="btn primary" data-action="go" data-view="raeume">Zu den Räumen</button>
        ${inDemo() ? '' : '<button class="btn" data-action="demo-start">▶ Demo ansehen</button>'}
      </div>`;
  }
  const fmt = state.exportFormat;
  return `<h1 class="title">KI-Export</h1>
    <div class="seg">
      <button class="${fmt === 'yaml' ? 'active' : ''}" data-action="format" data-format="yaml">YAML</button>
      <button class="${fmt === 'json' ? 'active' : ''}" data-action="format" data-format="json">JSON</button>
    </div>
    <p class="muted small">Das sind zwei Schreibweisen für dieselben Daten, damit die KI den Plan sicher lesen kann.
      <strong>YAML</strong> ist kürzer und für Menschen leichter lesbar (empfohlen).
      <strong>JSON</strong> ist strenger aufgebaut, mit Klammern und Anführungszeichen. Nimm es, falls eine KI mit YAML Probleme hat.
      Den Inhalt musst du nicht verstehen, einfach kopieren und einfügen.</p>
    <label class="toggle">Basis-Prompt mitschicken <input type="checkbox" data-field="mit-prompt" ${state.mitPrompt ? 'checked' : ''}></label>
    <textarea class="code" readonly rows="14" id="export-text">${esc(buildExportText())}</textarea>
    <div class="row">
      <button class="btn primary" data-action="copy">Kopieren</button>
      ${canShare() ? '<button class="btn" data-action="share">Teilen …</button>' : ''}
    </div>
    <p class="muted small">Einfach in ChatGPT, Claude &amp; Co. einfügen. Den Prompt kannst du unter Einstellungen anpassen.</p>

    <h2 class="sub">Antwort der KI übernehmen</h2>
    <p class="muted small">Füg die komplette Antwort ein – der Codeblock wird automatisch gefunden. Räume und Thermostate werden über den Namen zugeordnet.</p>
    <textarea class="code" data-field="import-text" rows="6" placeholder="Antwort hier einfügen …">${esc(ui.importText)}</textarea>
    <div class="row">
      ${navigator.clipboard?.readText ? '<button class="btn" data-action="paste">Aus Zwischenablage</button>' : ''}
      <button class="btn primary" data-action="parse-import">Prüfen</button>
    </div>
    ${ui.importError ? `<p class="warn">${esc(ui.importError)}</p>` : ''}
    ${ui.importPreview ? previewHTML() : ''}
    ${hasUndo() ? '<div class="row"><button class="btn ghost" data-action="undo-import">Letzten Import rückgängig machen</button></div>' : ''}`;
}

function viewSettings() {
  if (!ui.sDraft) openSettingsDraft();
  const h = ui.sDraft.haushalt;
  const prompt = ui.sDraft.prompt ?? DEFAULT_PROMPT;
  const last = state.updatedAt ? new Date(state.updatedAt).toLocaleString('de-DE') : '–';
  return `<h1 class="title">Einstellungen</h1>
    <section class="card">
      <h2 class="sub">Haushalt <span class="small" style="text-transform:none;letter-spacing:0">(geht mit in den Export)</span></h2>
      <label class="field"><span>Thermostat-Modell</span>
        <input data-field="h-thermostat" value="${esc(h.thermostat)}" placeholder="z. B. tado X, FRITZ!DECT 302, Homematic IP" autocomplete="off"></label>
      <label class="field"><span>Über den Haushalt</span>
        <textarea data-field="h-notiz" rows="4" placeholder="z. B. 2 Personen, Mo–Fr 7:30–17:00 außer Haus, Altbau, Gasheizung, friere schnell">${esc(h.notiz)}</textarea></label>
    </section>

    <section class="card" id="kosten">
      <h2 class="sub">Energiekosten</h2>
      <p class="muted small">Für den Euro-Betrag bei „Energie gespart“. Leer lassen = Standardwert. Beides steht auf deiner Gasrechnung.</p>
      <label class="field"><span>Gaspreis in ct/kWh</span>
        <input data-field="h-gaspreis" inputmode="decimal" value="${esc(h.gaspreis)}" placeholder="${fmtNum(GASPREIS_STANDARD)} (Ø Haushalt 2026)" autocomplete="off"></label>
      <label class="field"><span>Gasverbrauch fürs Heizen in kWh pro Jahr</span>
        <input data-field="h-verbrauch" inputmode="numeric" value="${esc(h.verbrauch)}" placeholder="${VERBRAUCH_STANDARD.toLocaleString('de-DE')} (typische Wohnung)" autocomplete="off"></label>
    </section>

    <section class="card">
      <h2 class="sub">Basis-Prompt</h2>
      <p class="muted small">„{FORMAT}“ wird automatisch durch YAML bzw. JSON ersetzt.</p>
      <label class="field"><textarea data-field="prompt" rows="12">${esc(prompt)}</textarea></label>
      ${ui.sDraft.prompt != null ? '<button class="btn ghost" data-action="reset-prompt">Standard wiederherstellen</button>' : ''}
    </section>

    ${inDemo() ? `
    <section class="card">
      <h2 class="sub">Sicherung &amp; Zurücksetzen</h2>
      <p class="muted small">Im Demo-Modus nicht verfügbar. Deine eigenen Daten sind davon nicht betroffen.</p>
      <button class="btn" data-action="demo-end">Demo beenden</button>
    </section>` : `
    <section class="card">
      <h2 class="sub">Sicherung</h2>
      <p class="muted small">Gespeicherte Daten liegen nur auf diesem Gerät – nirgendwo sonst. Für Handywechsel oder falls die App gelöscht wird: ab und zu eine Sicherung ablegen.</p>
      <div class="row">
        <button class="btn" data-action="backup">Sicherung speichern</button>
        <label class="btn">Sicherung laden<input type="file" accept="application/json,.json" data-field="restore" hidden></label>
      </div>
      ${backupStatusText() ? `<p class="small">${backupStatusText()}</p>` : ''}
      <p class="muted small" id="persist-status"></p>
    </section>

    <section class="card">
      <h2 class="sub">Demo</h2>
      <p class="muted small">Ein Beispielhaus mit 6 Räumen ansehen und ausprobieren. Deine eigenen Daten bleiben dabei unangetastet.</p>
      <button class="btn ghost" data-action="demo-start">▶ Demo ansehen</button>
    </section>

    <section class="card">
      <h2 class="sub">Zurücksetzen</h2>
      <button class="btn danger" data-action="reset-all">Alle Daten löschen</button>
    </section>
    <p class="muted small center">Zuletzt gespeichert: ${last}</p>`}
    ${saveBarHTML('Ungespeicherte Änderungen', 'discard-settings', 'save-settings')}`;
}

/* ---------- Render ---------- */

function render() {
  const main = document.getElementById('main');
  const views = { raeume: viewRooms, raum: viewRoom, export: viewExport, einstellungen: viewSettings };
  main.innerHTML = (views[ui.view] || viewRooms)();
  const tab = ui.view === 'raum' ? 'raeume' : ui.view;
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.getElementById('demo-banner').hidden = !inDemo();
  document.body.classList.toggle('demo', inDemo());
  if (ui.view === 'einstellungen') showPersistStatus();
  updateSaveBar();
}

function updateWeek() {
  const el = document.getElementById('week');
  const r = room();
  if (el && r) el.innerHTML = weekHTML(curThermo(), ui.day);
}

async function showPersistStatus() {
  const el = document.getElementById('persist-status');
  if (!el || !navigator.storage?.persisted) return;
  try {
    const p = await navigator.storage.persisted();
    el.textContent = p
      ? 'Der Browser hat dauerhaften Speicher bestätigt.'
      : 'Dauerhafter Speicher nicht ausdrücklich bestätigt – als Home-Bildschirm-App ist das in der Regel trotzdem sicher.';
  } catch { /* egal */ }
}

let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* egal */ }
    ta.remove();
    return ok;
  }
}

/* ---------- Aktionen ---------- */

function setView(v) {
  if (v === 'einstellungen' && ui.view !== 'einstellungen') openSettingsDraft();
  if (v !== 'einstellungen') ui.sDraft = null;
  ui.view = v;
  render();
  window.scrollTo(0, 0);
}

function openRoom(r, isNew = false) {
  ui.draft = toDraft(r);
  ui.draftOrig = snapRoom(ui.draft);
  ui.draftNew = isNew;
  ui.thermo = 0;
  ui.day = Math.max(0, groupIndexOf(curThermo(), DAYS[todayIdx()]));
  ui.copyOpen = false;
  ui.view = 'raum';
  history.pushState({ v: 'raum' }, '');
  render();
  window.scrollTo(0, 0);
}

function resetUi() {
  Object.assign(ui, { draft: null, draftOrig: null, draftNew: false, sDraft: null, sOrig: null, copyOpen: false,
    importText: '', importPreview: null, importError: null });
}

function startDemo() {
  if (inDemo()) return;
  if (saveTimer) flush(); // ausstehende echte Änderung noch sichern, bevor die Demo übernimmt
  demo = { realState: state, undo: null };
  state = buildDemoState();
  resetUi();
  setSaveStatus();
  setView('raeume');
}

function endDemo() {
  if (!inDemo()) return;
  const inRoom = ui.view === 'raum' && history.state?.v === 'raum';
  state = demo.realState; // exakt das Objekt von vorher – es wurde während der Demo nicht angefasst
  demo = null;
  resetUi();
  // ?demo aus der Adresse nehmen, damit ein Neuladen nicht wieder in der Demo landet
  if (location.search) history.replaceState(history.state, '', location.pathname + location.hash);
  if (inRoom) history.back();
  setSaveStatus('saved');
  setView('raeume');
  toast(state.raeume.length ? 'Demo beendet – deine Daten sind wieder da' : 'Demo beendet');
}

window.addEventListener('popstate', () => {
  if (ui.view !== 'raum') return;
  if (!confirmLeave()) { history.pushState({ v: 'raum' }, ''); return; }
  ui.draft = null;
  ui.view = 'raeume';
  render();
});

const actions = {
  'go': (el) => setView(el.dataset.view),

  'go-kosten': () => {
    setView('einstellungen');
    const sec = document.getElementById('kosten');
    sec?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  },

  'demo-start': () => {
    if (!confirmLeave()) return; // z. B. ungespeicherte Einstellungen
    startDemo();
    toast('Demo gestartet – probier alles aus, nichts wird gespeichert');
  },

  'demo-end': () => endDemo(),

  'dismiss-hint': () => { try { localStorage.setItem(HINT_KEY, '1'); } catch { /* egal */ } render(); },

  'snooze-backup': () => {
    backupMeta.snooze = new Date(Date.now() + BACKUP_SPAETER_TAGE * TAG_MS).toISOString();
    saveBackupMeta();
    render();
  },

  'add-room': (el) => {
    openRoom(makeRoom(el.dataset.name || 'Neuer Raum'), true);
    if (!el.dataset.name) {
      const input = document.querySelector('[data-field="room-name"]');
      input?.focus();
      input?.select();
    }
  },

  'open-room': (el) => {
    const r = state.raeume.find((x) => x.id === el.dataset.id);
    if (r) openRoom(r);
  },

  'back': () => {
    if (!confirmLeave()) return;
    ui.draft = null;
    if (history.state?.v === 'raum') history.back();
    else setView('raeume');
  },

  'save-room': () => {
    const d = ui.draft;
    d.name = d.name.trim() || 'Raum';
    // Thermostatnamen: leer → Standardname, doppelte durchnummerieren
    const seen = new Set();
    d.thermostate.forEach((t, i) => {
      let n = t.name.trim() || `Thermostat ${i + 1}`;
      for (let k = 2; seen.has(n.toLowerCase()); k++) n = `${t.name.trim() || 'Thermostat'} ${k}`;
      seen.add(n.toLowerCase());
      t.name = n;
    });
    // Erst speichern, wenn jeder Tag lückenlos und ohne Überschneidung ist – sonst zur ersten Stelle springen
    for (const [k, t] of d.thermostate.entries()) {
      if (d.gemeinsam && k > 0) break;
      const gi = groupsOf(t).findIndex((g) => dayIssues(t.zeitplan[g[0]]).msgs.length);
      if (gi >= 0) {
        ui.thermo = k;
        ui.day = gi;
        ui.copyOpen = false;
        render();
        document.getElementById('issues')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        toast(`${groupLabel(groupsOf(t)[gi])}${d.thermostate.length > 1 && !d.gemeinsam ? ` (${t.name})` : ''}: bitte zuerst Lücken bzw. Überschneidungen beheben`);
        return;
      }
    }
    const copy = fromDraft(d);
    const i = state.raeume.findIndex((x) => x.id === d.id);
    if (i >= 0) state.raeume[i] = copy; else state.raeume.push(copy);
    ui.draftNew = false;
    ui.draftOrig = snapRoom(d);
    commit();
    render();
    toast('Gespeichert');
  },

  'discard': () => {
    if (!confirm(ui.draftNew ? 'Neuen Raum verwerfen?' : 'Alle Änderungen seit dem letzten Speichern verwerfen?')) return;
    if (ui.draftNew) { ui.draftNew = false; ui.draftOrig = snapRoom(ui.draft); actions.back(); return; }
    const saved = state.raeume.find((x) => x.id === ui.draft.id);
    ui.draft = toDraft(saved);
    ui.thermo = Math.min(ui.thermo, ui.draft.thermostate.length - 1);
    ui.day = Math.min(ui.day, groupsOf(curThermo()).length - 1);
    ui.copyOpen = false;
    render();
  },

  'pick-day': (el) => {
    ui.day = +el.dataset.day;
    ui.copyOpen = false;
    render();
  },

  'pick-thermo': (el) => {
    ui.thermo = +el.dataset.i;
    ui.day = Math.min(ui.day, groupsOf(curThermo()).length - 1);
    ui.copyOpen = false;
    render();
  },

  'add-thermo': () => {
    const r = room();
    const t = makeThermo(`Thermostat ${r.thermostate.length + 1}`, curThermo());
    r.thermostate.push(t);
    if (!r.gemeinsam) ui.thermo = r.thermostate.length - 1;
    render();
    const input = document.querySelector(`[data-field="th-name"][data-i="${r.thermostate.length - 1}"]`);
    input?.focus();
    input?.select();
  },

  'del-thermo': (el) => {
    const r = room();
    const i = +el.dataset.i;
    if (r.thermostate.length <= 1) return;
    if (!confirm(`Thermostat „${r.thermostate[i].name}“ entfernen?`)) return;
    r.thermostate.splice(i, 1);
    if (r.thermostate.length === 1) r.gemeinsam = true;
    ui.thermo = Math.min(ui.thermo, r.thermostate.length - 1);
    ui.day = Math.min(ui.day, groupsOf(curThermo()).length - 1);
    ui.copyOpen = false;
    render();
  },

  'mode': (el) => {
    const r = curThermo();
    const next = el.dataset.mode;
    if (!MODES[next] || r.modus === next) return;
    const keep = curGroup()[0];
    const src = (g) => (g.includes(keep) ? keep : g[0]);
    const groups = MODES[next].groups;
    const conflicts = groups.filter((g) => g.some((d) => !sameDay(sortedPts(r.zeitplan[d]), sortedPts(r.zeitplan[src(g)]))));
    if (conflicts.length) {
      const msg = conflicts.map((g) => `${groupLabel(g)}: Plan von ${DAY_LONG[src(g)]} wird übernommen`).join('\n');
      if (!confirm(`Die Tage haben unterschiedliche Zeitpläne.\n${msg}\n\nFortfahren?`)) return;
    }
    groups.forEach((g) => g.forEach((d) => { if (d !== src(g)) r.zeitplan[d] = r.zeitplan[src(g)].map((p) => ({ ...p })); }));
    r.modus = next;
    ui.day = Math.max(0, groupIndexOf(r, keep));
    ui.copyOpen = false;
    syncGroup();
    render();
  },

  'temp': (el) => {
    const p = curPts()[+el.dataset.i];
    p.c = clamp(Math.round((p.c + +el.dataset.delta) * 2) / 2, T_MIN, T_MAX);
    syncGroup();
    render();
  },

  // Neuer Zeitraum: füllt die erste Lücke, sonst eine leere Zeile – bestehende Zeiträume bleiben unangetastet
  'add-pt': () => {
    const pts = curPts();
    if (pts.some((p) => !complete(p))) { toast('Bitte zuerst den neuen Zeitraum ausfüllen'); return; }
    const gap = rowSegs(pts).find((s) => s.kind === 'gap');
    const before = gap && sortedPts(pts).filter((p) => bisMin(p.bis) <= gap.from).at(-1);
    pts.push(gap
      ? { von: hhmm(gap.from), bis: hhmm(gap.to), c: before?.c ?? 20 }
      : { von: '', bis: '', c: pts.at(-1)?.c ?? 20 });
    syncGroup();
    render();
    if (!gap) document.querySelector(`[data-field="pt-von"][data-i="${pts.length - 1}"]`)?.focus();
  },

  'del-pt': (el) => {
    if (curPts().length <= 1) return; // der letzte Zeitraum bleibt
    curPts().splice(+el.dataset.i, 1);
    syncGroup();
    render();
  },

  'toggle-copy': () => {
    ui.copyOpen = !ui.copyOpen;
    ui.copyTargets = new Set();
    render();
  },

  'copy-quick': (el) => {
    ui.copyTargets = new Set(el.dataset.days.split(',').map((d) => DAYS.indexOf(d)).filter((i) => i !== ui.day));
    render();
  },

  'do-copy': () => {
    const r = curThermo();
    const src = curPts();
    const groups = groupsOf(r);
    if (!ui.copyTargets.size) { toast('Bitte mindestens einen Tag wählen'); return; }
    ui.copyTargets.forEach((i) => groups[i].forEach((d) => { r.zeitplan[d] = src.map((p) => ({ ...p })); }));
    const labels = [...ui.copyTargets].sort((a, b) => a - b).map((i) => groupLabel(groups[i]));
    toast(`Übernommen für ${labels.join(', ')}`);
    ui.copyOpen = false;
    ui.copyTargets = new Set();
    syncGroup();
    render();
  },

  'del-room': () => {
    const r = room();
    if (!confirm(`„${r.name}“ wirklich löschen?`)) return;
    if (!ui.draftNew) {
      state.raeume = state.raeume.filter((x) => x.id !== r.id);
      commit();
    }
    ui.draft = null;
    actions.back();
  },

  'format': (el) => {
    state.exportFormat = el.dataset.format;
    commit({ zaehlt: false });
    render();
  },

  'copy': async () => {
    toast((await copyText(buildExportText())) ? 'In die Zwischenablage kopiert' : 'Kopieren hat nicht geklappt – bitte manuell markieren');
  },

  'share': async () => {
    try { await navigator.share({ title: 'Heizplan', text: buildExportText() }); }
    catch (e) { if (e.name !== 'AbortError') toast('Teilen hat nicht geklappt'); }
  },

  'paste': async () => {
    try {
      ui.importText = await navigator.clipboard.readText();
      ui.importPreview = null;
      ui.importError = null;
      render();
    } catch { toast('Kein Zugriff – bitte manuell einfügen'); }
  },

  'parse-import': () => {
    ui.importPreview = null;
    ui.importError = null;
    if (!ui.importText.trim()) { ui.importError = 'Bitte zuerst die Antwort einfügen.'; render(); return; }
    try {
      const parsed = parseImport(ui.importText);
      ui.importPreview = { ...mergeImported(parsed), warnings: parsed.warnings };
    } catch (e) {
      ui.importError = e.message;
    }
    render();
  },

  'apply-import': () => {
    setUndo(JSON.stringify(state.raeume));
    state.raeume = ui.importPreview.rooms;
    ui.importPreview = null;
    ui.importText = '';
    commit();
    render();
    toast('Neuer Plan übernommen');
  },

  'cancel-import': () => { ui.importPreview = null; render(); },

  'undo-import': () => {
    if (!confirm('Zum Stand vor dem letzten Import zurückkehren?')) return;
    try {
      state.raeume = normalizeRooms(JSON.parse(getUndo()));
      setUndo(null);
    } catch { toast('Rückgängig nicht möglich'); return; }
    commit();
    render();
    toast('Import rückgängig gemacht');
  },

  'reset-prompt': () => { ui.sDraft.prompt = null; render(); },

  'save-settings': () => {
    state.haushalt = { ...ui.sDraft.haushalt };
    state.prompt = ui.sDraft.prompt;
    ui.sOrig = snapSettings(ui.sDraft);
    commit();
    render();
    toast('Einstellungen gespeichert');
  },

  'discard-settings': () => {
    if (!confirm('Alle Änderungen an den Einstellungen verwerfen?')) return;
    openSettingsDraft();
    render();
  },

  'backup': async () => {
    if (inDemo()) return;
    flush();
    const name = `heizplan-sicherung-${new Date().toISOString().slice(0, 10)}.json`;
    const blob = new Blob([JSON.stringify({ app: 'heizplan', ...state }, null, 2)], { type: 'application/json' });
    const file = new File([blob], name, { type: 'application/json' });
    const done = () => { markBackedUp(); render(); toast('Sicherung abgelegt'); };
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Heizplan-Sicherung' }); done(); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    done();
  },

  'reset-all': () => {
    if (inDemo()) return;
    if (!confirm('Wirklich alle Räume und Einstellungen löschen?')) return;
    if (!confirm('Sicher? Das lässt sich nicht rückgängig machen.')) return;
    state = emptyState();
    try { localStorage.removeItem(UNDO_KEY); localStorage.removeItem(BACKUP_KEY); } catch { /* egal */ }
    backupMeta = loadBackupMeta();
    flush();
    setView('raeume');
  },
};

document.addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) {
    const t = tab.dataset.tab;
    if (t === ui.view) return;
    // „Räume“ im geöffneten Raum = zurück zur Liste (mit Rückfrage bei ungespeicherten Änderungen)
    if (ui.view === 'raum' && t === 'raeume') { actions.back(); return; }
    if (!confirmLeave()) return;
    ui.draft = null;
    setView(tab.dataset.tab);
    return;
  }
  const el = e.target.closest('[data-action]');
  if (el && actions[el.dataset.action]) actions[el.dataset.action](el, e);
});

async function onField(e) {
  const el = e.target;
  const f = el.dataset?.field;
  if (!f) return;
  const isChange = e.type === 'change';
  const r = room();

  switch (f) {
    case 'room-name': r.name = el.value; updateSaveBar(); break;
    case 'room-notiz': r.notiz = el.value; updateSaveBar(); break;
    case 'th-name': r.thermostate[+el.dataset.i].name = el.value; updateSaveBar(); break;
    case 'gemeinsam': {
      if (!isChange) return;
      if (el.checked) {
        const src = r.thermostate[ui.thermo] ?? r.thermostate[0];
        if (r.thermostate.some((t) => !samePlan(t, src))
          && !confirm(`Die Thermostate sind unterschiedlich eingestellt. Alle übernehmen den Zeitplan von „${src.name}“. Fortfahren?`)) {
          el.checked = false;
          return;
        }
        r.thermostate.forEach((t) => { if (t !== src) copyPlan(src, t); });
        r.gemeinsam = true;
      } else {
        r.gemeinsam = false;
      }
      ui.thermo = 0;
      ui.copyOpen = false;
      render();
      break;
    }
    case 'pt-von':
    case 'pt-bis': {
      // Manche Browser liefern Sekunden mit („07:00:00“) – nur Stunden und Minuten übernehmen
      const v = el.value.slice(0, 5);
      if (!isTime(v)) return; // unvollständige Eingabe beim Tippen
      const p = curPts()[+el.dataset.i];
      if (f === 'pt-von') p.von = v; else p.bis = v === '00:00' ? '24:00' : v;
      syncGroup();
      updateWeek();
      updateIssues();
      updateSaveBar();
      break;
    }
    case 'copy-target':
      if (!isChange) return;
      el.checked ? ui.copyTargets.add(+el.value) : ui.copyTargets.delete(+el.value);
      break;
    case 'mit-prompt':
      if (!isChange) return;
      state.mitPrompt = el.checked;
      commit({ zaehlt: false });
      document.getElementById('export-text').value = buildExportText();
      break;
    case 'import-text': ui.importText = el.value; break;
    case 'h-thermostat': ui.sDraft.haushalt.thermostat = el.value; updateSaveBar(); break;
    case 'h-notiz': ui.sDraft.haushalt.notiz = el.value; updateSaveBar(); break;
    case 'h-gaspreis': ui.sDraft.haushalt.gaspreis = el.value; updateSaveBar(); break;
    case 'h-verbrauch': ui.sDraft.haushalt.verbrauch = el.value; updateSaveBar(); break;
    case 'prompt': {
      const v = el.value;
      ui.sDraft.prompt = v.trim() === DEFAULT_PROMPT.trim() || !v.trim() ? null : v;
      updateSaveBar();
      break;
    }
    case 'restore': {
      if (!isChange || !el.files?.[0] || inDemo()) return;
      try {
        const data = JSON.parse(await el.files[0].text());
        if (!data || !Array.isArray(data.raeume)) throw new Error();
        const when = data.updatedAt ? new Date(data.updatedAt).toLocaleString('de-DE') : 'unbekannt';
        if (!confirm(`Sicherung vom ${when} mit ${data.raeume.length} Räumen laden?\nDie aktuellen Daten werden ersetzt.`)) return;
        state = normalizeState(data);
        markBackedUp(state.updatedAt || undefined);
        flush();
        setView('raeume');
        toast('Sicherung geladen');
      } catch {
        toast('Das ist keine gültige Heizplan-Sicherung');
      } finally {
        el.value = '';
      }
      break;
    }
  }
}
document.addEventListener('input', onField);
document.addEventListener('change', onField);

// Beim Verlassen einer Uhrzeit neu sortieren (nicht währenddessen, damit nichts unter dem Finger verrutscht)
const isTimeField = (el) => ['pt-von', 'pt-bis'].includes(el?.dataset?.field);
document.addEventListener('focusout', (e) => {
  if (!isTimeField(e.target)) return;
  setTimeout(() => {
    if (ui.view !== 'raum' || !room() || isTimeField(document.activeElement)) return;
    const pts = curPts();
    if (!sameDay(pts, sortedPts(pts))) render();
  }, 300);
});

// „jetzt“-Markierung in der Raumliste aktuell halten
setInterval(() => { if (ui.view === 'raeume' && document.visibilityState === 'visible') render(); }, 60_000);

/* ---------- Start ---------- */

setSaveStatus('saved');
// Link mit „?demo“ (z. B. …/heizplan/?demo) öffnet direkt die Demo
if (new URLSearchParams(location.search).has('demo')) startDemo();
else render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Service Worker nicht registriert', e));
}
