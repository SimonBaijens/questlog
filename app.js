/* ===== QuestLog ===== */
const STORAGE_KEY = "questlog.v1";
const SIGIL_KEY = "questlog.sigils";    // { questline-naam: emoji }
const DAILY_KEY = "questlog.daily";     // lijstje voor vandaag
// Sleutels van verwijderde onderdelen (journal, karakter, angstladder en de
// oude sorteerkeuze); worden bij het opstarten eenmalig opgeruimd.
const OUDE_KEYS = ["questlog.journal", "questlog.character", "questlog.ladder", "questlog.sort"];
const PAGE_KEY = "questlog.page";       // laatst geopende pagina
const EXPORT_KEY = "questlog.lastexport";
const FIRSTUSE_KEY = "questlog.firstuse";
const SNOOZE_KEY = "questlog.backupsnooze";
const BACKUP_DAYS = 14;                  // herinner na zoveel dagen
const STATUS_ORDER = ["open", "active", "done"]; // volgorde voor verplaatsen
const STATUS_LABEL = { active: "Actief", open: "Open", done: "Voltooid" };

/* ---- Startdata (alleen gebruikt als er nog niks opgeslagen is) ---- */
/* Bewust leeg: de app begint blanco en je zet je eigen quests terug via
   menu -> Backup importeren. Er staan met opzet geen echte quests in de code,
   zodat deze repo geen persoonlijke gegevens bevat. */
const SEED = { active: [], open: [], done: [] };

/* ---- State ---- */
let quests = [];
let sigilsMap = {};            // eigen emoji-sigils per questline
let currentTab = "active";
let uid = Date.now();
let searchQuery = "";
let editMode = false;   // toont herorden/terug/verwijder-knoppen pas als 'aan'

/* ---- Thema ---- */
const THEMES = [
  { id: "westeros",  name: "Westeros" },
  { id: "nightfall", name: "Nightfall" },
  { id: "kingswood", name: "Kingswood" },
  { id: "oblivion",  name: "Oblivion" },
];
const THEME_KEY = "questlog.theme";
const DEFAULT_THEME = "oblivion";   // thema bij een verse start

function applyTheme(id) {
  document.documentElement.setAttribute("data-theme", id);
  const t = THEMES.find(x => x.id === id) || THEMES.find(x => x.id === DEFAULT_THEME);
  const label = document.getElementById("themeName");
  if (label) label.textContent = t.name;
  try { localStorage.setItem(THEME_KEY, id); } catch (e) {}
}
function cycleTheme() {
  const cur = localStorage.getItem(THEME_KEY) || DEFAULT_THEME;
  const i = THEMES.findIndex(x => x.id === cur);
  applyTheme(THEMES[(i + 1) % THEMES.length].id);
  render();   // sigil-set kan per thema verschillen
  const mgr = document.getElementById("qlManager");
  if (mgr && !mgr.classList.contains("hidden")) renderQlManager();
}

/* ---- Tekstgrootte ---- */
const FONT_SIZES = [
  { id: "s",  name: "Klein",       v: 0.85 },
  { id: "m",  name: "Normaal",     v: 1 },
  { id: "l",  name: "Groot",       v: 1.2 },
  { id: "xl", name: "Extra groot", v: 1.45 },
];
const FSCALE_KEY = "questlog.fscale";

function applyFontSize(id) {
  const f = FONT_SIZES.find(x => x.id === id) || FONT_SIZES[1];
  document.documentElement.style.setProperty("--fscale", f.v);
  const label = document.getElementById("fontName");
  if (label) label.textContent = f.name;
  try { localStorage.setItem(FSCALE_KEY, f.id); } catch (e) {}
}
function cycleFontSize() {
  const cur = localStorage.getItem(FSCALE_KEY) || "m";
  const i = FONT_SIZES.findIndex(x => x.id === cur);
  applyFontSize(FONT_SIZES[(i + 1) % FONT_SIZES.length].id);
}

function newId() { return "q" + (uid++).toString(36); }

function buildSeed() {
  const out = [];
  for (const status of ["active", "open", "done"]) {
    for (const item of SEED[status]) {
      if (typeof item === "string") {
        out.push({ id: newId(), text: item, tag: "", status });
      } else {
        out.push({ id: newId(), text: item.text, tag: item.tag || "", status });
      }
    }
  }
  return out;
}

/* ---- Opslag ---- */
function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (Array.isArray(data) && data.length >= 0) { quests = data; return; }
    }
  } catch (e) { /* val terug op seed */ }
  quests = buildSeed();
  save();
}

function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(quests)); }
  catch (e) { console.warn("Opslaan mislukt", e); }
}

function loadSigils() {
  try {
    const raw = localStorage.getItem(SIGIL_KEY);
    sigilsMap = raw ? JSON.parse(raw) : {};
  } catch (e) { sigilsMap = {}; }
}
function saveSigils() {
  try { localStorage.setItem(SIGIL_KEY, JSON.stringify(sigilsMap)); }
  catch (e) {}
}

function getQuestlines() {
  const set = new Set();
  for (const q of quests) if (q.tag) set.add(q.tag);
  return [...set].sort((a, b) => a.localeCompare(b, "nl"));
}

/* ---- Helpers ---- */
function parseTag(raw) {
  const m = raw.match(/^\s*([A-Za-z0-9 ]{1,18}):\s*(.+)$/);
  if (m) return { tag: m[1].trim(), text: m[2].trim() };
  return { tag: "", text: raw.trim() };
}

function countByStatus(status) {
  return quests.filter(q => q.status === status).length;
}

/* ---- Acties ---- */
function addQuest(raw) {
  const { tag, text } = parseTag(raw);
  if (!text) return;
  // nieuwe quests bovenaan "open"
  quests.unshift({ id: newId(), text, tag, status: "open" });
  save();
  currentTab = "open";
  render();
}

function moveQuest(id, dir) {
  const q = quests.find(x => x.id === id);
  if (!q) return;
  const i = STATUS_ORDER.indexOf(q.status);
  const ni = i + dir;
  if (ni < 0 || ni >= STATUS_ORDER.length) return;
  q.status = STATUS_ORDER[ni];
  if (q.status === "done") q.doneAt = Date.now();
  save();
  render();
  if (q.status === "done" && dir > 0) celebrate();
}

/* ---- Quest-complete animatie + fanfare ---- */
let qcTimer = null;
function celebrate() {
  const el = document.getElementById("questComplete");
  if (el) {
    el.classList.remove("show");
    void el.offsetWidth;        // herstart de animatie
    el.classList.add("show");
    clearTimeout(qcTimer);
    qcTimer = setTimeout(() => el.classList.remove("show"), 1700);
  }
  playFanfare();
  if (navigator.vibrate) try { navigator.vibrate([20, 40, 20]); } catch (e) {}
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
      const g = audioCtx.createGain();
      o.type = "square";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.10, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g).connect(audioCtx.destination);
      o.start(t);
      o.stop(t + 0.18);
      t += 0.11;
    }
  } catch (e) { /* geen audio = geen probleem */ }
}

function deleteQuest(id) {
  quests = quests.filter(q => q.id !== id);
  save();
  render();
}

function editQuest(id, newText) {
  const q = quests.find(x => x.id === id);
  if (!q) return;
  const t = newText.trim();
  if (t) q.text = t; // lege tekst negeren
  save();
}

/* ---- Questline van een quest wijzigen ---- */
// Nieuwe namen volgen dezelfde spelregels als "Naam: quest":
// letters/cijfers/spaties, max 18 tekens.
function cleanTag(raw) {
  return (raw || "").replace(/[^A-Za-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().slice(0, 18).trim();
}

// tag is hier al een bestaande questline-naam of een opgeschoonde nieuwe naam
function setQuestTag(id, tag) {
  const pos = quests.findIndex(x => x.id === id);
  if (pos < 0) return;
  const q = quests[pos];
  tag = (tag || "").trim();
  if (tag === (q.tag || "")) { render(); return; }
  q.tag = tag;
  // Verplaats de quest naar zijn nieuwe groep, zodat hij in de lijst ook echt
  // onder die questline-kop komt te staan (groepen zijn opeenvolgende quests).
  quests.splice(pos, 1);
  let at = -1;
  if (tag) {
    for (let i = 0; i < quests.length; i++) {
      if (quests[i].status === q.status && (quests[i].tag || "") === tag) at = i;
    }
  }
  if (at >= 0) quests.splice(at + 1, 0, q);
  else quests.splice(Math.min(pos, quests.length), 0, q);
  save();
  render();
}

/* ---- Subtaken (stappen binnen een quest) ---- */
function addSubtask(qid, text) {
  const q = quests.find(x => x.id === qid);
  if (!q) return;
  const t = text.trim();
  if (!t) return;
  if (!Array.isArray(q.sub)) q.sub = [];
  q.sub.push({ id: newId(), text: t, done: false });
  save();
  render();
}
function toggleSubtask(qid, sid) {
  const q = quests.find(x => x.id === qid);
  if (!q || !Array.isArray(q.sub)) return;
  const s = q.sub.find(x => x.id === sid);
  if (!s) return;
  s.done = !s.done;
  save();
  render();
}
function editSubtask(qid, sid, text) {
  const q = quests.find(x => x.id === qid);
  if (!q || !Array.isArray(q.sub)) return;
  const s = q.sub.find(x => x.id === sid);
  if (!s) return;
  const t = text.trim();
  if (t) s.text = t;
  else q.sub = q.sub.filter(x => x.id !== sid);
  save();
}
function deleteSubtask(qid, sid) {
  const q = quests.find(x => x.id === qid);
  if (!q || !Array.isArray(q.sub)) return;
  q.sub = q.sub.filter(x => x.id !== sid);
  save();
  render();
}

/* ---- Render ---- */
const listEl = document.getElementById("list");

function render() {
  // tellers + tabs
  document.querySelectorAll(".tab").forEach(tab => {
    tab.classList.toggle("active", tab.dataset.status === currentTab);
  });
  document.querySelector('[data-count="active"]').textContent = countByStatus("active");
  document.querySelector('[data-count="open"]').textContent = countByStatus("open");
  document.querySelector('[data-count="done"]').textContent = countByStatus("done");

  const mode = sortModeFor(currentTab);
  const reorderable = (editMode && mode === "manual" && !searchQuery);

  const items = quests.filter(q => q.status === currentTab && matchesSearch(q));
  listEl.innerHTML = "";

  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = searchQuery
      ? "Niets gevonden."
      : (currentTab === "done"
        ? "Nog geen voltooide quests.\nGa een avontuur aan!"
        : "Leeg. Voeg een nieuwe quest toe.");
    listEl.appendChild(empty);
    return;
  }

  // Sorteer en render. Opeenvolgende quests met dezelfde questline komen
  // samen in één omkaderd vak (kop + quests). Losse quests staan los.
  const ordered = orderItems(items, mode);
  let i = 0;
  while (i < ordered.length) {
    const tag = ordered[i].tag || "";
    if (!tag) {
      listEl.appendChild(renderQuest(ordered[i], reorderable));
      i++;
      continue;
    }
    const group = document.createElement("div");
    group.className = "ql-group";
    group.appendChild(renderQuestlineHeader(tag, reorderable));
    while (i < ordered.length && (ordered[i].tag || "") === tag) {
      group.appendChild(renderQuest(ordered[i], reorderable));
      i++;
    }
    listEl.appendChild(group);
  }
}

function matchesSearch(q) {
  if (!searchQuery) return true;
  const s = searchQuery.toLowerCase();
  return q.text.toLowerCase().includes(s) || (q.tag && q.tag.toLowerCase().includes(s));
}

function orderItems(items, mode) {
  const arr = items.slice();   // Array.sort is stabiel → handmatige volgorde blijft binnen groepen
  if (mode === "questline") {
    arr.sort((a, b) => {
      const ta = a.tag || "", tb = b.tag || "";
      if (ta === tb) return 0;
      if (!ta) return -1;       // losse quests bovenaan
      if (!tb) return 1;
      return ta.localeCompare(tb, "nl");
    });
  } else if (mode === "recent") {
    arr.sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));   // nieuwste voltooid bovenaan
  }
  return arr;                  // "manual" = bestaande array-volgorde
}

/* ---- Herordenen met pijltjes (handmatige modus) ---- */
// posities in de quests-array van alle quests met de huidige status
function statusIndices() {
  const idxs = [];
  quests.forEach((q, i) => { if (q.status === currentTab) idxs.push(i); });
  return idxs;
}
// kan deze quest een plek op/neer? Alleen binnen dezelfde questline (zelfde tag).
function canMove(q, dir) {
  const idxs = statusIndices();
  const pos = idxs.findIndex(i => quests[i].id === q.id);
  const np = pos + dir;
  if (pos < 0 || np < 0 || np >= idxs.length) return false;
  return (quests[idxs[pos]].tag || "") === (quests[idxs[np]].tag || "");
}
function moveInOrder(id, dir) {
  const idxs = statusIndices();
  const pos = idxs.findIndex(i => quests[i].id === id);
  if (pos < 0) return;
  const np = pos + dir;
  if (np < 0 || np >= idxs.length) return;
  const a = idxs[pos], b = idxs[np];
  if ((quests[a].tag || "") !== (quests[b].tag || "")) return;   // blijf binnen de questline
  const tmp = quests[a]; quests[a] = quests[b]; quests[b] = tmp;
  save();
  render();
}

/* ---- Slepen om te herordenen ---- */
// Met pointer events, want de ingebouwde HTML5-sleepfunctie werkt niet op
// iOS. Het gesleepte blok verhuist meteen tussen zijn buren; bij loslaten
// lezen we de volgorde van het scherm terug naar de gegevens. Een quest
// sleept binnen zijn eigen questline, een questline-kop sleept de hele
// groep binnen de lijst.
let dragEl = null;

// Voor welk element moet het gesleepte blok komen? null = onderaan.
function dropDoel(container, sleepEl, y) {
  for (const b of container.children) {
    if (b === sleepEl || b.classList.contains("ql-header")) continue;
    const r = b.getBoundingClientRect();
    if (y < r.top + r.height / 2) return b;
  }
  return null;
}

// Volgorde van het scherm terugschrijven naar de quests-array. Quests met een
// andere status blijven op hun eigen plek in de array staan.
function orderFromDOM() {
  const ids = [...document.querySelectorAll("#list .quest")].map(el => el.dataset.id);
  const idxs = statusIndices();
  const perId = new Map(quests.map(q => [q.id, q]));
  const nieuw = ids.map(id => perId.get(id)).filter(Boolean);
  if (nieuw.length !== idxs.length) return;   // klopt niet: laat de gegevens met rust
  idxs.forEach((qi, k) => { quests[qi] = nieuw[k]; });
  save();
}

function maakHandvat(geefEl) {
  const h = document.createElement("button");
  h.type = "button";
  h.className = "drag-handle";
  h.textContent = "⠿";
  h.title = "Sleep om te verplaatsen";
  h.setAttribute("aria-label", "Sleep om te verplaatsen");

  h.addEventListener("pointerdown", (e) => {
    const el = geefEl();
    if (!el) return;
    e.preventDefault();          // geen tekstselectie of scroll tijdens slepen
    dragEl = el;
    el.classList.add("dragging");
    try { h.setPointerCapture(e.pointerId); } catch (err) {}
  });

  h.addEventListener("pointermove", (e) => {
    if (!dragEl) return;
    e.preventDefault();
    const container = dragEl.parentElement;
    if (!container) return;
    const doel = dropDoel(container, dragEl, e.clientY);
    if (doel === null) container.appendChild(dragEl);
    else if (doel !== dragEl) container.insertBefore(dragEl, doel);
  });

  const stoppen = (e) => {
    if (!dragEl) return;
    dragEl.classList.remove("dragging");
    dragEl = null;
    try { h.releasePointerCapture(e.pointerId); } catch (err) {}
    orderFromDOM();
    render();
  };
  h.addEventListener("pointerup", stoppen);
  h.addEventListener("pointercancel", stoppen);
  return h;
}

/* ---- Hele questlines verplaatsen ---- */
// De lijst bestaat uit blokken: een reeks opeenvolgende quests met dezelfde
// questline, of een losse quest (die telt als blok van één). Zo kun je niet
// alleen binnen een questline schuiven, maar ook een hele questline
// boven of onder een andere zetten.
function statusBlocks() {
  const idxs = statusIndices();
  const blocks = [];
  for (const i of idxs) {
    const tag = quests[i].tag || "";
    const last = blocks[blocks.length - 1];
    if (last && tag !== "" && last.tag === tag) last.items.push(quests[i]);
    else blocks.push({ tag, items: [quests[i]] });
  }
  return { idxs, blocks };
}

function canMoveGroup(tag, dir) {
  const { blocks } = statusBlocks();
  const pos = blocks.findIndex(b => b.tag === tag);
  const np = pos + dir;
  return pos >= 0 && np >= 0 && np < blocks.length;
}

function moveGroup(tag, dir) {
  const { idxs, blocks } = statusBlocks();
  const pos = blocks.findIndex(b => b.tag === tag);
  if (pos < 0) return;
  const np = pos + dir;
  if (np < 0 || np >= blocks.length) return;
  const tmp = blocks[pos]; blocks[pos] = blocks[np]; blocks[np] = tmp;
  // blokken weer uitrollen over dezelfde posities in de quests-array, zodat
  // quests met een andere status op hun plek blijven staan
  const flat = [];
  for (const b of blocks) for (const q of b.items) flat.push(q);
  idxs.forEach((qi, k) => { quests[qi] = flat[k]; });
  save();
  render();
}

/* ---- Sorteren ---- */
// Vast: Actief en Open houden de volgorde die je zelf maakt, Voltooid staat
// altijd op volgorde van voltooien (nieuwste bovenaan). Geen keuzeknop meer.
function sortModeFor(tab) {
  return tab === "done" ? "recent" : "manual";
}

/* ---- Zoeken ---- */
function toggleSearch() {
  const bar = document.getElementById("searchBar");
  const input = document.getElementById("searchInput");
  const show = bar.classList.contains("hidden");
  bar.classList.toggle("hidden", !show);
  if (show) input.focus();
  else { input.value = ""; searchQuery = ""; render(); }
}

/* ---- Backup-herinnering ---- */
function checkBackupReminder() {
  if (!quests.length) return;
  const last = parseInt(localStorage.getItem(EXPORT_KEY) || "0", 10);
  const first = parseInt(localStorage.getItem(FIRSTUSE_KEY) || "0", 10);
  const snooze = parseInt(localStorage.getItem(SNOOZE_KEY) || "0", 10);
  const ref = Math.max(last || first, snooze);
  if ((Date.now() - ref) / 86400000 >= BACKUP_DAYS) showBackupTip();
}
function showBackupTip() { const t = document.getElementById("backupTip"); if (t) t.classList.remove("hidden"); }
function hideBackupTip() { const t = document.getElementById("backupTip"); if (t) t.classList.add("hidden"); }

/* ---- Questline-emoji's (kiesbaar op tegels) ---- */
const EMOJIS = [
  "🏰","🗡️","🛡️","👑","🔑","⭐","🔥","💧","🌳","🌿","🌸","🍂",
  "🏠","🪟","🚪","🔨","🔧","🪛","🪜","🧹","🛏️","🪑","🖼️","💡",
  "⚡","🎵","🎸","🍺","🍷","📜","📖","✉️","🚗","🐺","🐉","❤️",
];

function renderQuestlineHeader(line, reorderable) {
  const h = document.createElement("div");
  h.className = "ql-header";
  const emoji = sigilsMap[line];
  h.innerHTML = `<span class="ql-emoji"></span><span class="ql-name"></span>`;
  const em = h.querySelector(".ql-emoji");
  if (emoji) em.textContent = emoji;
  else em.remove();
  h.querySelector(".ql-name").textContent = line;

  // In bewerkmodus: de hele questline een plek omhoog of omlaag
  if (reorderable) {
    const mv = document.createElement("div");
    mv.className = "ql-move";
    const up = document.createElement("button");
    up.className = "mv-btn"; up.textContent = "▲"; up.title = "Questline omhoog";
    up.disabled = !canMoveGroup(line, -1);
    up.addEventListener("click", () => moveGroup(line, -1));
    const down = document.createElement("button");
    down.className = "mv-btn"; down.textContent = "▼"; down.title = "Questline omlaag";
    down.disabled = !canMoveGroup(line, 1);
    down.addEventListener("click", () => moveGroup(line, 1));
    mv.appendChild(maakHandvat(() => h.closest(".ql-group")));
    mv.appendChild(up); mv.appendChild(down);
    h.appendChild(mv);
  }
  return h;
}

const NEW_LINE_VALUE = "\u0000new";   // sentinel: "nieuwe questline..." in de keuzelijst

function renderQuestlinePicker(q) {
  const row = document.createElement("div");
  row.className = "q-line";

  const label = document.createElement("span");
  label.className = "q-line-label";
  label.textContent = "\u{1F3F3}";
  label.title = "Questline";

  const sel = document.createElement("select");
  sel.className = "q-line-select";
  sel.setAttribute("aria-label", "Questline van deze quest");

  const none = document.createElement("option");
  none.value = "";
  none.textContent = "\u2014 losse quest \u2014";
  sel.appendChild(none);

  for (const line of getQuestlines()) {
    const opt = document.createElement("option");
    opt.value = line;
    opt.textContent = (sigilsMap[line] ? sigilsMap[line] + " " : "") + line;
    sel.appendChild(opt);
  }

  const mk = document.createElement("option");
  mk.value = NEW_LINE_VALUE;
  mk.textContent = "+ nieuwe questline...";
  sel.appendChild(mk);

  sel.value = q.tag || "";
  sel.addEventListener("change", () => {
    if (sel.value === NEW_LINE_VALUE) {
      const name = cleanTag(prompt("Naam van de nieuwe questline:", ""));
      if (!name) { sel.value = q.tag || ""; return; }
      setQuestTag(q.id, name);
    } else {
      setQuestTag(q.id, sel.value);
    }
  });

  row.appendChild(label);
  row.appendChild(sel);
  return row;
}

function renderQuest(q, reorderable) {
  const el = document.createElement("div");
  el.className = "quest" + (q.status === "done" ? " done" : "");
  el.dataset.id = q.id;

  if (reorderable) {
    const mv = document.createElement("div");
    mv.className = "q-move";
    const up = document.createElement("button");
    up.className = "mv-btn"; up.textContent = "▲"; up.title = "Omhoog";
    up.disabled = !canMove(q, -1);
    up.addEventListener("click", () => moveInOrder(q.id, -1));
    const down = document.createElement("button");
    down.className = "mv-btn"; down.textContent = "▼"; down.title = "Omlaag";
    down.disabled = !canMove(q, 1);
    down.addEventListener("click", () => moveInOrder(q.id, 1));
    mv.appendChild(maakHandvat(() => el));
    mv.appendChild(up); mv.appendChild(down);
    el.appendChild(mv);
  }

  const body = document.createElement("div");
  body.className = "body";

  const text = document.createElement("div");
  text.className = "text";
  text.textContent = q.text;
  text.contentEditable = "true";
  text.spellcheck = false;
  text.addEventListener("blur", () => editQuest(q.id, text.textContent));
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); text.blur(); }
  });
  body.appendChild(text);

  // Subtaken (stappen). Afvinken kan altijd; toevoegen/verwijderen in bewerkmodus.
  const subs = Array.isArray(q.sub) ? q.sub : [];
  if (subs.length || editMode) {
    if (subs.length) {
      const prog = document.createElement("div");
      prog.className = "sub-prog";
      const done = subs.filter(s => s.done).length;
      prog.textContent = `◔ ${done}/${subs.length}`;
      body.appendChild(prog);
    }
    const sbox = document.createElement("div");
    sbox.className = "subs";
    subs.forEach((s) => {
      const row = document.createElement("div");
      row.className = "sub" + (s.done ? " done" : "");
      const chk = document.createElement("button");
      chk.className = "sub-check";
      chk.textContent = s.done ? "☑" : "▢";
      chk.title = s.done ? "Ongedaan" : "Afvinken";
      chk.addEventListener("click", () => toggleSubtask(q.id, s.id));
      const st = document.createElement("div");
      st.className = "sub-text";
      st.textContent = s.text;
      st.contentEditable = "true";
      st.spellcheck = false;
      st.addEventListener("blur", () => editSubtask(q.id, s.id, st.textContent));
      st.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); st.blur(); } });
      row.appendChild(chk);
      row.appendChild(st);
      if (editMode) {
        const sdel = document.createElement("button");
        sdel.className = "sub-del";
        sdel.textContent = "✕";
        sdel.title = "Stap verwijderen";
        sdel.addEventListener("click", () => deleteSubtask(q.id, s.id));
        row.appendChild(sdel);
      }
      sbox.appendChild(row);
    });
    if (editMode) {
      const addf = document.createElement("form");
      addf.className = "sub-add";
      const inp = document.createElement("input");
      inp.placeholder = "Stap toevoegen...";
      inp.maxLength = 140;
      const ab = document.createElement("button");
      ab.type = "submit"; ab.textContent = "+"; ab.title = "Stap toevoegen";
      addf.addEventListener("submit", (ev) => {
        ev.preventDefault();
        if (inp.value.trim()) { addSubtask(q.id, inp.value); }
      });
      addf.appendChild(inp); addf.appendChild(ab);
      sbox.appendChild(addf);
    }
    body.appendChild(sbox);
  }

  // Questline kiezen (alleen in bewerkmodus): hang de quest onder een andere
  // questline, haal hem los, of maak ter plekke een nieuwe questline aan.
  if (editMode) {
    body.appendChild(renderQuestlinePicker(q));
  }

  const actions = document.createElement("div");
  actions.className = "actions";

  // terug-knop (alleen in bewerkmodus)
  if (editMode && STATUS_ORDER.indexOf(q.status) > 0) {
    const back = document.createElement("button");
    back.className = "q-btn back";
    back.textContent = "◀";
    back.title = "Terug";
    back.addEventListener("click", () => moveQuest(q.id, -1));
    actions.appendChild(back);
  }
  // vooruit-knop = hoofdactie (altijd zichtbaar): bij Actief = voltooien
  if (STATUS_ORDER.indexOf(q.status) < STATUS_ORDER.length - 1) {
    const fwd = document.createElement("button");
    fwd.className = "q-btn fwd";
    fwd.textContent = q.status === "active" ? "✓" : "▶";
    fwd.title = q.status === "active" ? "Voltooid" : "Volgende";
    fwd.addEventListener("click", () => moveQuest(q.id, +1));
    actions.appendChild(fwd);
  }
  // verwijderen (alleen in bewerkmodus)
  if (editMode) {
    const del = document.createElement("button");
    del.className = "q-btn del";
    del.textContent = "✕";
    del.title = "Verwijderen";
    del.addEventListener("click", () => {
      if (confirm("Quest verwijderen?")) deleteQuest(q.id);
    });
    actions.appendChild(del);
  }

  el.appendChild(body);
  // lege actie-kolom verbergen (bv. voltooide quest buiten bewerkmodus)
  if (actions.children.length) el.appendChild(actions);
  return el;
}

/* ---- Questline-beheer (sigil-vorm kiezen + hernoemen) ---- */
function setQuestlineSigil(line, name) {
  if (name) sigilsMap[line] = name;   // "" = terug naar automatisch
  else delete sigilsMap[line];
  saveSigils();
  renderQlManager();
  render();
}

function renameQuestline(oldName, newRaw) {
  const newName = (newRaw || "").trim();
  if (!newName || newName === oldName) { renderQlManager(); return; }
  for (const q of quests) if (q.tag === oldName) q.tag = newName;
  if (sigilsMap[oldName] != null) {
    sigilsMap[newName] = sigilsMap[oldName];
    delete sigilsMap[oldName];
  }
  save();
  saveSigils();
  renderQlManager();
  render();
}

function renderQlManager() {
  const wrap = document.getElementById("qlList");
  wrap.innerHTML = "";
  const lines = getQuestlines();
  if (lines.length === 0) {
    wrap.innerHTML = '<p class="menu-hint">Nog geen questlines. Maak er een met "Naam: quest".</p>';
    return;
  }
  for (const line of lines) {
    const row = document.createElement("div");
    row.className = "ql-row";

    const title = document.createElement("input");
    title.className = "ql-title-input";
    title.value = line;
    title.dataset.old = line;
    title.setAttribute("aria-label", "Titel questline");
    title.addEventListener("change", () => renameQuestline(title.dataset.old, title.value));

    // sigil-veld: tik erop en kies een emoji van je eigen toetsenbord
    const sigrow = document.createElement("div");
    sigrow.className = "ql-sigrow";

    const emoji = document.createElement("input");
    emoji.className = "ql-emoji-input";
    emoji.value = sigilsMap[line] || "";
    emoji.placeholder = "🏳";
    emoji.maxLength = 8;
    emoji.setAttribute("aria-label", "Sigil-emoji voor " + line);
    // direct opslaan terwijl je typt/kiest, zonder de hele lijst te herbouwen
    emoji.addEventListener("input", () => {
      const v = emoji.value.trim();
      if (v) sigilsMap[line] = v; else delete sigilsMap[line];
      saveSigils();
      render();
    });

    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "pixel-btn small";
    clear.textContent = "wis";
    clear.title = "Geen icoon";
    clear.addEventListener("click", () => {
      emoji.value = "";
      delete sigilsMap[line];
      saveSigils();
      render();
    });

    sigrow.appendChild(emoji);
    sigrow.appendChild(clear);

    row.appendChild(title);
    row.appendChild(sigrow);
    wrap.appendChild(row);
  }
}

/* ---- Export / Import ---- */
function exportData() {
  const payload = {
    version: 3,
    quests,
    daily: { day: dailyDay, items: daily },
    sigils: sigilsMap,
    theme: localStorage.getItem(THEME_KEY) || DEFAULT_THEME,
    fscale: localStorage.getItem(FSCALE_KEY) || "m",
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const date = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `questlog-backup-${date}.json`;
  a.click();
  URL.revokeObjectURL(url);
  try { localStorage.setItem(EXPORT_KEY, String(Date.now())); } catch (e) {}
  hideBackupTip();
}

function importData(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (Array.isArray(data)) {
        quests = data;                       // oud formaat (alleen quests)
      } else if (data && Array.isArray(data.quests)) {
        quests = data.quests;                // nieuw formaat
        // journal/character/ladder uit oudere backups negeren we: die
        // onderdelen bestaan niet meer.
        if (data.daily && Array.isArray(data.daily.items)) {
          daily = data.daily.items;
          dailyDay = typeof data.daily.day === "string" ? data.daily.day : todayKey();
          saveDaily();
        }
        if (data.sigils && typeof data.sigils === "object") {
          sigilsMap = data.sigils;
          saveSigils();
        }
        if (data.theme) applyTheme(data.theme);
        if (data.fscale) applyFontSize(data.fscale);
      } else {
        throw new Error("Ongeldig bestand");
      }
      save();
      render();
      renderDaily();
      alert("Backup geïmporteerd!");
    } catch (e) {
      alert("Kon backup niet lezen: " + e.message);
    }
  };
  reader.readAsText(file);
}

/* ============================================================
   PAGINA-NAVIGATIE
   ============================================================ */
const PAGES = {
  quests: { title: "QuestLog" },
  daily:  { title: "Vandaag" },
};
let currentPage = "quests";

function showPage(name) {
  if (!PAGES[name]) name = "quests";
  currentPage = name;
  for (const p of Object.keys(PAGES)) {
    const sec = document.getElementById("page-" + p);
    if (sec) sec.classList.toggle("hidden", p !== name);
  }
  document.querySelectorAll(".navbtn").forEach((b) =>
    b.classList.toggle("active", b.dataset.page === name));
  const t = document.getElementById("appTitle");
  if (t) t.textContent = PAGES[name].title;
  document.body.dataset.page = name;   // gereedschapsbalk alleen bij Quests
  try { localStorage.setItem(PAGE_KEY, name); } catch (e) {}
  if (name === "daily") renderDaily();
  window.scrollTo(0, 0);
}

/* ============================================================
   VANDAAG (dagelijks lijstje)
   ============================================================ */
// 's Ochtends zet je hier neer wat je die dag wilt doen. Bij de eerste
// opening op een nieuwe dag verdwijnt wat af is; wat je niet afvinkte
// schuift mee naar vandaag.
let daily = [];        // { id, text, done }
let dailyDay = "";     // de dag waar de lijst nu bij hoort (JJJJ-MM-DD)

// Lokale datum, niet UTC: anders verspringt de dag midden in de nacht.
function todayKey() {
  const d = new Date();
  return d.getFullYear() + "-" +
    String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
}

function loadDaily() {
  try {
    const raw = localStorage.getItem(DAILY_KEY);
    const data = raw ? JSON.parse(raw) : null;
    daily = data && Array.isArray(data.items) ? data.items : [];
    dailyDay = data && typeof data.day === "string" ? data.day : "";
  } catch (e) { daily = []; dailyDay = ""; }
  rolloverDaily();
}

function saveDaily() {
  try { localStorage.setItem(DAILY_KEY, JSON.stringify({ day: dailyDay, items: daily })); }
  catch (e) {}
}

// Nieuwe dag: afgevinkte items eraf, de rest schuift mee.
function rolloverDaily() {
  const d = todayKey();
  if (dailyDay === d) return;
  daily = daily.filter((it) => !it.done);
  dailyDay = d;
  saveDaily();
}

function addDailyItem(raw) {
  const text = (raw || "").trim();
  if (!text) return;
  rolloverDaily();
  daily.push({ id: "d" + (uid++).toString(36), text, done: false });
  saveDaily();
  renderDaily();
}

function toggleDailyItem(id) {
  const it = daily.find((x) => x.id === id);
  if (!it) return;
  it.done = !it.done;
  saveDaily();
  renderDaily();
  if (it.done) celebrate();
}

function editDailyItem(id, newText) {
  const it = daily.find((x) => x.id === id);
  if (!it) return;
  const t = newText.trim();
  if (t) it.text = t;   // lege tekst negeren
  saveDaily();
}

function deleteDailyItem(id) {
  daily = daily.filter((x) => x.id !== id);
  saveDaily();
  renderDaily();
}

const DAGEN = ["zondag", "maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"];
const MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni",
                 "juli", "augustus", "september", "oktober", "november", "december"];

function dailyDateLabel() {
  const d = new Date();
  return DAGEN[d.getDay()] + " " + d.getDate() + " " + MAANDEN[d.getMonth()];
}

function renderDaily() {
  rolloverDaily();
  const wrap = document.getElementById("dailyList");
  if (!wrap) return;

  const dateEl = document.getElementById("dailyDate");
  if (dateEl) {
    const af = daily.filter((it) => it.done).length;
    dateEl.textContent = dailyDateLabel() + (daily.length ? "   " + af + "/" + daily.length : "");
  }

  wrap.innerHTML = "";
  if (!daily.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "Nog niets voor vandaag.\n\nZet hier 's ochtends neer\nwat je vandaag wilt doen.";
    wrap.appendChild(empty);
    return;
  }

  daily.forEach((it) => {
    const el = document.createElement("div");
    el.className = "quest" + (it.done ? " done" : "");
    el.dataset.id = it.id;

    const body = document.createElement("div");
    body.className = "body";
    const text = document.createElement("div");
    text.className = "text";
    text.textContent = it.text;
    text.contentEditable = "true";
    text.spellcheck = false;
    text.addEventListener("blur", () => editDailyItem(it.id, text.textContent));
    text.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); text.blur(); }
    });
    body.appendChild(text);
    el.appendChild(body);

    const actions = document.createElement("div");
    actions.className = "actions";

    const chk = document.createElement("button");
    chk.className = "q-btn fwd";
    chk.textContent = it.done ? "↺" : "✓";
    chk.title = it.done ? "Toch niet gedaan" : "Gedaan";
    chk.addEventListener("click", () => toggleDailyItem(it.id));
    actions.appendChild(chk);

    const del = document.createElement("button");
    del.className = "q-btn del";
    del.textContent = "✕";
    del.title = "Verwijderen";
    del.addEventListener("click", () => deleteDailyItem(it.id));
    actions.appendChild(del);

    el.appendChild(actions);
    wrap.appendChild(el);
  });
}
/* ---- Events ---- */
document.getElementById("newForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("newInput");
  addQuest(input.value);
  input.value = "";
  input.blur();
});

document.getElementById("tabs").addEventListener("click", (e) => {
  const tab = e.target.closest(".tab");
  if (!tab) return;
  currentTab = tab.dataset.status;
  render();
});

document.getElementById("bottomnav").addEventListener("click", (e) => {
  const b = e.target.closest(".navbtn");
  if (b) showPage(b.dataset.page);
});

document.getElementById("editBtn").addEventListener("click", () => {
  editMode = !editMode;
  document.getElementById("editBtn").classList.toggle("active", editMode);
  render();
});
document.getElementById("searchBtn").addEventListener("click", toggleSearch);
document.getElementById("searchInput").addEventListener("input", (e) => {
  searchQuery = e.target.value.trim();
  render();
});
document.getElementById("backupNow").addEventListener("click", exportData);
document.getElementById("backupDismiss").addEventListener("click", () => {
  try { localStorage.setItem(SNOOZE_KEY, String(Date.now())); } catch (e) {}
  hideBackupTip();
});

document.getElementById("dailyForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = document.getElementById("dailyInput");
  addDailyItem(inp.value);
  inp.value = "";
  inp.blur();
});

const menu = document.getElementById("menu");
document.getElementById("menuBtn").addEventListener("click", () => menu.classList.remove("hidden"));
document.getElementById("closeMenu").addEventListener("click", () => menu.classList.add("hidden"));
menu.addEventListener("click", (e) => { if (e.target === menu) menu.classList.add("hidden"); });

document.getElementById("themeBtn").addEventListener("click", cycleTheme);
document.getElementById("fontBtn").addEventListener("click", cycleFontSize);

const qlManager = document.getElementById("qlManager");
document.getElementById("qlBtn").addEventListener("click", () => {
  menu.classList.add("hidden");
  renderQlManager();
  qlManager.classList.remove("hidden");
});
document.getElementById("closeQl").addEventListener("click", () => qlManager.classList.add("hidden"));
qlManager.addEventListener("click", (e) => { if (e.target === qlManager) qlManager.classList.add("hidden"); });

document.getElementById("exportBtn").addEventListener("click", exportData);
document.getElementById("importBtn").addEventListener("click", () => document.getElementById("importFile").click());
document.getElementById("importFile").addEventListener("change", (e) => {
  if (e.target.files[0]) importData(e.target.files[0]);
});
document.getElementById("clearDone").addEventListener("click", () => {
  if (confirm("Alle voltooide quests verwijderen?")) {
    quests = quests.filter(q => q.status !== "done");
    save();
    render();
    menu.classList.add("hidden");
  }
});

/* ---- Service worker ---- */
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

/* ---- Start ---- */
applyTheme(localStorage.getItem(THEME_KEY) || DEFAULT_THEME);
applyFontSize(localStorage.getItem(FSCALE_KEY) || "m");
loadSigils();
load();
loadDaily();
// eenmalig: opslag van de verwijderde onderdelen opruimen
for (const k of OUDE_KEYS) { try { localStorage.removeItem(k); } catch (e) {} }
if (!localStorage.getItem(FIRSTUSE_KEY)) {
  try { localStorage.setItem(FIRSTUSE_KEY, String(Date.now())); } catch (e) {}
}
render();
showPage(localStorage.getItem(PAGE_KEY) || "quests");
checkBackupReminder();
