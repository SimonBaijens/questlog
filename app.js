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
  theme: "questlog.theme",
  fscale: "questlog.fscale",
  sound: "questlog.sound",
  lastExport: "questlog.lastexport",
  firstUse: "questlog.firstuse",
  snooze: "questlog.backupsnooze",
  gestureTip: "questlog.tip.gestures",
};
// Sleutels van verwijderde onderdelen (journal, karakter, angstladder en de
// oude sorteerkeuze); worden bij het opstarten opgeruimd.
const OUDE_KEYS = ["questlog.journal", "questlog.character", "questlog.ladder", "questlog.sort"];

const BACKUP_DAYS = 14;              // herinner na zoveel dagen zonder backup
const STATUS_ORDER = ["open", "active", "done"];
const STATUS = {
  open:   { label: "Open",     icon: "📜" },
  active: { label: "Actief",   icon: "⚔" },
  done:   { label: "Voltooid", icon: "🏆" },
};
const TAG_MAX = 24;                  // maximale lengte van een questline-naam
const TEXT_MAX = 200;

const THEMES = [
  { id: "westeros",  name: "Westeros",  color: "#0e0b08" },
  { id: "nightfall", name: "Nightfall", color: "#0d0820" },
  { id: "kingswood", name: "Kingswood", color: "#08130d" },
  { id: "oblivion",  name: "Oblivion",  color: "#0c0a07" },
];
const DEFAULT_THEME = "oblivion";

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
  rolloverDaily();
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
    quests.forEach((q, i) => { if (q.status === status) idxs.push(i); });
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
function undoable(msg, fn) {
  const snap = snapshot();
  fn();
  toast(msg, () => { restore(snap); toast("Hersteld"); });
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

function nextStatus(status) {
  return status === "open" ? "active" : status === "active" ? "done" : "active";
}

// Vooruit: Open -> Actief -> Voltooid. Een voltooide quest gaat terug naar Actief.
function advanceQuest(id) {
  const q = byId(id);
  if (!q) return;
  const next = nextStatus(q.status);
  const msg = next === "done" ? "Quest voltooid" : q.status === "done" ? "Terug naar Actief" : "Naar Actief";
  undoable(msg, () => changeStatus(id, next));
  render();
  if (next === "done") celebrate();
}

function setStatusWithUndo(id, status) {
  const q = byId(id);
  if (!q || q.status === status) return;
  undoable(status === "done" ? "Quest voltooid" : "Naar " + STATUS[status].label, () => changeStatus(id, status));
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
    if (it.done && q.status !== "done") { it.prevStatus = q.status; changeStatus(q.id, "done"); }
    else if (!it.done && q.status === "done") { const back = it.prevStatus || "active"; delete it.prevStatus; changeStatus(q.id, back); }
  }
  saveDaily();
  render();
  if (it.done) {
    celebrate();
    toast(q ? "Gedaan, en de quest is voltooid" : "Gedaan", () => { restore(snap); toast("Hersteld"); });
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
  for (const s of STATUS_ORDER) $(`[data-count="${s}"]`).textContent = quests.filter((q) => q.status === s).length;
  $$(".tab").forEach((t) => {
    const on = !searchQuery && t.dataset.status === currentTab;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", String(on));
  });
  listEl.innerHTML = "";
  if (searchQuery) { renderSearch(); return; }

  let items = quests.filter((q) => q.status === currentTab);
  if (!items.length) {
    listEl.append(emptyEl(currentTab === "done"
      ? "Nog geen voltooide quests.\nGa een avontuur aan!"
      : "Leeg. Voeg een nieuwe quest toe."));
    return;
  }
  // Actief en Open: jouw eigen volgorde. Voltooid: nieuwste bovenaan.
  if (currentTab === "done") items = items.slice().sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  appendGrouped(listEl, items);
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
function appendGrouped(parent, items) {
  let i = 0;
  while (i < items.length) {
    const tag = items[i].tag;
    if (!tag) { parent.append(questRow(items[i++])); continue; }
    const members = [];
    while (i < items.length && items[i].tag === tag) members.push(items[i++]);
    const group = el("div", "ql-group");
    group.dataset.tag = tag;
    group.append(questlineHeader(tag, members.length));
    for (const q of members) group.append(questRow(q));
    parent.append(group);
  }
}

function questlineHeader(tag, n) {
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
  if (q.status !== "done" && isOnToday(q.id)) meta.push("☀ vandaag");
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
  if (kind === "qlhead") {
    return { kind: "blocks", el: card.closest(".ql-group"), sibs: [...listEl.children] };
  }
  const row = card.closest(".row");
  const group = row.parentElement.closest(".ql-group");
  if (group) return { kind: "quests", el: row, sibs: $$(":scope > .row", group), group };
  return { kind: "blocks", el: row, sibs: [...listEl.children] };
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
  const lists = spec.sibs.map((s) =>
    s.classList.contains("ql-group") ? $$(":scope > .row", s).map((r) => r.dataset.id) : [s.dataset.id]);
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

    // Vandaag
    if (q.status !== "done") {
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
function openPickSheet() {
  openSheet(function build(root) {
    root.append(shTitle("☀ Kies voor vandaag"));
    root.append(el("p", "sh-hint", "Tik om een quest op je lijstje voor vandaag te zetten (of er weer af te halen)."));
    for (const status of ["active", "open"]) {
      const items = quests.filter((q) => q.status === status);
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
    foot.append(btn("pixel-btn", "Klaar", closeSheet));
    root.append(foot);
  });
}

/* ---- Paneel: menu ---- */
function openMenu() {
  openSheet(function build(root) {
    root.append(shTitle("Menu"));
    const theme = THEMES.find((t) => t.id === currentTheme()) || THEMES[3];
    const fs = FONT_SIZES.find((f) => f.id === (lsRaw(KEY.fscale) || "m")) || FONT_SIZES[1];
    root.append(
      btn("pixel-btn wide", `🎭 Thema: ${theme.name}`, () => { cycleTheme(); refreshSheet(); }),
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

/* ---- Thema en tekstgrootte ---- */
function currentTheme() { return document.documentElement.getAttribute("data-theme") || DEFAULT_THEME; }
function applyTheme(id) {
  const t = THEMES.find((x) => x.id === id) || THEMES.find((x) => x.id === DEFAULT_THEME);
  document.documentElement.setAttribute("data-theme", t.id);
  $('meta[name="theme-color"]').setAttribute("content", t.color);
  lsSet(KEY.theme, t.id);
}
function cycleTheme() {
  const i = THEMES.findIndex((x) => x.id === currentTheme());
  applyTheme(THEMES[(i + 1) % THEMES.length].id);
}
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
    theme: currentTheme(),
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
    if (!Array.isArray(data) && typeof data.theme === "string") applyTheme(data.theme);
    if (!Array.isArray(data) && typeof data.fscale === "string") applyFontSize(data.fscale);
    rolloverDaily();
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
$("#newForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#newInput");
  const q = addQuest(input.value);
  if (!q) return;
  input.value = "";
  if (searchQuery) closeSearch();
  if (currentTab !== q.status) currentTab = q.status;
  render();
  flash(q.id);
  maybeShowGestureTip();
});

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
$("#pickBtn").addEventListener("click", openPickSheet);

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
  if (rolloverDaily()) render();
  checkBackupReminder();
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
applyTheme(lsRaw(KEY.theme) || DEFAULT_THEME);
applyFontSize(lsRaw(KEY.fscale) || "m");
soundOn = lsRaw(KEY.sound) !== "off";
for (const k of OUDE_KEYS) { try { localStorage.removeItem(k); } catch (e) {} }
if (!lsRaw(KEY.firstUse)) lsSet(KEY.firstUse, String(Date.now()));
loadAll();
showPage(lsRaw(KEY.page) || "quests");
checkBackupReminder();
maybeShowGestureTip();
if (window.matchMedia("(display-mode: standalone)").matches || navigator.standalone) askPersistentStorage();
