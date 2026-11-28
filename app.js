/* ===== QuestLog =====
   Een 8-bit questlog / todolijst als offline PWA. Alles staat in
   localStorage op het toestel zelf; er gaat niets naar een server.

   Gebaren op een kaart:
     tik              -> paneel met details (tekst, status, questline, stappen)
     veeg naar rechts -> volgende stap (Open -> Actief -> Voltooid)
     veeg naar links  -> verwijderen
     vasthouden       -> slepen om de volgorde te bepalen
   Alles wat iets weghaalt of verplaatst, kun je 5 seconden lang ongedaan maken.

   Let op: deze repo is publiek. Er hoort hier nooit persoonlijke inhoud
   (echte quests) in te staan; die komt binnen via Backup importeren. */
"use strict";

/* ---- Opslagsleutels ---- */
const KEY = {
  quests: "questlog.v1",
  sigils: "questlog.sigils",          // { questline-naam: emoji }
  daily: "questlog.daily",            // { day: "JJJJ-MM-DD", items: [...] }
  page: "questlog.page",
  fscale: "questlog.fscale",
  sound: "questlog.sound",
  lastExport: "questlog.lastexport",
  firstUse: "questlog.firstuse",
  snooze: "questlog.backupsnooze",
  gestureTip: "questlog.tip.gestures",
  collapsed: "questlog.collapsed",    // ingeklapte questlines
  morning: "questlog.morning",        // dag waarop het ochtendmoment al getoond is
};
// Sleutels van verwijderde onderdelen (journal, karakter, angstladder, de
// oude sorteerkeuze en de themakeuze); worden bij het opstarten opgeruimd.
const OUDE_KEYS = ["questlog.journal", "questlog.character", "questlog.ladder", "questlog.sort", "questlog.theme"];

const BACKUP_DAYS = 14;              // herinner na zoveel dagen zonder backup
const STATUS_ORDER = ["open", "active", "done"];
const STATUS = {
  open:   { label: "Open",     icon: "📜" },
  active: { label: "Actief",   icon: "⚔" },
  done:   { label: "Voltooid", icon: "🏆" },
};
const TAG_MAX = 24;                  // maximale lengte van een questline-naam
const TEXT_MAX = 200;

const FONT_SIZES = [
  { id: "s",  name: "Klein",       v: 0.85 },
  { id: "m",  name: "Normaal",     v: 1 },
  { id: "l",  name: "Groot",       v: 1.2 },
  { id: "xl", name: "Extra groot", v: 1.45 },
];

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---- Kleine hulpjes ---- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}
function btn(className, text, onClick, label) {
  const b = el("button", className, text);
  b.type = "button";
  if (label) { b.title = label; b.setAttribute("aria-label", label); }
  if (onClick) b.addEventListener("click", onClick);
  return b;
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/* ---- Opslag ---- */
function lsRaw(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
function lsSet(key, value) {
  try { localStorage.setItem(key, value); return true; }
  catch (e) { console.warn("Opslaan mislukt", key, e); return false; }
}
function lsJSON(key, fallback) {
  const raw = lsRaw(key);
  if (raw == null) return fallback;
  try { return JSON.parse(raw); } catch (e) { return fallback; }
}

/* ---- State ---- */
let quests = [];        // { id, text, tag, status, doneAt?, sub?: [{ id, text, done }] }
let sigils = {};        // { questline: emoji }
let daily = [];         // { id, text, done, questId?, prevStatus? }
let dailyDay = "";      // de dag waar het Vandaag-lijstje bij hoort
let currentTab = "active";
let currentPage = "quests";
let searchQuery = "";
let soundOn = true;
let collapsed = new Set();  // namen van ingeklapte questlines

function newId(prefix = "q") {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
const byId = (id) => quests.find((q) => q.id === id);

/* ---- Gegevens controleren (bij laden en importeren) ---- */
function sanitizeQuests(arr) {
  const seen = new Set();
  const out = [];
  for (const x of Array.isArray(arr) ? arr : []) {
    if (!x || typeof x !== "object" || typeof x.text !== "string" || !x.text.trim()) continue;
    const q = {
      id: typeof x.id === "string" && x.id && !seen.has(x.id) ? x.id : newId(),
      text: x.text.trim(),
      tag: typeof x.tag === "string" ? x.tag.trim() : "",
      status: STATUS[x.status] ? x.status : "open",
    };
    if (Number.isFinite(x.doneAt)) q.doneAt = x.doneAt;
    if (Array.isArray(x.sub)) {
      const sub = x.sub
        .filter((s) => s && typeof s.text === "string" && s.text.trim())
        .map((s) => ({ id: typeof s.id === "string" && s.id ? s.id : newId("s"), text: s.text.trim(), done: !!s.done }));
      if (sub.length) q.sub = sub;
    }
    const rep = sanitizeRepeat(x.repeat);
    if (rep) {
      q.repeat = rep;
      if (typeof x.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.until)) q.until = x.until;
      if (typeof x.lastCopy === "string") q.lastCopy = x.lastCopy;
    }
    seen.add(q.id);
    out.push(q);
  }
  return out;
}

function sanitizeDaily(arr) {
  const out = [];
  for (const x of Array.isArray(arr) ? arr : []) {
    if (!x || typeof x !== "object") continue;
    const text = typeof x.text === "string" ? x.text.trim() : "";
    const questId = typeof x.questId === "string" ? x.questId : "";
    if (!text && !questId) continue;
    const it = { id: typeof x.id === "string" && x.id ? x.id : newId("d"), text, done: !!x.done };
    if (questId) it.questId = questId;
    if (STATUS[x.prevStatus]) it.prevStatus = x.prevStatus;
    out.push(it);
  }
  return out;
}

/* ---- Laden en opslaan ---- */
function loadAll() {
  quests = sanitizeQuests(lsJSON(KEY.quests, []));
  normalizeOrder();
  const sg = lsJSON(KEY.sigils, {});
  sigils = sg && typeof sg === "object" && !Array.isArray(sg) ? sg : {};
  const d = lsJSON(KEY.daily, null);
  daily = d && Array.isArray(d.items) ? sanitizeDaily(d.items) : [];
  dailyDay = d && typeof d.day === "string" ? d.day : "";
  const c = lsJSON(KEY.collapsed, []);
  collapsed = new Set(Array.isArray(c) ? c.filter((x) => typeof x === "string") : []);
  newDay();
}

// Bij het openen (of terugkomen in de app): nieuwe dag? Dan Vandaag
// opruimen en herhalende quests die vandaag weer aan de beurt zijn, terughalen.
let lastWoke = [];      // wat er bij de laatste dagwissel terugkwam (voor het ochtendmoment)
function newDay() {
  const rolled = rolloverDaily();
  const woke = wakeRecurring();
  if (woke.length) lastWoke = woke;
  return rolled || woke.length > 0;
}

let saveWarned = false;
function saveQuests() {
  normalizeOrder();
  if (!lsSet(KEY.quests, JSON.stringify(quests)) && !saveWarned) {
    saveWarned = true;
    toast("Opslaan mislukt! Maak een backup via ☰.");
  }
}
function saveSigils() { lsSet(KEY.sigils, JSON.stringify(sigils)); }
function saveDaily() { lsSet(KEY.daily, JSON.stringify({ day: dailyDay, items: daily })); }
function saveAll() { saveQuests(); saveSigils(); saveDaily(); }

/* Quests van dezelfde questline horen per status bij elkaar te staan, want een
   questline is in de lijst één vak. Raken ze verspreid (bv. na het wisselen van
   status), dan schuiven ze naar de plek van de eerste. Verder blijft de
   volgorde precies zoals hij was. */
function normalizeOrder() {
  for (const status of STATUS_ORDER) {
    const idxs = [];
    // slapende herhalende quests tellen niet mee (die staan niet in de lijst)
    quests.forEach((q, i) => { if (q.status === status && !q.until) idxs.push(i); });
    const blocks = new Map();
    for (const i of idxs) {
      const q = quests[i];
      const k = q.tag ? "t:" + q.tag : "l:" + q.id;
      if (!blocks.has(k)) blocks.set(k, []);
      blocks.get(k).push(q);
    }
    const flat = [...blocks.values()].flat();
    idxs.forEach((qi, k) => { quests[qi] = flat[k]; });
  }
}

/* Een nieuwe quest (of een quest die van status wisselt) komt bovenaan zijn
   questline-vak als dat al bestaat, en anders bovenaan de lijst. */
function insertQuest(q) {
  let at = -1;
  if (q.tag) at = quests.findIndex((x) => x.status === q.status && x.tag === q.tag);
  if (at < 0) at = quests.findIndex((x) => x.status === q.status);
  quests.splice(at < 0 ? 0 : at, 0, q);
}

/* ---- Ongedaan maken ---- */
function snapshot() { return JSON.stringify({ quests, daily, dailyDay, sigils }); }
function restore(snap) {
  const s = JSON.parse(snap);
  quests = s.quests; daily = s.daily; dailyDay = s.dailyDay; sigils = s.sigils;
  saveAll();
  render();
}
// Voert fn uit en biedt daarna 5 seconden "ongedaan maken" aan.
// msg mag ook een functie zijn; die wordt ná fn uitgerekend.
function undoable(msg, fn) {
  const snap = snapshot();
  fn();
  toast(typeof msg === "function" ? msg() : msg, () => { restore(snap); toast("Hersteld"); });
}

/* ---- Questlines ---- */
function getQuestlines() {
  const set = new Set();
  for (const q of quests) if (q.tag) set.add(q.tag);
  return [...set].sort((a, b) => a.localeCompare(b, "nl"));
}

// Letters (ook é, ë, ü...), cijfers, spaties en een paar leestekens.
function cleanTag(raw) {
  return String(raw || "")
    .replace(/[^\p{L}\p{N} '&-]/gu, " ")
    .replace(/\s+/g, " ").trim().slice(0, TAG_MAX).trim();
}

/* "Tuin: heg snoeien" -> questline Tuin. Een dubbele punt telt alleen als er
   een spatie achter staat (zodat "Om 10:30 bellen" gewoon een quest blijft),
   of als het een bestaande questline is ("tuin:heg" mag dus ook). */
function parseTag(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^([^:]{1,40}):(\s*)(.+)$/u);
  if (m) {
    const name = m[1].trim();
    const rest = m[3].trim();
    const known = getQuestlines().find((t) => t.toLowerCase() === name.toLowerCase());
    if (rest && (known || (m[2] && cleanTag(name) === name))) return { tag: known || name, text: rest };
  }
  return { tag: "", text: s };
}

function sigilFor(tag) { return sigils[tag] || ""; }

/* ============================================================
   ACTIES OP QUESTS
   ============================================================ */
function addQuest(raw, forcedTag) {
  let { tag, text } = parseTag(raw);
  if (forcedTag != null) { tag = forcedTag; text = String(raw || "").trim(); }
  if (!text) return null;
  const status = currentTab === "done" ? "open" : currentTab;
  const q = { id: newId(), text: text.slice(0, TEXT_MAX), tag, status };
  insertQuest(q);
  saveQuests();
  return q;
}

// Status wijzigen; het Vandaag-lijstje volgt mee.
function changeStatus(id, status) {
  const pos = quests.findIndex((q) => q.id === id);
  if (pos < 0) return;
  const q = quests[pos];
  if (q.status === status) return;
  if (status === "done" && q.until) return;                  // slaapt al: is al gedaan
  if (status === "done" && q.repeat) { completeRecurring(q); return; }
  if (q.until) wakeQuest(q);                                 // andere status = niet meer slapen
  quests.splice(pos, 1);
  q.status = status;
  if (status === "done") q.doneAt = Date.now();
  insertQuest(q);
  saveQuests();
  let dirty = false;
  for (const it of daily) {
    if (it.questId === id && it.done !== (status === "done")) { it.done = status === "done"; dirty = true; }
  }
  if (dirty) saveDaily();
}

/* ---- Herhalende quests (huishoudklusjes e.d.) ----
   repeat = { freq, ... }:
     day                       elke dag
     workday                   elke werkdag (ma t/m vr)
     week / 2week   wd         elke (twee) week/weken op weekdag wd (zondag = 0)
     month          md         op de md-de (md = -1: laatste dag van de maand)
     month          nth, wd    op de nth-de weekdag (nth 1-4, of -1 = laatste)
     year           mo, md     elk jaar op dag md van maand mo (0 = januari)
   Afvinken: een kopie gaat naar Voltooid, de quest zelf "slaapt" tot `until`
   (JJJJ-MM-DD). Op die dag komt hij terug in Actief én op Vandaag. */
const FREQS = {
  day:     "Elke dag",
  workday: "Werkdagen",
  week:    "Elke week",
  "2week": "Om de week",
  month:   "Elke maand",
  year:    "Elk jaar",
};
const DAG_KORT = ["zo", "ma", "di", "wo", "do", "vr", "za"];
const NTH = { 1: "eerste", 2: "tweede", 3: "derde", 4: "vierde", "-1": "laatste" };

function sanitizeRepeat(r) {
  if (!r || typeof r !== "object" || !FREQS[r.freq]) return null;
  const now = new Date();
  const okWd = Number.isInteger(r.wd) && r.wd >= 0 && r.wd <= 6;
  const okMd = Number.isInteger(r.md) && ((r.md >= 1 && r.md <= 31) || r.md === -1);
  const out = { freq: r.freq };
  if (r.freq === "week" || r.freq === "2week") out.wd = okWd ? r.wd : now.getDay();
  if (r.freq === "month") {
    if (NTH[r.nth] && r.nth !== undefined) { out.nth = Number(r.nth); out.wd = okWd ? r.wd : now.getDay(); }
    else out.md = okMd ? r.md : now.getDate();
  }
  if (r.freq === "year") {
    out.mo = Number.isInteger(r.mo) && r.mo >= 0 && r.mo <= 11 ? r.mo : now.getMonth();
    out.md = okMd && r.md > 0 ? r.md : now.getDate();
  }
  return out;
}

const monthLen = (y, m) => new Date(y, m + 1, 0).getDate();
// De nth-de weekdag wd van een maand (nth = -1: de laatste).
function nthWeekday(y, m, nth, wd) {
  if (nth === -1) {
    const last = new Date(y, m, monthLen(y, m));
    last.setDate(last.getDate() - ((last.getDay() - wd + 7) % 7));
    return last;
  }
  const first = new Date(y, m, 1);
  const d = 1 + ((wd - first.getDay() + 7) % 7) + (nth - 1) * 7;
  return d <= monthLen(y, m) ? new Date(y, m, d) : null;      // bv. geen 5e... (bestaat niet)
}

function dateKey(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function parseKey(k) { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); }

// Eerstvolgende keer ná vandaag.
function nextDue(rep, from = new Date()) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  if (rep.freq === "day") { d.setDate(d.getDate() + 1); return dateKey(d); }
  if (rep.freq === "workday") {
    do d.setDate(d.getDate() + 1); while (d.getDay() === 0 || d.getDay() === 6);
    return dateKey(d);
  }
  if (rep.freq === "week" || rep.freq === "2week") {
    let add = (rep.wd - d.getDay() + 7) % 7 || 7;      // 1 t/m 7 dagen verder
    if (rep.freq === "2week") add += 7;
    d.setDate(d.getDate() + add);
    return dateKey(d);
  }
  if (rep.freq === "year") {
    const inYear = (y) => new Date(y, rep.mo, Math.min(rep.md, monthLen(y, rep.mo)));
    let c = inYear(d.getFullYear());
    if (c <= d) c = inYear(d.getFullYear() + 1);
    return dateKey(c);
  }
  // maand: de eerstvolgende keer in deze of een volgende maand
  // (de 31e wordt in korte maanden de laatste dag)
  const inMonth = (y, m) => {
    if (rep.nth) return nthWeekday(y, m, rep.nth, rep.wd);
    return new Date(y, m, rep.md === -1 ? monthLen(y, m) : Math.min(rep.md, monthLen(y, m)));
  };
  for (let i = 0; i < 14; i++) {
    const c = inMonth(d.getFullYear(), d.getMonth() + i);
    if (c && c > d) return dateKey(c);
  }
  d.setMonth(d.getMonth() + 1);
  return dateKey(d);
}

// Eerste keer volgens het schema, vandaag meegerekend.
function firstDue(rep) {
  const y = new Date(); y.setDate(y.getDate() - 1);
  return nextDue(rep, y);
}

function repeatLabel(rep) {
  if (!rep) return "";
  if (rep.freq === "week" || rep.freq === "2week") return `${FREQS[rep.freq].toLowerCase()} op ${DAGEN[rep.wd]}`;
  if (rep.freq === "month") {
    if (rep.nth) return `elke ${NTH[rep.nth]} ${DAGEN[rep.wd]} van de maand`;
    return rep.md === -1 ? "elke laatste dag van de maand" : `elke maand op de ${rep.md}e`;
  }
  if (rep.freq === "year") return `elk jaar op ${rep.md} ${MAANDEN[rep.mo]}`;
  if (rep.freq === "workday") return "elke werkdag";
  return FREQS[rep.freq].toLowerCase();
}
function dueLabel(key) {
  const d = parseKey(key);
  const diff = Math.round((d - parseKey(todayKey())) / 86400000);
  if (diff <= 0) return "vandaag";
  if (diff === 1) return "morgen";
  const MND = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  return `${DAG_KORT[d.getDay()]} ${d.getDate()} ${MND[d.getMonth()]}`;
}

// "morgen" / "op za 5 dec", voor in een zin
function whenText(key) {
  const l = dueLabel(key);
  return l === "morgen" || l === "vandaag" ? l : "op " + l;
}

const isSleeping = (q) => !!q.until;

function completeRecurring(q) {
  // kopie naar Voltooid, als geschiedenis
  const copy = { id: newId(), text: q.text, tag: q.tag, status: "done", doneAt: Date.now() };
  if (q.sub) copy.sub = q.sub.map((s) => ({ ...s }));
  insertQuest(copy);
  q.lastCopy = copy.id;
  q.until = nextDue(q.repeat);
  if (q.sub) q.sub.forEach((s) => { s.done = false; });   // stappen weer open voor de volgende keer
  saveQuests();
  let dirty = false;
  for (const it of daily) if (it.questId === q.id && !it.done) { it.done = true; dirty = true; }
  if (dirty) saveDaily();
}

// Vóór de geplande dag toch terughalen (en de kopie in Voltooid ongedaan maken
// als hij net is afgevinkt).
function wakeQuest(q, { dropCopy = false } = {}) {
  delete q.until;
  if (dropCopy && q.lastCopy) quests = quests.filter((x) => x.id !== q.lastCopy);
  delete q.lastCopy;
  saveQuests();
}

// Alles wat vandaag (of eerder) weer aan de beurt is: terug in Actief en op Vandaag.
function wakeRecurring() {
  const today = todayKey();
  const woke = [];
  for (const q of quests.slice()) {
    if (!q.until || q.until > today) continue;
    delete q.until;
    delete q.lastCopy;
    if (q.status !== "active") {
      quests.splice(quests.indexOf(q), 1);
      q.status = "active";
      insertQuest(q);
    }
    if (!isOnToday(q.id)) daily.push({ id: newId("d"), text: q.text, done: false, questId: q.id });
    woke.push(q);
  }
  if (woke.length) { saveQuests(); saveDaily(); }
  return woke;
}

function nextStatus(status) {
  return status === "open" ? "active" : status === "active" ? "done" : "active";
}

function doneMsg(id) {
  const q = byId(id);
  return q && q.until ? `Voltooid · komt ${whenText(q.until)} terug` : "Quest voltooid";
}

// Vooruit: Open -> Actief -> Voltooid. Een voltooide quest gaat terug naar Actief.
function advanceQuest(id) {
  const q = byId(id);
  if (!q || q.until) return;
  const next = nextStatus(q.status);
  const msg = next === "done" ? () => doneMsg(id) : q.status === "done" ? "Terug naar Actief" : "Naar Actief";
  undoable(msg, () => changeStatus(id, next));
  render();
  if (next === "done") celebrate();
}

function setStatusWithUndo(id, status) {
  const q = byId(id);
  if (!q || q.status === status) return;
  undoable(status === "done" ? () => doneMsg(id) : "Naar " + STATUS[status].label, () => changeStatus(id, status));
  render();
  if (status === "done") celebrate();
}

function deleteQuest(id) {
  const q = byId(id);
  if (!q) return;
  undoable("Quest verwijderd", () => {
    quests = quests.filter((x) => x.id !== id);
    // stond hij op Vandaag, dan blijft hij daar als gewone tekst staan
    for (const it of daily) {
      if (it.questId === id) { it.text = q.text; delete it.questId; delete it.prevStatus; }
    }
    saveQuests(); saveDaily();
  });
  render();
}

function editQuestText(id, raw) {
  const q = byId(id);
  const t = String(raw || "").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
  if (!q || !t || t === q.text) return;
  q.text = t;
  saveQuests();
}

function setQuestTag(id, tag) {
  const pos = quests.findIndex((x) => x.id === id);
  if (pos < 0) return;
  const q = quests[pos];
  tag = (tag || "").trim();
  if (tag === q.tag) return;
  quests.splice(pos, 1);
  q.tag = tag;
  // achteraan in het vak van de nieuwe questline, zodat hij er echt onder komt
  let at = -1;
  if (tag) quests.forEach((x, i) => { if (x.status === q.status && x.tag === tag) at = i; });
  if (at >= 0) quests.splice(at + 1, 0, q);
  else quests.splice(Math.min(pos, quests.length), 0, q);
  saveQuests();
}

function renameQuestline(oldName, newName) {
  if (!newName || newName === oldName) return;
  for (const q of quests) if (q.tag === oldName) q.tag = newName;
  if (sigils[oldName] != null) {
    if (sigils[newName] == null) sigils[newName] = sigils[oldName];
    delete sigils[oldName];
  }
  saveQuests(); saveSigils();
}

/* ---- Stappen (subtaken) ---- */
function addSubtask(qid, text) {
  const q = byId(qid);
  const t = String(text || "").trim().slice(0, TEXT_MAX);
  if (!q || !t) return;
  if (!Array.isArray(q.sub)) q.sub = [];
  q.sub.push({ id: newId("s"), text: t, done: false });
  saveQuests();
}
function toggleSubtask(qid, sid) {
  const s = byId(qid)?.sub?.find((x) => x.id === sid);
  if (!s) return;
  s.done = !s.done;
  saveQuests();
}
function editSubtask(qid, sid, text) {
  const q = byId(qid);
  const s = q?.sub?.find((x) => x.id === sid);
  if (!s) return;
  const t = String(text || "").trim().slice(0, TEXT_MAX);
  if (t) s.text = t;
  else q.sub = q.sub.filter((x) => x.id !== sid);
  if (!q.sub.length) delete q.sub;
  saveQuests();
}
function deleteSubtask(qid, sid) {
  const q = byId(qid);
  if (!q?.sub) return;
  q.sub = q.sub.filter((x) => x.id !== sid);
  if (!q.sub.length) delete q.sub;
  saveQuests();
}

/* ============================================================
   VANDAAG (dagelijks lijstje)
   ============================================================ */
// 's Ochtends zet je hier neer wat je die dag wilt doen, zelf getypt of
// gekozen uit je quests. Bij de eerste opening op een nieuwe dag verdwijnt
// wat af is; wat je niet afvinkte, schuift mee naar vandaag.

// Lokale datum, niet UTC: anders verspringt de dag midden in de nacht.
function todayKey() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

function rolloverDaily() {
  const d = todayKey();
  if (dailyDay === d) return false;
  daily = daily.filter((it) => !it.done);
  dailyDay = d;
  saveDaily();
  return true;
}

const isOnToday = (qid) => daily.some((it) => it.questId === qid);

function addDailyItem(raw) {
  const text = String(raw || "").trim().slice(0, TEXT_MAX);
  if (!text) return;
  rolloverDaily();
  daily.push({ id: newId("d"), text, done: false });
  saveDaily();
}

function addQuestToToday(qid) {
  const q = byId(qid);
  if (!q || isOnToday(qid)) return;
  rolloverDaily();
  daily.push({ id: newId("d"), text: q.text, done: q.status === "done", questId: qid });
  saveDaily();
}
function removeQuestFromToday(qid) {
  daily = daily.filter((it) => it.questId !== qid);
  saveDaily();
}

// Afvinken op Vandaag; hoort het bij een quest, dan wordt die ook voltooid.
function toggleDaily(id) {
  const it = daily.find((x) => x.id === id);
  if (!it) return;
  const snap = snapshot();
  const q = it.questId ? byId(it.questId) : null;
  it.done = !it.done;
  if (q) {
    if (it.done && q.status !== "done" && !q.until) { it.prevStatus = q.status; changeStatus(q.id, "done"); }
    else if (!it.done && q.until) wakeQuest(q, { dropCopy: true });        // herhalende quest toch niet gedaan
    else if (!it.done && q.status === "done") { const back = it.prevStatus || "active"; delete it.prevStatus; changeStatus(q.id, back); }
  }
  saveDaily();
  render();
  if (it.done) {
    celebrate();
    const msg = !q ? "Gedaan" : q.until ? `Gedaan · komt ${whenText(q.until)} terug` : "Gedaan, en de quest is voltooid";
    toast(msg, () => { restore(snap); toast("Hersteld"); });
  }
}

function deleteDaily(id) {
  undoable("Van Vandaag gehaald", () => {
    daily = daily.filter((x) => x.id !== id);
    saveDaily();
  });
  render();
}

function editDailyText(id, raw) {
  const it = daily.find((x) => x.id === id);
  const t = String(raw || "").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
  if (!it || !t) return;
  it.text = t;
  saveDaily();
}

const DAGEN = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni",
                 "juli", "augustus", "september", "oktober", "november", "december"];
function dailyDateLabel() {
  const d = new Date();
  return DAGEN[d.getDay()] + " " + d.getDate() + " " + MAANDEN[d.getMonth()];
}

/* ============================================================
   WEERGAVE
   ============================================================ */
const listEl = $("#list");
const dailyListEl = $("#dailyList");

function render() {
  renderQuests();
  renderDaily();
  const open = daily.filter((it) => !it.done).length;
  $("#dailyBadge").textContent = open ? String(open) : "";
}

function emptyEl(text) { return el("div", "empty", text); }

function renderQuests() {
  for (const s of STATUS_ORDER) $(`[data-count="${s}"]`).textContent = quests.filter((q) => q.status === s && !isSleeping(q)).length;
  $$(".tab").forEach((t) => {
    const on = !searchQuery && t.dataset.status === currentTab;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", String(on));
  });
  listEl.innerHTML = "";
  if (searchQuery) { renderSearch(); return; }

  let items = quests.filter((q) => q.status === currentTab && !isSleeping(q));
  const sleepers = quests.filter((q) => q.status === currentTab && isSleeping(q));
  if (!items.length) {
    listEl.append(emptyEl(currentTab === "done"
      ? "Nog geen voltooide quests.\nGa een avontuur aan!"
      : sleepers.length ? "Alles gedaan voor nu." : "Leeg. Voeg een nieuwe quest toe."));
  } else {
    // Actief en Open: jouw eigen volgorde. Voltooid: nieuwste bovenaan.
    if (currentTab === "done") items = items.slice().sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    appendGrouped(listEl, items, true);
  }
  if (sleepers.length) listEl.append(sleepersBox(sleepers));
}

// Herhalende quests die even "slapen": onderaan, inklapbaar, gesorteerd op datum.
function sleepersBox(sleepers) {
  const box = el("div", "sleepers" + (collapsed.has("\u0000sleep") ? " closed" : ""));
  const head = btn("sleep-head", null, () => toggleCollapsed("\u0000sleep"));
  head.append(el("span", "sleep-title", `🔁 Komt terug · ${sleepers.length}`), el("span", "chev", "▾"));
  head.setAttribute("aria-expanded", String(!collapsed.has("\u0000sleep")));
  box.append(head);
  if (!collapsed.has("\u0000sleep")) {
    for (const q of sleepers.slice().sort((a, b) => a.until.localeCompare(b.until))) {
      const r = btn("sleeper", null, () => openQuestSheet(q.id));
      r.append(el("span", "sleeper-text", q.text), el("span", "sleeper-when", dueLabel(q.until)));
      box.append(r);
    }
  }
  return box;
}

function toggleCollapsed(key) {
  if (collapsed.has(key)) collapsed.delete(key); else collapsed.add(key);
  lsSet(KEY.collapsed, JSON.stringify([...collapsed]));
  renderQuests();
}

function matchesSearch(q, s) {
  return q.text.toLowerCase().includes(s) ||
    (q.tag && q.tag.toLowerCase().includes(s)) ||
    (q.sub || []).some((x) => x.text.toLowerCase().includes(s));
}

// Zoeken kijkt in alle drie de lijsten tegelijk.
function renderSearch() {
  const s = searchQuery.toLowerCase();
  let found = 0;
  for (const status of ["active", "open", "done"]) {
    let items = quests.filter((q) => q.status === status && matchesSearch(q, s));
    if (!items.length) continue;
    found += items.length;
    if (status === "done") items.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    listEl.append(el("div", "search-head", `${STATUS[status].icon} ${STATUS[status].label} · ${items.length}`));
    appendGrouped(listEl, items);
  }
  if (!found) listEl.append(emptyEl("Niets gevonden."));
}

// Opeenvolgende quests met dezelfde questline komen samen in één vak.
// Een vak kun je inklappen (niet in de zoekresultaten).
function appendGrouped(parent, items, collapsible = false) {
  let i = 0;
  while (i < items.length) {
    const tag = items[i].tag;
    if (!tag) { parent.append(questRow(items[i++])); continue; }
    const members = [];
    while (i < items.length && items[i].tag === tag) members.push(items[i++]);
    const closed = collapsible && collapsed.has(tag);
    const group = el("div", "ql-group" + (closed ? " closed" : ""));
    group.dataset.tag = tag;
    group.append(questlineHeader(tag, members.length, collapsible, closed));
    if (!closed) for (const q of members) group.append(questRow(q));
    parent.append(group);
  }
}

function questlineHeader(tag, n, collapsible, closed) {
  const h = el("div", "card ql-header");
  h.dataset.kind = "qlhead";
  h.dataset.tag = tag;
  h.tabIndex = 0;
  h.setAttribute("role", "button");
  h.setAttribute("aria-label", "Questline " + tag);
  const sig = sigilFor(tag);
  if (sig) h.append(el("span", "ql-emoji", sig));
  h.append(el("span", "ql-name", tag));
  h.append(el("span", "ql-count", String(n)));
  if (collapsible) {
    const c = btn("ql-fold", "▾", () => toggleCollapsed(tag), closed ? "Uitklappen" : "Inklappen");
    c.setAttribute("aria-expanded", String(!closed));
    h.append(c);
  }
  return h;
}

// Achtergrond die zichtbaar wordt bij vegen: links de "vooruit"-actie,
// rechts verwijderen.
function swipeBg(rightLabel, leftLabel) {
  const bg = el("div", "row-bg");
  bg.setAttribute("aria-hidden", "true");
  const r = btn("act act-right", rightLabel);
  r.dataset.swipe = "right";
  r.tabIndex = -1;
  const l = btn("act act-left", leftLabel);
  l.dataset.swipe = "left";
  l.tabIndex = -1;
  bg.append(r, l);
  return bg;
}

function forwardLabel(status) {
  return status === "open" ? "⚔ Actief" : status === "active" ? "✓ Voltooid" : "↺ Terug";
}

function questRow(q) {
  const row = el("div", "row");
  row.dataset.kind = "quest";
  row.dataset.id = q.id;
  row.append(swipeBg(forwardLabel(q.status), "🗑 Verwijder"));

  const card = el("div", "card quest" + (q.status === "done" ? " done" : ""));
  card.dataset.kind = "quest";
  card.dataset.id = q.id;

  const body = el("div", "body");
  const text = el("div", "text", q.text);
  text.tabIndex = 0;
  text.setAttribute("role", "button");
  body.append(text);

  const subs = q.sub || [];
  const meta = [];
  if (searchQuery && q.tag) meta.push((sigilFor(q.tag) || "🏳") + " " + q.tag);
  if (subs.length) meta.push(`◔ ${subs.filter((s) => s.done).length}/${subs.length}`);
  if (q.repeat) meta.push("🔁 " + (q.until ? `komt ${whenText(q.until)} terug` : repeatLabel(q.repeat)));
  if (q.status !== "done" && !q.until && isOnToday(q.id)) meta.push("☀ vandaag");
  if (meta.length) body.append(el("div", "meta", meta.join("   ·   ")));

  // Stappen kun je direct op de kaart afvinken (niet bij voltooide quests).
  if (subs.length && q.status !== "done") {
    const box = el("div", "subs");
    for (const s of subs) {
      const b = btn("sub" + (s.done ? " done" : ""), null, () => {
        toggleSubtask(q.id, s.id);
        render();
      }, s.done ? "Stap ongedaan maken" : "Stap afvinken");
      b.append(el("span", "sub-check", s.done ? "☑" : "▢"), el("span", "sub-text", s.text));
      box.append(b);
    }
    body.append(box);
  }
  card.append(body);

  if (q.status !== "done") {
    const actions = el("div", "actions");
    const label = q.status === "active" ? "Voltooid" : "Naar Actief";
    actions.append(btn("q-btn fwd", q.status === "active" ? "✓" : "▶", () => animateOut(row, () => advanceQuest(q.id)), label));
    card.append(actions);
  }
  row.append(card);
  return row;
}

/* ---- Vandaag ---- */
function renderDaily() {
  rolloverDaily();
  const af = daily.filter((it) => it.done).length;
  $("#dailyDate").textContent = dailyDateLabel() + (daily.length ? "  ·  " + af + "/" + daily.length : "");
  $("#pickBtn").classList.toggle("hidden", !quests.some((q) => q.status !== "done"));
  dailyListEl.innerHTML = "";
  if (!daily.length) {
    dailyListEl.append(emptyEl("Nog niets voor vandaag.\n\nZet hier 's ochtends neer\nwat je vandaag wilt doen,\nof kies iets uit je quests."));
    return;
  }
  for (const it of daily) dailyListEl.append(dailyRow(it));
}

function dailyRow(it) {
  const q = it.questId ? byId(it.questId) : null;
  const row = el("div", "row");
  row.dataset.kind = "daily";
  row.dataset.id = it.id;
  row.append(swipeBg(it.done ? "↺ Niet gedaan" : "✓ Gedaan", "🗑 Weg"));

  const card = el("div", "card quest" + (it.done ? " done" : ""));
  card.dataset.kind = "daily";
  card.dataset.id = it.id;
  const body = el("div", "body");
  const text = el("div", "text", q ? q.text : it.text);
  text.tabIndex = 0;
  text.setAttribute("role", "button");
  body.append(text);
  if (q) body.append(el("div", "meta", q.tag ? (sigilFor(q.tag) || "🏳") + " " + q.tag : "⚔ quest"));
  card.append(body);

  const actions = el("div", "actions");
  actions.append(btn("q-btn fwd", it.done ? "↺" : "✓", () => toggleDaily(it.id), it.done ? "Toch niet gedaan" : "Gedaan"));
  card.append(actions);
  row.append(card);
  return row;
}

/* ---- Even oplichten na toevoegen ---- */
function flash(id) {
  const r = $(`.row[data-id="${CSS.escape(id)}"]`);
  if (!r) return;
  r.classList.add("flash");
  r.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  setTimeout(() => r.classList.remove("flash"), 900);
}

// Rij netjes laten inklappen voordat hij uit de lijst verdwijnt.
function animateOut(row, then) {
  if (reduceMotion || searchQuery || !row?.isConnected) { then(); return; }
  row.style.height = row.offsetHeight + "px";
  void row.offsetHeight;
  row.classList.add("collapsing");
  row.style.height = "0px";
  setTimeout(then, 170);
}

/* ============================================================
   GEBAREN: tikken, vegen en vasthouden-en-slepen
   ============================================================ */
// Werkt met pointer events (muis én vinger). De kaarten hebben
// touch-action: pan-y, dus verticaal scrollt de browser gewoon zelf. Pas bij
// vegen of slepen houden we het scrollen tegen.
const LONGPRESS_MS = 380;
const SLOP = 9;              // zoveel px mag je vinger trillen voor het "bewegen" is
const OPEN_W = 108;          // breedte van de knop die je half open kunt vegen
const FULL = 0.5;            // voorbij de helft van de breedte = meteen uitvoeren

let g = null;                // het gebaar dat nu loopt
let openRow = null;          // rij die half opengeveegd staat
let suppressClickUntil = 0;

document.addEventListener("pointerdown", onPointerDown);
// De klik die na vegen/slepen nog volgt, mag niets meer openen.
document.addEventListener("click", (e) => {
  if (performance.now() < suppressClickUntil) { e.preventDefault(); e.stopPropagation(); }
}, true);
// Tijdens vegen of slepen mag de pagina niet scrollen (vooral iOS).
document.addEventListener("touchmove", (e) => {
  if (g && (g.mode === "drag" || g.mode === "swipe")) e.preventDefault();
}, { passive: false });
document.addEventListener("contextmenu", (e) => { if (e.target.closest(".card")) e.preventDefault(); });

function onPointerDown(e) {
  if (g) return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  if (openRow && !openRow.contains(e.target)) closeSwipe(openRow);
  const card = e.target.closest(".card");
  if (!card || !card.closest("#list, #dailyList")) return;
  g = {
    card, row: card.closest(".row"), pid: e.pointerId,
    sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY,
    mode: "pending",
  };
  g.timer = setTimeout(beginDrag, LONGPRESS_MS);
  card.classList.add("pressed");
  window.addEventListener("pointermove", onPointerMove, { passive: false });
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
}

function onPointerMove(e) {
  if (!g || e.pointerId !== g.pid) return;
  g.x = e.clientX; g.y = e.clientY;
  const dx = g.x - g.sx, dy = g.y - g.sy;
  if (g.mode === "pending") {
    if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
    clearTimeout(g.timer);
    g.card.classList.remove("pressed");
    if (g.row && Math.abs(dx) > Math.abs(dy)) beginSwipe();
    else { g.mode = "scroll"; return; }      // gewoon scrollen
  }
  if (g.mode === "swipe") { e.preventDefault(); moveSwipe(dx); }
  else if (g.mode === "drag") { e.preventDefault(); moveDrag(); }
}

function onPointerUp(e) {
  if (!g || e.pointerId !== g.pid) return;
  const mode = g.mode;
  if (mode === "swipe") endSwipe();
  else if (mode === "drag") endDrag();
  if (mode !== "pending") suppressClickUntil = performance.now() + 350;
  finishGesture();
}

function onPointerCancel(e) {
  if (!g || e.pointerId !== g.pid) return;
  if (g.mode === "swipe") setSwipe(g.row, null);
  else if (g.mode === "drag") cancelDrag();
  finishGesture();
}

function finishGesture() {
  clearTimeout(g.timer);
  g.card.classList.remove("pressed");
  window.removeEventListener("pointermove", onPointerMove);
  window.removeEventListener("pointerup", onPointerUp);
  window.removeEventListener("pointercancel", onPointerCancel);
  g = null;
}

/* ---- Vegen ---- */
function beginSwipe() {
  g.mode = "swipe";
  if (openRow && openRow !== g.row) closeSwipe(openRow);
  g.w = g.row.offsetWidth;
  g.base = g.row.classList.contains("open-left") ? -OPEN_W : g.row.classList.contains("open-right") ? OPEN_W : 0;
  g.cur = g.base;
  g.armed = 0;
  g.row.classList.add("swiping");
}

function moveSwipe(dx) {
  const x = g.base + dx;
  g.cur = x;
  g.card.style.transform = `translateX(${x}px)`;
  g.row.classList.toggle("dir-left", x < 0);
  g.row.classList.toggle("dir-right", x > 0);
  const armed = x <= -g.w * FULL ? -1 : x >= g.w * FULL ? 1 : 0;
  if (armed !== g.armed) {
    g.armed = armed;
    g.row.classList.toggle("armed", armed !== 0);
    if (armed) haptic();
  }
}

function endSwipe() {
  const { row, w } = g;
  const x = g.cur;
  row.classList.remove("swiping", "armed");
  if (x <= -w * FULL) runSwipe(row, "left");
  else if (x >= w * FULL) runSwipe(row, "right");
  else if (x < -OPEN_W / 2) setSwipe(row, "left");
  else if (x > OPEN_W / 2) setSwipe(row, "right");
  else setSwipe(row, null);
}

function setSwipe(row, side) {
  if (!row) return;
  const card = $(".card", row);
  row.classList.remove("open-left", "open-right", "swiping", "armed");
  if (side) {
    row.classList.add("open-" + side);
    row.classList.toggle("dir-left", side === "left");
    row.classList.toggle("dir-right", side === "right");
    card.style.transform = `translateX(${side === "left" ? -OPEN_W : OPEN_W}px)`;
    openRow = row;
  } else {
    card.style.transform = "";
    if (openRow === row) openRow = null;
    setTimeout(() => {
      if (!row.matches(".open-left, .open-right, .swiping")) row.classList.remove("dir-left", "dir-right");
    }, 260);
  }
}
const closeSwipe = (row) => setSwipe(row, null);

// Helemaal doorgeveegd: kaart schuift uit beeld, rij klapt in, actie uitvoeren.
function runSwipe(row, side) {
  const card = $(".card", row);
  if (openRow === row) openRow = null;
  card.style.transform = `translateX(${side === "left" ? -row.offsetWidth : row.offsetWidth}px)`;
  setTimeout(() => {
    // in de zoeklijst of bij afvinken op Vandaag blijft de rij gewoon staan
    const stays = row.dataset.kind === "daily" ? side === "right" : searchQuery && side === "right";
    if (stays) rowAction(row, side);
    else animateOut(row, () => rowAction(row, side));
  }, reduceMotion ? 0 : 160);
}

function rowAction(row, side) {
  const id = row.dataset.id;
  if (row.dataset.kind === "quest") {
    if (side === "left") deleteQuest(id); else advanceQuest(id);
  } else if (row.dataset.kind === "daily") {
    if (side === "left") deleteDaily(id); else toggleDaily(id);
  }
}

/* ---- Vasthouden en slepen ---- */
// Wat verschuift er, en tussen welke buren? Een quest in een questline blijft
// binnen zijn questline; een questline-kop sleept het hele vak mee; een losse
// quest schuift tussen de vakken door.
function dragSpec(card) {
  const kind = card.dataset.kind;
  if (kind === "daily") {
    const row = card.closest(".row");
    return { kind: "daily", el: row, sibs: $$(":scope > .row", dailyListEl) };
  }
  if (searchQuery || currentTab === "done") return null;
  // alleen quests en questline-vakken, niet het blokje "Komt terug"
  const blocks = () => $$(":scope > .row, :scope > .ql-group", listEl);
  if (kind === "qlhead") {
    return { kind: "blocks", el: card.closest(".ql-group"), sibs: blocks() };
  }
  const row = card.closest(".row");
  const group = row.parentElement.closest(".ql-group");
  if (group) return { kind: "quests", el: row, sibs: $$(":scope > .row", group), group };
  return { kind: "blocks", el: row, sibs: blocks() };
}

function beginDrag() {
  if (!g || g.mode !== "pending") return;
  const spec = dragSpec(g.card);
  if (!spec || spec.sibs.length < 2) return;     // niets te verslepen: gewoon een tik
  g.mode = "drag";
  g.card.classList.remove("pressed");
  if (openRow) closeSwipe(openRow);
  haptic();
  const sy = window.scrollY;
  g.spec = spec;
  g.from = g.to = spec.sibs.indexOf(spec.el);
  g.rects = spec.sibs.map((s) => { const r = s.getBoundingClientRect(); return { top: r.top + sy, h: r.height }; });
  g.shift = g.rects[g.from].h + (parseFloat(getComputedStyle(spec.el).marginBottom) || 0);
  g.startY = g.sy + sy;
  // Het midden van wat je sleept mag van de bovenkant van de eerste buur tot
  // de onderkant van de laatste: zo kun je altijd helemaal boven of onder
  // komen, ook als je een groot questline-vak langs een kleine quest sleept.
  const last = g.rects[g.rects.length - 1];
  const mid0 = g.rects[g.from].top + g.rects[g.from].h / 2;
  g.minDy = g.rects[0].top - mid0;
  g.maxDy = last.top + last.h - mid0;
  spec.el.classList.add("lifted");
  spec.sibs.forEach((s) => { if (s !== spec.el) s.classList.add("shifting"); });
  if (spec.group) spec.group.classList.add("drag-inside");
  document.body.classList.add("dragging");
  g.raf = requestAnimationFrame(autoScroll);
}

function moveDrag() {
  const { rects, from, spec } = g;
  const dy = clamp(g.y + window.scrollY - g.startY, g.minDy, g.maxDy);
  spec.el.style.setProperty("--dy", dy + "px");
  const mid = rects[from].top + rects[from].h / 2 + dy;
  let to = from;
  for (let j = from + 1; j < rects.length; j++) if (mid > rects[j].top + rects[j].h / 2) to = j;
  for (let j = from - 1; j >= 0; j--) if (mid < rects[j].top + rects[j].h / 2) to = j;
  if (to === g.to) return;
  g.to = to;
  spec.sibs.forEach((s, j) => {
    if (j === from) return;
    let t = 0;
    if (from < to && j > from && j <= to) t = -g.shift;
    else if (from > to && j >= to && j < from) t = g.shift;
    s.style.transform = t ? `translateY(${t}px)` : "";
  });
}

// Bij de rand van het scherm scrolt de lijst vanzelf mee.
function autoScroll() {
  if (!g || g.mode !== "drag") return;
  const topZone = 90;
  const bottom = $("#bottomnav").getBoundingClientRect().top - 70;
  let v = 0;
  if (g.y < topZone) v = -Math.ceil((topZone - g.y) / 5);
  else if (g.y > bottom) v = Math.ceil((g.y - bottom) / 5);
  if (v) {
    const before = window.scrollY;
    window.scrollBy(0, clamp(v, -16, 16));
    if (window.scrollY !== before) moveDrag();
  }
  g.raf = requestAnimationFrame(autoScroll);
}

function endDrag() {
  cancelAnimationFrame(g.raf);
  const { spec, from, to, rects } = g;
  let finalDy = 0;
  if (to > from) finalDy = rects[to].top + rects[to].h - rects[from].h - rects[from].top;
  else if (to < from) finalDy = rects[to].top - rects[from].top;
  spec.el.classList.add("settling");
  spec.el.style.setProperty("--dy", finalDy + "px");
  setTimeout(() => {
    document.body.classList.remove("dragging");
    if (to !== from) applyReorder(spec, from, to);
    render();
  }, reduceMotion ? 0 : 170);
}

function cancelDrag() {
  cancelAnimationFrame(g.raf);
  document.body.classList.remove("dragging");
  render();
}

// De nieuwe volgorde op het scherm terugschrijven naar de gegevens.
function applyReorder(spec, from, to) {
  if (spec.kind === "daily") {
    const [it] = daily.splice(from, 1);
    daily.splice(to, 0, it);
    saveDaily();
    return;
  }
  // Elk buur-element staat voor één of meer quests: een rij voor één quest,
  // een vak voor de hele questline.
  // (uit de gegevens, niet van het scherm: een ingeklapt vak toont zijn quests niet)
  const lists = spec.sibs.map((s) =>
    s.classList.contains("ql-group")
      ? quests.filter((q) => q.status === currentTab && !isSleeping(q) && q.tag === s.dataset.tag).map((q) => q.id)
      : [s.dataset.id]);
  const before = lists.flat();
  const [moved] = lists.splice(from, 1);
  lists.splice(to, 0, moved);
  const after = lists.flat();
  const map = new Map(quests.map((q) => [q.id, q]));
  const pos = before.map((id) => quests.findIndex((q) => q.id === id)).sort((a, b) => a - b);
  if (pos.some((p) => p < 0)) return;
  pos.forEach((p, k) => { quests[p] = map.get(after[k]); });
  saveQuests();
}

/* ---- Trillen (Android) of een tikje (iPhone, iOS 18+) ---- */
let hapticLabel = null;
function haptic() {
  try {
    if (navigator.vibrate) { navigator.vibrate(12); return; }
    // iOS kent geen trilfunctie, maar geeft wel een tikje als je een
    // schakelaar-vinkje omzet. Dat doen we onzichtbaar.
    if (!hapticLabel) {
      hapticLabel = document.createElement("label");
      hapticLabel.setAttribute("aria-hidden", "true");
      hapticLabel.style.display = "none";
      const inp = document.createElement("input");
      inp.type = "checkbox";
      inp.setAttribute("switch", "");
      hapticLabel.append(inp);
      document.head.append(hapticLabel);
    }
    hapticLabel.click();
  } catch (e) { /* geen tikje, geen probleem */ }
}

/* ---- Tikken op een kaart ---- */
function onListClick(e) {
  const swipeBtn = e.target.closest("[data-swipe]");
  if (swipeBtn) {
    const row = swipeBtn.closest(".row");
    runSwipe(row, swipeBtn.dataset.swipe);
    return;
  }
  if (e.target.closest("button")) return;
  const row = e.target.closest(".row");
  if (row && row.matches(".open-left, .open-right")) { closeSwipe(row); return; }
  const card = e.target.closest(".card");
  if (card) openCard(card);
}
function openCard(card) {
  const kind = card.dataset.kind;
  if (kind === "quest") openQuestSheet(card.dataset.id);
  else if (kind === "qlhead") openQuestlineSheet(card.dataset.tag);
  else if (kind === "daily") openDailySheet(card.dataset.id);
}
listEl.addEventListener("click", onListClick);
dailyListEl.addEventListener("click", onListClick);
// Toetsenbord: Enter of spatie op een kaart opent hem ook.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (!$("#sheet").classList.contains("hidden")) closeSheet(); else if (searchQuery) closeSearch(); return; }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".card .text, .card.ql-header")) {
    e.preventDefault();
    openCard(e.target.closest(".card"));
  }
});

/* ============================================================
   PANEEL (van onderen inschuivend)
   ============================================================ */
const sheetEl = $("#sheet");
const sheetBody = $("#sheetBody");
let sheetBuild = null;
let lastFocus = null;

function openSheet(build) {
  if (openRow) closeSwipe(openRow);
  sheetBuild = build;
  sheetBody.innerHTML = "";
  build(sheetBody);
  sheetBody.scrollTop = 0;
  const wasHidden = sheetEl.classList.contains("hidden");
  sheetEl.classList.remove("hidden");
  sheetEl.setAttribute("aria-hidden", "false");
  document.documentElement.classList.add("locked");
  if (wasHidden) {
    lastFocus = document.activeElement;
    requestAnimationFrame(() => requestAnimationFrame(() => sheetEl.classList.add("open")));
    $("#sheetPanel").focus({ preventScroll: true });
  }
}

// Paneel opnieuw opbouwen na een wijziging, met behoud van scrollpositie.
function refreshSheet(focusSel) {
  if (!sheetBuild || sheetEl.classList.contains("hidden")) return;
  const top = sheetBody.scrollTop;
  sheetBody.innerHTML = "";
  sheetBuild(sheetBody);
  sheetBody.scrollTop = top;
  if (focusSel) $(focusSel, sheetBody)?.focus({ preventScroll: true });
}

function closeSheet() {
  if (sheetEl.classList.contains("hidden")) return;
  // eerst de focus weg, zodat een half bewerkt veld nog wordt opgeslagen
  if (sheetEl.contains(document.activeElement)) document.activeElement.blur();
  sheetEl.classList.remove("open");
  sheetEl.setAttribute("aria-hidden", "true");
  document.documentElement.classList.remove("locked");
  sheetBuild = null;
  setTimeout(() => {
    if (!sheetEl.classList.contains("open")) { sheetEl.classList.add("hidden"); sheetBody.innerHTML = ""; }
  }, reduceMotion ? 0 : 240);
  render();
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
}

$("#sheetBackdrop").addEventListener("click", closeSheet);

// Paneel naar beneden vegen om te sluiten (aan het greepje of de titel).
(function sheetDragToClose() {
  const panel = $("#sheetPanel");
  let start = null, dy = 0;
  panel.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#sheetGrab, .sh-title")) return;
    start = e.clientY; dy = 0;
    panel.classList.add("dragging");
    try { panel.setPointerCapture(e.pointerId); } catch (err) { /* geen probleem */ }
  });
  panel.addEventListener("pointermove", (e) => {
    if (start == null) return;
    dy = Math.max(0, e.clientY - start);
    panel.style.transform = `translate(-50%, ${dy}px)`;
  });
  const end = () => {
    if (start == null) return;
    start = null;
    panel.classList.remove("dragging");
    panel.style.transform = "";
    if (dy > 90) closeSheet();
  };
  panel.addEventListener("pointerup", end);
  panel.addEventListener("pointercancel", end);
})();

// Toetsenbord op de iPhone: paneel boven het toetsenbord houden.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const upd = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty("--kb", kb + "px");
    document.documentElement.style.setProperty("--vvh", vv.height + "px");
  };
  vv.addEventListener("resize", upd);
  vv.addEventListener("scroll", upd);
  upd();
}

/* ---- Bouwstenen voor panelen ---- */
function shTitle(text) { return el("h2", "sh-title", text); }
function shLabel(text, extra) {
  const l = el("div", "sh-label", text);
  if (extra) l.append(el("span", "sh-extra", extra));
  return l;
}
// Tekstvak dat meegroeit; Enter = klaar (quests zijn één regel).
function growArea(value, placeholder, onCommit) {
  const ta = el("textarea", "field sh-text");
  ta.value = value;
  ta.rows = 1;
  ta.maxLength = TEXT_MAX;
  ta.placeholder = placeholder;
  ta.enterKeyHint = "done";
  ta.spellcheck = true;
  const grow = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ta.blur(); } });
  ta.addEventListener("change", () => onCommit(ta.value));
  requestAnimationFrame(grow);
  return ta;
}
// Invoerveld met +-knop.
function addForm(placeholder, onAdd, cls = "") {
  const f = el("form", "sh-add " + cls);
  f.autocomplete = "off";
  const inp = el("input", "field");
  inp.placeholder = placeholder;
  inp.maxLength = TEXT_MAX;
  inp.enterKeyHint = "done";
  const b = el("button", "pixel-btn add", "+");
  b.type = "submit";
  b.setAttribute("aria-label", "Toevoegen");
  f.addEventListener("submit", (e) => {
    e.preventDefault();
    if (inp.value.trim()) { onAdd(inp.value); inp.value = ""; }
  });
  f.append(inp, b);
  return f;
}

/* ---- Paneel: één quest ---- */
function openQuestSheet(id) {
  let newLine = false;     // wordt er net een nieuwe questline getypt?
  openSheet(function build(root) {
    const q = byId(id);
    if (!q) { closeSheet(); return; }

    root.append(shTitle((q.tag ? (sigilFor(q.tag) || "🏳") + " " + q.tag : "Quest")));
    // Bij tekstvelden het paneel níet opnieuw opbouwen: de 'change' komt
    // vaak doordat je net een knop aantikt, en die tik mag niet verloren gaan.
    root.append(growArea(q.text, "Wat moet er gebeuren?", (v) => editQuestText(id, v)));

    // Herhalende quest die al gedaan is en "slaapt"
    if (q.until) {
      const sb = el("div", "sleep-note");
      const u = parseKey(q.until);
      sb.append(el("span", null, `🔁 Gedaan. Komt ${DAGEN[u.getDay()]} ${u.getDate()} ${MAANDEN[u.getMonth()]} terug.`));
      sb.append(btn("pixel-btn small", "Nu terughalen", () => {
        wakeQuest(q);
        refreshSheet();
        render();
        toast("Terug in Actief");
      }));
      root.append(sb);
    }

    // Status
    root.append(shLabel("Status"));
    const seg = el("div", "seg");
    for (const s of STATUS_ORDER) {
      const b = btn("seg-btn" + (q.status === s ? " sel" : ""), `${STATUS[s].icon} ${STATUS[s].label}`, () => {
        if (q.status === s) return;
        if (s === "done") { closeSheet(); setStatusWithUndo(id, s); }
        else { setStatusWithUndo(id, s); refreshSheet(); }
      });
      b.setAttribute("aria-pressed", String(q.status === s));
      seg.append(b);
    }
    root.append(seg);

    // Questline
    root.append(shLabel("Questline"));
    const chips = el("div", "chips");
    const chip = (label, tag) => {
      const c = btn("chip" + (q.tag === tag ? " sel" : ""), label, () => { setQuestTag(id, tag); newLine = false; refreshSheet(); });
      c.setAttribute("aria-pressed", String(q.tag === tag));
      return c;
    };
    chips.append(chip("— los —", ""));
    for (const t of getQuestlines()) chips.append(chip((sigilFor(t) ? sigilFor(t) + " " : "") + t, t));
    if (!newLine) chips.append(btn("chip new", "+ nieuw", () => { newLine = true; refreshSheet(".sh-newline input"); }));
    root.append(chips);
    if (newLine) {
      root.append(addForm("Naam van de nieuwe questline", (v) => {
        const name = cleanTag(v);
        if (!name) return;
        setQuestTag(id, getQuestlines().find((t) => t.toLowerCase() === name.toLowerCase()) || name);
        newLine = false;
        refreshSheet();
      }, "sh-newline"));
    }

    // Stappen
    const subs = q.sub || [];
    root.append(shLabel("Stappen", subs.length ? `${subs.filter((s) => s.done).length}/${subs.length}` : ""));
    const box = el("div", "steps");
    for (const s of subs) {
      const r = el("div", "step" + (s.done ? " done" : ""));
      r.append(btn("step-check", s.done ? "☑" : "▢", () => { toggleSubtask(id, s.id); refreshSheet(); }, s.done ? "Ongedaan maken" : "Afvinken"));
      const inp = el("input", "field step-text");
      inp.value = s.text;
      inp.maxLength = TEXT_MAX;
      inp.setAttribute("aria-label", "Stap");
      inp.addEventListener("change", () => {
        editSubtask(id, s.id, inp.value);
        if (!inp.value.trim()) setTimeout(() => refreshSheet(), 300);   // leeg = stap weg
      });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); inp.blur(); } });
      r.append(inp, btn("step-del", "✕", () => { deleteSubtask(id, s.id); refreshSheet(); }, "Stap verwijderen"));
      box.append(r);
    }
    root.append(box);
    root.append(addForm("Stap toevoegen...", (v) => { addSubtask(id, v); refreshSheet(".sh-step-add input"); }, "sh-step-add"));

    // Herhalen
    if (q.status !== "done") {
      repeatPicker(root, q.repeat, (r) => {
        if (r) q.repeat = sanitizeRepeat(r);
        else { delete q.repeat; if (q.until) wakeQuest(q); }
        saveQuests();
        refreshSheet();
      }, !q.until);
    }

    // Vandaag
    if (q.status !== "done" && !q.until) {
      const on = isOnToday(id);
      root.append(btn("pixel-btn wide" + (on ? " on" : ""), on ? "☀ Staat op Vandaag  ·  eraf halen" : "☀ Op Vandaag zetten", () => {
        if (on) removeQuestFromToday(id); else addQuestToToday(id);
        refreshSheet();
        toast(on ? "Van Vandaag gehaald" : "Op Vandaag gezet");
      }));
    }

    const foot = el("div", "sh-foot");
    foot.append(
      btn("pixel-btn danger", "🗑 Verwijderen", () => { closeSheet(); deleteQuest(id); }),
      btn("pixel-btn", "Klaar", closeSheet),
    );
    root.append(foot);
  });
}

/* ---- Herhalen kiezen (gedeeld door nieuw en bewerken) ---- */
function repeatPicker(root, rep, onChange, showHint = true) {
  root.append(shLabel("Herhalen"));
  const rc = el("div", "chips");
  const freqChip = (label, freq) => {
    const on = (rep ? rep.freq : "") === freq;
    const c = btn("chip" + (on ? " sel" : ""), label, () => onChange(freq ? { ...(rep || {}), freq } : null));
    c.setAttribute("aria-pressed", String(on));
    return c;
  };
  rc.append(freqChip("Nee", ""));
  for (const f of Object.keys(FREQS)) rc.append(freqChip(FREQS[f], f));
  root.append(rc);
  // rij met keuzeknopjes; opts = [[label, waarde, uitleg?]]
  const chipRow = (cls, opts, cur, set) => {
    const r = el("div", "chips sub-chips " + cls);
    for (const [label, val, title] of opts) {
      const c = btn("chip" + (cur === val ? " sel" : ""), label, () => set(val), title);
      c.setAttribute("aria-pressed", String(cur === val));
      r.append(c);
    }
    root.append(r);
  };
  const weekdays = (cur, set) =>
    chipRow("days", [1, 2, 3, 4, 5, 6, 0].map((wd) => [DAG_KORT[wd], wd, DAGEN[wd]]), cur, set);
  // keuzelijst (native kiezer op de iPhone)
  const select = (label, opts, cur, set) => {
    const s = el("select", "field");
    s.setAttribute("aria-label", label);
    for (const [text, val] of opts) { const o = el("option", null, text); o.value = val; if (val === cur) o.selected = true; s.append(o); }
    s.addEventListener("change", () => set(Number(s.value)));
    return s;
  };

  if (rep && (rep.freq === "week" || rep.freq === "2week")) weekdays(rep.wd, (wd) => onChange({ ...rep, wd }));

  if (rep && rep.freq === "month") {
    const byWeekday = !!rep.nth;
    chipRow("mode", [["Op datum", false], ["Op weekdag", true]], byWeekday, (v) => {
      if (v) onChange({ freq: "month", nth: rep.nth || -1, wd: rep.wd ?? new Date().getDay() });
      else onChange({ freq: "month", md: rep.md || new Date().getDate() });
    });
    if (byWeekday) {
      chipRow("nth", [1, 2, 3, 4, -1].map((n) => [NTH[n], n]), rep.nth, (nth) => onChange({ ...rep, nth }));
      weekdays(rep.wd, (wd) => onChange({ ...rep, wd }));
    } else {
      const row = el("div", "sh-add");
      const days = [];
      for (let d = 1; d <= 31; d++) days.push([`op de ${d}e`, d]);
      days.push(["op de laatste dag", -1]);
      row.append(select("Dag van de maand", days, rep.md, (md) => onChange({ ...rep, md })));
      root.append(row);
    }
  }

  if (rep && rep.freq === "year") {
    const row = el("div", "sh-add");
    const days = [];
    for (let d = 1; d <= 31; d++) days.push([String(d), d]);
    row.append(
      select("Dag", days, rep.md, (md) => onChange({ ...rep, md })),
      select("Maand", MAANDEN.map((m, i) => [m, i]), rep.mo, (mo) => onChange({ ...rep, mo })),
    );
    root.append(row);
  }

  if (rep && showHint) {
    const lbl = repeatLabel(rep);
    root.append(el("p", "sh-hint",
      `${lbl.charAt(0).toUpperCase() + lbl.slice(1)}. Na afvinken komt hij ${whenText(nextDue(rep))} terug en staat hij dan meteen op Vandaag.`));
  }
}

/* ---- Paneel: nieuwe quest ---- */
// De "+" bovenin opent dit invulschermpje. tag: vooraf gekozen questline.
function openNewQuestSheet({ tag = "" } = {}) {
  const draft = {
    text: "", tag,
    status: currentTab === "done" ? "open" : currentTab,
    repeat: null, startNow: null, today: false, newLine: false,
  };
  const submit = () => {
    let text = draft.text.replace(/\s+/g, " ").trim();
    let qtag = draft.tag;
    if (!qtag) { const p = parseTag(text); qtag = p.tag; text = p.text; }   // "Tuin: heg" mag nog steeds
    if (!text) { $(".sh-text", sheetBody)?.focus(); return; }
    const q = { id: newId(), text: text.slice(0, TEXT_MAX), tag: qtag, status: draft.status };
    if (draft.repeat) {
      q.repeat = sanitizeRepeat(draft.repeat);
      const first = firstDue(q.repeat);
      if (!draft.startNow && first !== todayKey()) { q.status = "active"; q.until = first; }   // slaapt tot de eerste keer
    }
    insertQuest(q);
    saveQuests();
    if (draft.today && !q.until) addQuestToToday(q.id);
    if (q.until) toast(`Ingepland · voor het eerst ${whenText(q.until)}`);
    closeSheet();
    if (searchQuery) closeSearch();
    currentTab = q.status;
    if (q.tag && collapsed.has(q.tag)) toggleCollapsed(q.tag);   // laat hem ook zien
    render();
    flash(q.id);
    maybeShowGestureTip();
  };

  openSheet(function build(root) {
    root.append(shTitle("Nieuwe quest"));
    const ta = growArea(draft.text, "Wat moet er gebeuren?", () => {});
    ta.addEventListener("input", () => { draft.text = ta.value; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
    root.append(ta);

    // Questline
    root.append(shLabel("Questline"));
    const chips = el("div", "chips");
    const pick = (label, t) => {
      const c = btn("chip" + (draft.tag === t ? " sel" : ""), label, () => { draft.tag = t; draft.newLine = false; refreshSheet(); });
      c.setAttribute("aria-pressed", String(draft.tag === t));
      return c;
    };
    chips.append(pick("— los —", ""));
    const lines = getQuestlines();
    if (draft.tag && !lines.includes(draft.tag)) lines.push(draft.tag);   // net nieuw bedacht
    for (const t of lines) chips.append(pick((sigilFor(t) ? sigilFor(t) + " " : "") + t, t));
    if (!draft.newLine) chips.append(btn("chip new", "+ nieuw", () => { draft.newLine = true; refreshSheet(".sh-newline input"); }));
    root.append(chips);
    if (draft.newLine) {
      root.append(addForm("Naam van de nieuwe questline", (v) => {
        const name = cleanTag(v);
        if (!name) return;
        draft.tag = getQuestlines().find((t) => t.toLowerCase() === name.toLowerCase()) || name;
        draft.newLine = false;
        refreshSheet();
      }, "sh-newline"));
    }

    // Status (alleen Actief of Open; voltooid toevoegen heeft weinig zin)
    root.append(shLabel("Status"));
    const seg = el("div", "seg");
    for (const s of ["active", "open"]) {
      const b = btn("seg-btn" + (draft.status === s ? " sel" : ""), `${STATUS[s].icon} ${STATUS[s].label}`, () => { draft.status = s; refreshSheet(); });
      b.setAttribute("aria-pressed", String(draft.status === s));
      seg.append(b);
    }
    root.append(seg);

    repeatPicker(root, draft.repeat, (r) => {
      draft.repeat = r ? sanitizeRepeat(r) : null;
      draft.startNow = null;            // opnieuw bepalen bij het nieuwe schema
      refreshSheet();
    }, false);

    // Herhalend: meteen beginnen, of pas op de eerste geplande dag?
    if (draft.repeat) {
      const first = firstDue(draft.repeat);
      if (draft.startNow == null) draft.startNow = first === todayKey();
      const lbl = repeatLabel(draft.repeat);
      root.append(el("p", "sh-hint", lbl.charAt(0).toUpperCase() + lbl.slice(1) + "."));
      if (first !== todayKey()) {
        root.append(shLabel("Begin"));
        const bc = el("div", "seg");
        for (const [label, now] of [["Nu", true], ["Op " + dueLabel(first), false]]) {
          const b = btn("seg-btn" + (draft.startNow === now ? " sel" : ""), label, () => { draft.startNow = now; refreshSheet(); });
          b.setAttribute("aria-pressed", String(draft.startNow === now));
          bc.append(b);
        }
        root.append(bc);
      }
    }

    if (!draft.repeat || draft.startNow) {
      root.append(btn("pixel-btn wide" + (draft.today ? " on" : ""), draft.today ? "☀ Ook op Vandaag  ✓" : "☀ Ook op Vandaag", () => {
        draft.today = !draft.today;
        refreshSheet();
      }));
    }

    const foot = el("div", "sh-foot");
    foot.append(
      btn("pixel-btn", "Annuleren", closeSheet),
      btn("pixel-btn add-quest", "+ Toevoegen", submit),
    );
    root.append(foot);
  });
  // toetsenbord meteen open (moet binnen de tik gebeuren, anders doet iOS het niet)
  $(".sh-text", sheetBody)?.focus({ preventScroll: true });
}

/* ---- Paneel: een questline ---- */
function openQuestlineSheet(tag) {
  let cur = tag;
  openSheet(function build(root) {
    const qs = quests.filter((q) => q.tag === cur);
    if (!qs.length) { closeSheet(); return; }
    root.append(shTitle("Questline"));

    const head = el("div", "ql-edit");
    const emoji = el("input", "field ql-emoji-input");
    emoji.value = sigilFor(cur);
    emoji.placeholder = "🏳";
    emoji.maxLength = 8;
    emoji.setAttribute("aria-label", "Icoon (emoji)");
    emoji.addEventListener("input", () => {
      const v = emoji.value.trim();
      if (v) sigils[cur] = v; else delete sigils[cur];
      saveSigils();
    });
    const name = el("input", "field");
    name.value = cur;
    name.maxLength = TAG_MAX;
    name.setAttribute("aria-label", "Naam van de questline");
    name.enterKeyHint = "done";
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); name.blur(); } });
    name.addEventListener("change", () => {
      const nn = cleanTag(name.value);
      if (nn && nn !== cur) { renameQuestline(cur, nn); cur = nn; }
      name.value = cur;
      addLabel.firstChild.textContent = "Nieuwe quest in " + cur;
    });
    head.append(emoji, name);
    root.append(head);
    root.append(el("p", "sh-hint", "Tik op het icoonvak en kies een emoji van je toetsenbord."));

    const counts = STATUS_ORDER.map((s) => [s, qs.filter((q) => q.status === s).length]).filter(([, n]) => n);
    root.append(el("p", "sh-hint", counts.map(([s, n]) => `${STATUS[s].icon} ${n} ${STATUS[s].label.toLowerCase()}`).join("   ·   ")));

    const target = currentTab === "done" ? "open" : currentTab;
    const addLabel = shLabel("Nieuwe quest in " + cur, STATUS[target].label);
    root.append(addLabel);
    root.append(addForm("Wat moet er gebeuren?", (v) => {
      const q = addQuest(v, cur);
      if (q) { render(); toast("Toegevoegd aan " + cur); }
    }, "sh-ql-add"));

    const foot = el("div", "sh-foot");
    foot.append(
      btn("pixel-btn danger", "Opheffen", () => {
        closeSheet();
        undoable(`Questline ${cur} opgeheven`, () => {
          for (const q of quests) if (q.tag === cur) q.tag = "";
          delete sigils[cur];
          saveQuests(); saveSigils();
        });
        render();
      }, "Questline opheffen: de quests blijven, maar dan los"),
      btn("pixel-btn", "Klaar", closeSheet),
    );
    root.append(foot);
  });
}

/* ---- Paneel: alle questlines (vanuit het menu) ---- */
function openQuestlinesList() {
  openSheet((root) => {
    root.append(shTitle("Questlines & sigils"));
    const lines = getQuestlines();
    if (!lines.length) root.append(el("p", "sh-hint", 'Nog geen questlines. Maak er een door "Naam: quest" te typen, of kies een questline in het paneel van een quest.'));
    const box = el("div", "pick-list");
    for (const t of lines) {
      const n = quests.filter((q) => q.tag === t).length;
      const b = btn("pick", null, () => openQuestlineSheet(t));
      b.append(el("span", "pick-ico", sigilFor(t) || "🏳"), el("span", "pick-text", t), el("span", "pick-n", String(n)));
      box.append(b);
    }
    root.append(box);
    const foot = el("div", "sh-foot");
    foot.append(btn("pixel-btn", "Klaar", closeSheet));
    root.append(foot);
  });
}

/* ---- Paneel: item op Vandaag ---- */
function openDailySheet(id) {
  openSheet(function build(root) {
    const it = daily.find((x) => x.id === id);
    if (!it) { closeSheet(); return; }
    const q = it.questId ? byId(it.questId) : null;
    root.append(shTitle("☀ Vandaag"));
    if (q) {
      root.append(el("p", "sh-quote", q.text));
      root.append(el("p", "sh-hint", "Hoort bij een quest" + (q.tag ? " in " + q.tag : "") + ". Vink je hem af, dan is de quest ook voltooid."));
      root.append(btn("pixel-btn wide", "⚔ Open de quest", () => openQuestSheet(q.id)));
    } else {
      root.append(growArea(it.text, "Wat wil je vandaag doen?", (v) => editDailyText(id, v)));
    }
    const foot = el("div", "sh-foot");
    foot.append(
      btn("pixel-btn danger", "🗑 Weghalen", () => { closeSheet(); deleteDaily(id); }),
      btn("pixel-btn", it.done ? "↺ Niet gedaan" : "✓ Gedaan", () => { closeSheet(); toggleDaily(id); }),
      btn("pixel-btn", "Klaar", closeSheet),
    );
    root.append(foot);
  });
}

/* ---- Paneel: quests kiezen voor Vandaag ---- */
// morning: het ochtendmoment (eerste keer openen op een nieuwe dag).
function openPickSheet({ morning = false, woke = [] } = {}) {
  openSheet(function build(root) {
    if (morning) {
      root.append(shTitle("☀ Goedemorgen"));
      root.append(el("p", "sh-quote", dailyDateLabel().replace(/^./, (c) => c.toUpperCase()) + ". Wat pak je vandaag op?"));
      if (woke.length) {
        root.append(el("p", "sh-hint", "🔁 Weer aan de beurt, staat al op je lijstje: " + woke.map((q) => q.text).join(", ") + "."));
      }
    } else {
      root.append(shTitle("☀ Kies voor vandaag"));
    }
    root.append(el("p", "sh-hint", "Tik om een quest op je lijstje voor vandaag te zetten (of er weer af te halen)."));
    for (const status of ["active", "open"]) {
      const items = quests.filter((q) => q.status === status && !isSleeping(q));
      if (!items.length) continue;
      root.append(shLabel(`${STATUS[status].icon} ${STATUS[status].label}`));
      const box = el("div", "pick-list");
      for (const q of items) {
        const on = isOnToday(q.id);
        const b = btn("pick" + (on ? " on" : ""), null, () => {
          if (isOnToday(q.id)) removeQuestFromToday(q.id); else addQuestToToday(q.id);
          refreshSheet();
          render();
        });
        b.setAttribute("aria-pressed", String(on));
        b.append(el("span", "pick-ico", on ? "☀" : "○"), el("span", "pick-text", q.text));
        if (q.tag) b.append(el("span", "pick-tag", (sigilFor(q.tag) || "🏳") + " " + q.tag));
        box.append(b);
      }
      root.append(box);
    }
    const foot = el("div", "sh-foot");
    if (morning) {
      foot.append(
        btn("pixel-btn", "Later", closeSheet),
        btn("pixel-btn", "☀ Naar Vandaag", () => { closeSheet(); showPage("daily"); }),
      );
    } else {
      foot.append(btn("pixel-btn", "Klaar", closeSheet));
    }
    root.append(foot);
  });
}

// Eén keer per dag, vanaf 4 uur 's ochtends, als er iets te kiezen valt.
function maybeMorning(woke = []) {
  const today = todayKey();
  if (lsRaw(KEY.morning) === today || new Date().getHours() < 4) return;
  if (!quests.some((q) => q.status !== "done" && !isSleeping(q))) return;
  if (!sheetEl.classList.contains("hidden")) return;     // niet over een open paneel heen
  lsSet(KEY.morning, today);
  openPickSheet({ morning: true, woke });
}

/* ---- Paneel: menu ---- */
function openMenu() {
  openSheet(function build(root) {
    root.append(shTitle("Menu"));
    const fs = FONT_SIZES.find((f) => f.id === (lsRaw(KEY.fscale) || "m")) || FONT_SIZES[1];
    root.append(
      btn("pixel-btn wide", `🔠 Tekstgrootte: ${fs.name}`, () => { cycleFontSize(); refreshSheet(); }),
      btn("pixel-btn wide", `${soundOn ? "🔊" : "🔇"} Geluid: ${soundOn ? "aan" : "uit"}`, () => {
        soundOn = !soundOn;
        lsSet(KEY.sound, soundOn ? "on" : "off");
        refreshSheet();
      }),
      btn("pixel-btn wide", "🏳 Questlines & sigils", openQuestlinesList),
      btn("pixel-btn wide", "⬇ Backup maken", exportData),
      btn("pixel-btn wide", "⬆ Backup terugzetten", () => $("#importFile").click()),
    );
    const done = quests.filter((q) => q.status === "done").length;
    if (done) {
      root.append(btn("pixel-btn wide danger", `🗑 Wis ${done} voltooide quest${done === 1 ? "" : "s"}`, () => {
        closeSheet();
        undoable(`${done} voltooide quest${done === 1 ? "" : "s"} gewist`, () => {
          quests = quests.filter((q) => q.status !== "done");
          saveQuests();
        });
        render();
      }));
    }
    const last = parseInt(lsRaw(KEY.lastExport) || "0", 10);
    const ago = last ? Math.floor((Date.now() - last) / 86400000) : null;
    root.append(el("p", "sh-hint",
      "Alles staat alleen op dit toestel. " +
      (ago == null ? "Je hebt nog geen backup gemaakt." : ago === 0 ? "Laatste backup: vandaag." : `Laatste backup: ${ago} dag${ago === 1 ? "" : "en"} geleden.`)));
    root.append(el("p", "sh-hint",
      "Tik op een quest voor details. Veeg naar rechts om te voltooien, naar links om te verwijderen. Houd een quest of questline-kop vast om te slepen."));
    const foot = el("div", "sh-foot");
    foot.append(btn("pixel-btn", "Sluiten", closeSheet));
    root.append(foot);
  });
}

/* ============================================================
   MELDINGEN, FEEST, THEMA
   ============================================================ */
let toastTimer = null;
let toastUndo = null;
function toast(msg, undo) {
  const t = $("#toast");
  $("#toastMsg").textContent = msg;
  toastUndo = undo || null;
  $("#toastUndo").hidden = !undo;
  t.classList.remove("hidden");
  requestAnimationFrame(() => t.classList.add("show"));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 5000 : 2200);
}
function hideToast() {
  const t = $("#toast");
  t.classList.remove("show");
  toastUndo = null;
  setTimeout(() => { if (!t.classList.contains("show")) t.classList.add("hidden"); }, 250);
}
$("#toastUndo").addEventListener("click", () => {
  const u = toastUndo;
  clearTimeout(toastTimer);
  hideToast();
  if (u) u();
});

/* ---- Quest-voltooid animatie + fanfare ---- */
let qcTimer = null;
function celebrate() {
  const c = $("#questComplete");
  c.classList.remove("show");
  void c.offsetWidth;          // herstart de animatie
  c.classList.add("show");
  clearTimeout(qcTimer);
  qcTimer = setTimeout(() => c.classList.remove("show"), 1700);
  if (soundOn) playFanfare();
  haptic();
}

let audioCtx = null;
function playFanfare() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C-E-G-C, triomfantelijk
    let t = audioCtx.currentTime;
    for (const f of notes) {
      const o = audioCtx.createOscillator();
      const gn = audioCtx.createGain();
      o.type = "square";
      o.frequency.value = f;
      gn.gain.setValueAtTime(0.0001, t);
      gn.gain.exponentialRampToValueAtTime(0.10, t + 0.02);
      gn.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(gn).connect(audioCtx.destination);
      o.start(t);
      o.stop(t + 0.18);
      t += 0.11;
    }
  } catch (e) { /* geen audio = geen probleem */ }
}

/* ---- Tekstgrootte ---- */
function applyFontSize(id) {
  const f = FONT_SIZES.find((x) => x.id === id) || FONT_SIZES[1];
  document.documentElement.style.setProperty("--fscale", f.v);
  lsSet(KEY.fscale, f.id);
}
function cycleFontSize() {
  const i = FONT_SIZES.findIndex((x) => x.id === (lsRaw(KEY.fscale) || "m"));
  applyFontSize(FONT_SIZES[(i + 1) % FONT_SIZES.length].id);
}

/* ============================================================
   BACKUP
   ============================================================ */
function backupPayload() {
  return {
    app: "questlog",
    version: 4,
    exportedAt: new Date().toISOString(),
    quests,
    daily: { day: dailyDay, items: daily },
    sigils,
    fscale: lsRaw(KEY.fscale) || "m",
  };
}

function markExported() {
  lsSet(KEY.lastExport, String(Date.now()));
  $("#backupTip").classList.add("hidden");
  askPersistentStorage();
}

// Op de telefoon via het deelmenu (dan kun je hem meteen in iCloud Drive of
// Bestanden zetten), op de computer gewoon als download.
async function exportData() {
  const json = JSON.stringify(backupPayload(), null, 2);
  const name = `questlog-backup-${todayKey()}.json`;
  const touch = window.matchMedia("(pointer: coarse)").matches;
  if (touch && navigator.canShare) {
    try {
      const file = new File([json], name, { type: "application/json" });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: "QuestLog-backup" });
        markExported();
        toast("Backup bewaard");
        return;
      }
    } catch (e) {
      if (e && e.name === "AbortError") return;   // zelf geannuleerd
      // anders: val terug op downloaden
    }
  }
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  markExported();
  toast("Backup gedownload");
}

function importData(file) {
  const reader = new FileReader();
  reader.onerror = () => alert("Kon het bestand niet lezen.");
  reader.onload = () => {
    let data;
    try { data = JSON.parse(reader.result); }
    catch (e) { alert("Dit is geen geldig backupbestand."); return; }
    const rawQuests = Array.isArray(data) ? data : data && Array.isArray(data.quests) ? data.quests : null;
    if (!rawQuests) { alert("In dit bestand staan geen quests."); return; }
    const nq = sanitizeQuests(rawQuests);
    const nd = !Array.isArray(data) && data.daily && Array.isArray(data.daily.items) ? sanitizeDaily(data.daily.items) : null;
    const when = typeof data.exportedAt === "string" ? " van " + new Date(data.exportedAt).toLocaleDateString("nl-NL") : "";
    const ok = confirm(
      `Backup${when} met ${nq.length} quest${nq.length === 1 ? "" : "s"}` +
      (nd ? ` en ${nd.length} item${nd.length === 1 ? "" : "s"} voor vandaag` : "") +
      `.\n\nDit vervangt wat er nu op dit toestel staat (${quests.length} quest${quests.length === 1 ? "" : "s"}). Doorgaan?`);
    if (!ok) return;
    const snap = snapshot();
    quests = nq;
    normalizeOrder();
    if (nd) { daily = nd; dailyDay = typeof data.daily.day === "string" ? data.daily.day : todayKey(); }
    if (!Array.isArray(data) && data.sigils && typeof data.sigils === "object" && !Array.isArray(data.sigils)) sigils = data.sigils;
    if (!Array.isArray(data) && typeof data.fscale === "string") applyFontSize(data.fscale);
    newDay();
    saveAll();
    closeSheet();
    render();
    toast(`${nq.length} quests teruggezet`, () => { restore(snap); toast("Hersteld"); });
  };
  reader.readAsText(file);
}

function checkBackupReminder() {
  if (!quests.length) return;
  const last = parseInt(lsRaw(KEY.lastExport) || "0", 10);
  const first = parseInt(lsRaw(KEY.firstUse) || "0", 10);
  const snooze = parseInt(lsRaw(KEY.snooze) || "0", 10);
  const ref = Math.max(last || first, snooze);
  if ((Date.now() - ref) / 86400000 >= BACKUP_DAYS) $("#backupTip").classList.remove("hidden");
}

// Vraag de browser om de gegevens niet zelf op te ruimen als er ruimte nodig is.
function askPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
    }
  } catch (e) {}
}

/* ============================================================
   PAGINA'S EN ZOEKEN
   ============================================================ */
const PAGES = { quests: "QuestLog", daily: "Vandaag" };

function showPage(name) {
  if (!PAGES[name]) name = "quests";
  currentPage = name;
  for (const p of Object.keys(PAGES)) $("#page-" + p).classList.toggle("hidden", p !== name);
  $$(".navbtn").forEach((b) => {
    const on = b.dataset.page === name;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  $("#appTitle").textContent = PAGES[name];
  document.body.dataset.page = name;
  if (name !== "quests" && searchQuery) closeSearch();
  lsSet(KEY.page, name);
  render();
  window.scrollTo(0, 0);
}

function openSearch() {
  $("#searchBar").classList.remove("hidden");
  $("#searchBtn").classList.add("on");
  $("#searchInput").focus();
}
function closeSearch() {
  $("#searchBar").classList.add("hidden");
  $("#searchBtn").classList.remove("on");
  $("#searchInput").value = "";
  searchQuery = "";
  renderQuests();
}

/* ============================================================
   EVENTS
   ============================================================ */
$("#newBtn").addEventListener("click", () => openNewQuestSheet());

$("#tabs").addEventListener("click", (e) => {
  const tab = e.target.closest(".tab");
  if (!tab) return;
  currentTab = tab.dataset.status;
  if (searchQuery) closeSearch();
  renderQuests();
});

$("#bottomnav").addEventListener("click", (e) => {
  const b = e.target.closest(".navbtn");
  if (b) showPage(b.dataset.page);
});

$("#searchBtn").addEventListener("click", () => {
  if ($("#searchBar").classList.contains("hidden")) openSearch(); else closeSearch();
});
$("#searchClose").addEventListener("click", closeSearch);
$("#searchInput").addEventListener("input", (e) => {
  searchQuery = e.target.value.trim();
  renderQuests();
});

$("#menuBtn").addEventListener("click", openMenu);
$("#pickBtn").addEventListener("click", () => openPickSheet());


$("#dailyForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = $("#dailyInput");
  if (!inp.value.trim()) return;
  addDailyItem(inp.value);
  inp.value = "";
  render();
});

$("#backupNow").addEventListener("click", exportData);
$("#backupDismiss").addEventListener("click", () => {
  lsSet(KEY.snooze, String(Date.now()));
  $("#backupTip").classList.add("hidden");
});

$("#importFile").addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";          // zodat hetzelfde bestand nog eens kan
  if (f) importData(f);
});

function maybeShowGestureTip() {
  if (quests.length && !lsRaw(KEY.gestureTip)) $("#gestureTip").classList.remove("hidden");
}
$("#gestureOk").addEventListener("click", () => {
  lsSet(KEY.gestureTip, "1");
  $("#gestureTip").classList.add("hidden");
});

// Terug in de app (bv. de volgende ochtend): nieuwe dag? Dan Vandaag bijwerken.
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (newDay()) render();
  checkBackupReminder();
  maybeMorning(lastWoke);
});
// Gewijzigd in een ander tabblad: opnieuw inlezen.
window.addEventListener("storage", (e) => {
  if (e.key && e.key.startsWith("questlog.") && !g) { loadAll(); render(); }
});

/* ---- Service worker ---- */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
}

/* ---- Start ---- */
applyFontSize(lsRaw(KEY.fscale) || "m");
soundOn = lsRaw(KEY.sound) !== "off";
for (const k of OUDE_KEYS) { try { localStorage.removeItem(k); } catch (e) {} }
if (!lsRaw(KEY.firstUse)) lsSet(KEY.firstUse, String(Date.now()));
loadAll();
showPage(lsRaw(KEY.page) || "quests");
checkBackupReminder();
maybeShowGestureTip();
maybeMorning(lastWoke);
if (window.matchMedia("(display-mode: standalone)").matches || navigator.standalone) askPersistentStorage();
