/* ===== QuestLog ===== */
const STORAGE_KEY = "questlog.v1";
const SIGIL_KEY = "questlog.sigils";    // { questline-naam: emoji }
const JOURNAL_KEY = "questlog.journal"; // dagboek-entries
const CHAR_KEY = "questlog.character";  // heldenblad
const LADDER_KEY = "questlog.ladder";   // angstladder (exposure-ladder)
const PAGE_KEY = "questlog.page";       // laatst geopende pagina
const SORT_KEY = "questlog.sort";       // sorteermodus per tab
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
let sortMode = { active: "manual", open: "manual", done: "recent" };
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

  updateSortLabel();
  const mode = sortMode[currentTab] || "manual";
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
    group.appendChild(renderQuestlineHeader(tag));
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

/* ---- Sorteren (modus per tab) ---- */
const SORT_OPTIONS = { active: ["manual", "questline"], open: ["manual", "questline"], done: ["recent", "questline"] };
const SORT_LABEL = { manual: "Handmatig", questline: "Questline", recent: "Laatst voltooid" };
function loadSort() {
  try { const r = localStorage.getItem(SORT_KEY); if (r) Object.assign(sortMode, JSON.parse(r)); } catch (e) {}
}
function saveSort() { try { localStorage.setItem(SORT_KEY, JSON.stringify(sortMode)); } catch (e) {} }
function cycleSort() {
  const opts = SORT_OPTIONS[currentTab] || ["manual"];
  const cur = sortMode[currentTab] || opts[0];
  sortMode[currentTab] = opts[(opts.indexOf(cur) + 1) % opts.length];
  saveSort();
  render();
}
function updateSortLabel() {
  const el = document.getElementById("sortName");
  if (el) el.textContent = SORT_LABEL[sortMode[currentTab] || "manual"];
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

function renderQuestlineHeader(line) {
  const h = document.createElement("div");
  h.className = "ql-header";
  const emoji = sigilsMap[line];
  h.innerHTML = `<span class="ql-emoji"></span><span class="ql-name"></span>`;
  const em = h.querySelector(".ql-emoji");
  if (emoji) em.textContent = emoji;
  else em.remove();
  h.querySelector(".ql-name").textContent = line;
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
    version: 2,
    quests,
    journal,
    character,
    ladder,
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
        if (Array.isArray(data.journal)) { journal = data.journal; saveJournal(); }
        if (data.character && typeof data.character === "object") {
          character = Object.assign({}, CHAR_DEFAULT, data.character);
          saveCharacter();
        }
        if (Array.isArray(data.ladder)) { ladder = data.ladder; saveLadder(); }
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
      renderJournal();
      renderCharacter();
      renderLadder();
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
  quests:    { title: "QuestLog" },
  journal:   { title: "Journal" },
  character: { title: "Karakter" },
  ladder:    { title: "Angstladder" },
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
  if (name === "journal") { renderJournalMoodRow(); renderJournal(); }
  if (name === "character") renderCharacter();
  if (name === "ladder") renderLadder();
  window.scrollTo(0, 0);
}

/* ============================================================
   JOURNAL (dagboek)
   ============================================================ */
let journal = [];
let journalMood = "";   // gekozen stemming voor de nieuwe notitie

// Emoties om bij een verhaal/gedachte te kiezen (optioneel)
const MOODS = ["😊","😌","🥰","😄","🤩","🙏","😎","🤔","😐","😴","😢","😞","😟","😣","😤","😡","😰","🤯","🥳","❤️"];

function renderMoodPicker(target, selected, onPick) {
  target.innerHTML = "";
  MOODS.forEach((m) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mood-btn" + (m === selected ? " sel" : "");
    b.textContent = m;
    b.addEventListener("click", () => onPick(m === selected ? "" : m));
    target.appendChild(b);
  });
  const clr = document.createElement("button");
  clr.type = "button";
  clr.className = "mood-clear";
  clr.textContent = "geen";
  clr.addEventListener("click", () => onPick(""));
  target.appendChild(clr);
}

function loadJournal() {
  try { const r = localStorage.getItem(JOURNAL_KEY); journal = r ? JSON.parse(r) : []; }
  catch (e) { journal = []; }
}
function saveJournal() {
  try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(journal)); } catch (e) {}
}
function addJournalEntry(text, mood) {
  const t = text.trim();
  if (!t) return;
  journal.unshift({ id: newId(), ts: Date.now(), text: t, mood: mood || "" });
  saveJournal();
  renderJournal();
}
function setEntryMood(id, mood) {
  const e = journal.find(x => x.id === id);
  if (!e) return;
  e.mood = mood || "";
  saveJournal();
  renderJournal();
}
function editJournalEntry(id, text) {
  const e = journal.find(x => x.id === id);
  if (!e) return;
  const t = text.trim();
  if (t) e.text = t;
  else journal = journal.filter(x => x.id !== id);
  saveJournal();
}
function deleteJournalEntry(id) {
  journal = journal.filter(x => x.id !== id);
  saveJournal();
  renderJournal();
}
function fmtDate(ts) {
  const d = new Date(ts);
  const days = ["zo", "ma", "di", "wo", "do", "vr", "za"];
  const mon = ["jan", "feb", "mrt", "apr", "mei", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${days[d.getDay()]} ${d.getDate()} ${mon[d.getMonth()]} ${d.getFullYear()} · ${hh}:${mm}`;
}
function renderJournal() {
  const wrap = document.getElementById("journalList");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (journal.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Nog geen notities.\nSchrijf je eerste gedachte op.";
    wrap.appendChild(empty);
    return;
  }
  for (const e of journal) {
    const card = document.createElement("div");
    card.className = "jentry";

    const head = document.createElement("div");
    head.className = "jdate";
    const left = document.createElement("span");
    left.className = "jdate-left";
    // stemming-badge: tik om te kiezen/wijzigen
    const mood = document.createElement("button");
    mood.type = "button";
    mood.className = "jmood" + (e.mood ? "" : " empty");
    mood.textContent = e.mood || "＋";
    mood.title = "Stemming";
    mood.addEventListener("click", () => {
      const open = card.querySelector(".mood-row.inline");
      if (open) { open.remove(); return; }
      const picker = document.createElement("div");
      picker.className = "mood-row inline";
      renderMoodPicker(picker, e.mood || "", (m) => setEntryMood(e.id, m));
      card.insertBefore(picker, body);
    });
    const lbl = document.createElement("span");
    lbl_set(lbl, fmtDate(e.ts));
    left.appendChild(mood);
    left.appendChild(lbl);
    const del = document.createElement("button");
    del.className = "q-btn del jdel";
    del.textContent = "✕";
    del.title = "Verwijderen";
    del.addEventListener("click", () => { if (confirm("Notitie verwijderen?")) deleteJournalEntry(e.id); });
    head.appendChild(left);
    head.appendChild(del);

    const body = document.createElement("div");
    body.className = "jtext";
    body.textContent = e.text;
    body.contentEditable = "true";
    body.spellcheck = false;
    body.addEventListener("blur", () => editJournalEntry(e.id, body.textContent));

    card.appendChild(head);
    card.appendChild(body);
    wrap.appendChild(card);
  }
}
function lbl_set(el, text) { el.textContent = text; }

/* ============================================================
   KARAKTER (heldenblad — simpele start)
   ============================================================ */
const CHAR_DEFAULT = {
  emoji: "🧙", name: "", title: "", about: "",
  talents: [], pitfalls: [], hobbies: [], sports: [],
  favFood: "", favColor: "",
  // Big Five (0–5). Vooringevuld met Simons eigen scores; vrij aanpasbaar.
  bigfive: { openness: 5, conscientiousness: 3, extraversion: 4, agreeableness: 5, neuroticism: 4 },
};
// Big Five-persoonlijkheidstrekken (Nederlandse labels)
const BIGFIVE = [
  { key: "openness",          name: "Openheid" },
  { key: "conscientiousness", name: "Zorgvuldigheid" },
  { key: "extraversion",      name: "Extraversie" },
  { key: "agreeableness",     name: "Vriendelijkheid" },
  { key: "neuroticism",       name: "Neuroticisme" },
];
let character = null;
function loadCharacter() {
  try {
    const r = localStorage.getItem(CHAR_KEY);
    character = Object.assign({}, CHAR_DEFAULT, r ? JSON.parse(r) : {});
  } catch (e) { character = Object.assign({}, CHAR_DEFAULT); }
  // migratie van oude velden
  if (Array.isArray(character.skills) && character.skills.length && (!character.talents || !character.talents.length)) {
    character.talents = character.skills;
  }
  if (!character.bigfive || typeof character.bigfive !== "object") {
    character.bigfive = Object.assign({}, CHAR_DEFAULT.bigfive);
  }
}
function saveCharacter() {
  try { localStorage.setItem(CHAR_KEY, JSON.stringify(character)); } catch (e) {}
}
function charInput(value, placeholder, cls, onChange) {
  const i = document.createElement("input");
  i.className = cls;
  i.value = value || "";
  i.placeholder = placeholder;
  i.addEventListener("change", () => onChange(i.value.trim()));
  return i;
}
function charSection(titleText, contentEl) {
  const sec = document.createElement("div");
  sec.className = "char-sec";
  const h = document.createElement("div");
  h.className = "char-sec-title";
  h.textContent = titleText;
  sec.appendChild(h);
  sec.appendChild(contentEl);
  return sec;
}
function charAbout() {
  const ta = document.createElement("textarea");
  ta.className = "char-about";
  ta.rows = 4;
  ta.value = character.about || "";
  ta.placeholder = "Schrijf iets over jezelf...";
  ta.addEventListener("change", () => { character.about = ta.value.trim(); saveCharacter(); });
  return ta;
}
function charList(key) {
  const box = document.createElement("div");
  box.className = "char-list";
  if (!Array.isArray(character[key])) character[key] = [];
  const items = character[key];

  items.forEach((val, idx) => {
    const row = document.createElement("div");
    row.className = "char-item";
    const txt = document.createElement("div");
    txt.className = "char-item-text";
    txt.textContent = val;
    txt.contentEditable = "true";
    txt.spellcheck = false;
    txt.addEventListener("blur", () => {
      const t = txt.textContent.trim();
      if (t) { items[idx] = t; saveCharacter(); }
      else { items.splice(idx, 1); saveCharacter(); renderCharacter(); }
    });
    const del = document.createElement("button");
    del.className = "q-btn del";
    del.textContent = "✕";
    del.title = "Verwijderen";
    del.addEventListener("click", () => { items.splice(idx, 1); saveCharacter(); renderCharacter(); });
    row.appendChild(txt);
    row.appendChild(del);
    box.appendChild(row);
  });

  const add = document.createElement("form");
  add.className = "char-add";
  const inp = document.createElement("input");
  inp.placeholder = "Toevoegen...";
  inp.maxLength = 120;
  const btn = document.createElement("button");
  btn.type = "submit";
  btn.className = "pixel-btn add";
  btn.textContent = "+";
  add.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const v = inp.value.trim();
    if (v) { items.push(v); saveCharacter(); renderCharacter(); }
  });
  add.appendChild(inp);
  add.appendChild(btn);
  box.appendChild(add);
  return box;
}
function charKV() {
  const box = document.createElement("div");
  box.className = "char-kv";
  box.appendChild(charInput(character.favFood, "Lievelingseten", "char-kv-input",
    (v) => { character.favFood = v; saveCharacter(); }));
  box.appendChild(charInput(character.favColor, "Lievelingskleur", "char-kv-input",
    (v) => { character.favColor = v; saveCharacter(); }));
  return box;
}
function charBigFive() {
  const box = document.createElement("div");
  box.className = "char-bigfive";
  const bf = character.bigfive || (character.bigfive = {});
  BIGFIVE.forEach((tr) => {
    const row = document.createElement("div");
    row.className = "bf-row";
    const lbl = document.createElement("div");
    lbl.className = "bf-label";
    lbl.textContent = tr.name;
    const bar = document.createElement("div");
    bar.className = "bf-bar";
    const val = Math.max(0, Math.min(5, bf[tr.key] || 0));
    for (let i = 1; i <= 5; i++) {
      const seg = document.createElement("button");
      seg.type = "button";
      seg.className = "bf-seg" + (i <= val ? " on" : "");
      seg.setAttribute("aria-label", tr.name + " " + i);
      seg.addEventListener("click", () => {
        bf[tr.key] = (val === i ? i - 1 : i);   // zelfde segment nogmaals = eentje lager
        saveCharacter();
        renderCharacter();
      });
      bar.appendChild(seg);
    }
    row.appendChild(lbl);
    row.appendChild(bar);
    box.appendChild(row);
  });
  return box;
}
function renderCharacter() {
  const wrap = document.getElementById("characterPage");
  if (!wrap) return;
  wrap.innerHTML = "";

  // Kop: avatar + naam + epitheton
  const head = document.createElement("div");
  head.className = "char-head";
  const av = document.createElement("button");
  av.className = "char-emoji";
  av.textContent = character.emoji || "🧙";
  av.title = "Kies avatar-emoji";
  av.addEventListener("click", () => {
    const v = prompt("Avatar-emoji:", character.emoji || "🧙");
    if (v !== null) { character.emoji = v.trim() || "🧙"; saveCharacter(); renderCharacter(); }
  });
  const names = document.createElement("div");
  names.className = "char-names";
  names.appendChild(charInput(character.name, "Je naam", "char-name",
    (v) => { character.name = v; saveCharacter(); }));
  names.appendChild(charInput(character.title, "Epitheton (bv. de Bouwheer)", "char-title",
    (v) => { character.title = v; saveCharacter(); }));
  head.appendChild(av);
  head.appendChild(names);
  wrap.appendChild(head);

  wrap.appendChild(charSection("Over mij", charAbout()));
  wrap.appendChild(charSection("Talenten", charList("talents")));
  wrap.appendChild(charSection("Valkuilen", charList("pitfalls")));
  wrap.appendChild(charSection("Hobby's", charList("hobbies")));
  wrap.appendChild(charSection("Sporten", charList("sports")));
  wrap.appendChild(charSection("Voorkeuren", charKV()));
  wrap.appendChild(charSection("Big Five", charBigFive()));
}

/* ============================================================
   ANGSTLADDER (exposure-ladder: hiërarchie + turven + reflectie)
   ============================================================ */
let ladder = [];
let ladderEdit = false;
const ladderOpen = new Set();   // welke sporten staan uitgeklapt (niet bewaard)

function loadLadder() {
  try { const r = localStorage.getItem(LADDER_KEY); ladder = r ? JSON.parse(r) : []; }
  catch (e) { ladder = []; }
}
function saveLadder() {
  try { localStorage.setItem(LADDER_KEY, JSON.stringify(ladder)); } catch (e) {}
}
function addRung(text) {
  const t = text.trim();
  if (!t) return;
  ladder.unshift({ id: newId(), text: t, logs: [] });
  saveLadder();
  renderLadder();
}
function editRung(id, text) {
  const r = ladder.find(x => x.id === id);
  if (!r) return;
  const t = text.trim();
  if (t) r.text = t;
  saveLadder();
}
function deleteRung(id) {
  ladder = ladder.filter(x => x.id !== id);
  ladderOpen.delete(id);
  saveLadder();
  renderLadder();
}
function moveRung(id, dir) {
  const i = ladder.findIndex(x => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ladder.length) return;
  const tmp = ladder[i]; ladder[i] = ladder[j]; ladder[j] = tmp;
  saveLadder();
  renderLadder();
}
function logExposure(id) {
  const r = ladder.find(x => x.id === id);
  if (!r) return;
  if (!Array.isArray(r.logs)) r.logs = [];
  const log = { id: newId(), ts: Date.now(), note: "" };
  r.logs.unshift(log);
  ladderOpen.add(id);          // klap geschiedenis open
  saveLadder();
  renderLadder();
  // focus het verse reflectieveld
  const field = document.querySelector(`[data-log="${log.id}"]`);
  if (field) { field.focus(); }
}
function editLog(rungId, logId, note) {
  const r = ladder.find(x => x.id === rungId);
  if (!r || !Array.isArray(r.logs)) return;
  const l = r.logs.find(x => x.id === logId);
  if (!l) return;
  l.note = note.trim();
  saveLadder();
}
function deleteLog(rungId, logId) {
  const r = ladder.find(x => x.id === rungId);
  if (!r || !Array.isArray(r.logs)) return;
  r.logs = r.logs.filter(x => x.id !== logId);
  saveLadder();
  renderLadder();
}

// turfjes: groepjes van 5, vijfde streept de vorige vier door
function renderTally(n) {
  const wrap = document.createElement("div");
  wrap.className = "tally";
  if (!n) {
    const z = document.createElement("span");
    z.className = "tally-none";
    z.textContent = "nog niet aangedurfd";
    wrap.appendChild(z);
    return wrap;
  }
  let left = n;
  while (left > 0) {
    const g = Math.min(5, left);
    const group = document.createElement("div");
    group.className = "tally-group";
    for (let i = 0; i < Math.min(4, g); i++) {
      const b = document.createElement("span");
      b.className = "tally-bar";
      group.appendChild(b);
    }
    if (g === 5) {
      const s = document.createElement("span");
      s.className = "tally-strike";
      group.appendChild(s);
    }
    wrap.appendChild(group);
    left -= g;
  }
  const cnt = document.createElement("span");
  cnt.className = "tally-count";
  cnt.textContent = "×" + n;
  wrap.appendChild(cnt);
  return wrap;
}

function renderLadder() {
  const wrap = document.getElementById("ladderList");
  if (!wrap) return;
  // bewerkknop-status
  const eb = document.getElementById("ladderEditBtn");
  if (eb) eb.classList.toggle("active", ladderEdit);

  wrap.innerHTML = "";
  if (ladder.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Je angstladder is nog leeg.\n\nZet hier dingen die je spannend vindt,\nvan een beetje naar heel eng.\nVink af telkens als je het aandurft\nen schrijf hoe het ging.";
    wrap.appendChild(empty);
    return;
  }

  ladder.forEach((r, idx) => {
    const logs = Array.isArray(r.logs) ? r.logs : [];
    const card = document.createElement("div");
    card.className = "rung";

    // bovenrij: (pijltjes) · nummer · tekst · acties
    const top = document.createElement("div");
    top.className = "rung-top";

    if (ladderEdit) {
      const mv = document.createElement("div");
      mv.className = "q-move";
      const up = document.createElement("button");
      up.className = "mv-btn"; up.textContent = "▲"; up.title = "Omhoog";
      up.disabled = idx === 0;
      up.addEventListener("click", () => moveRung(r.id, -1));
      const down = document.createElement("button");
      down.className = "mv-btn"; down.textContent = "▼"; down.title = "Omlaag";
      down.disabled = idx === ladder.length - 1;
      down.addEventListener("click", () => moveRung(r.id, 1));
      mv.appendChild(up); mv.appendChild(down);
      top.appendChild(mv);
    }

    const num = document.createElement("div");
    num.className = "rung-num";
    num.textContent = (idx + 1);   // 1 bovenaan, oplopend naar onderen
    top.appendChild(num);

    const main = document.createElement("div");
    main.className = "rung-main";

    const text = document.createElement("div");
    text.className = "rung-text";
    text.textContent = r.text;
    text.contentEditable = "true";
    text.spellcheck = false;
    text.addEventListener("blur", () => editRung(r.id, text.textContent));
    text.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); text.blur(); } });
    main.appendChild(text);

    // turfjes + (uitklap-hint)
    const meta = document.createElement("button");
    meta.className = "rung-meta";
    meta.type = "button";
    meta.appendChild(renderTally(logs.length));
    if (logs.length) {
      const chev = document.createElement("span");
      chev.className = "rung-chev";
      chev.textContent = ladderOpen.has(r.id) ? "▾" : "▸";
      meta.appendChild(chev);
    }
    meta.addEventListener("click", () => {
      if (!logs.length) return;
      if (ladderOpen.has(r.id)) ladderOpen.delete(r.id); else ladderOpen.add(r.id);
      renderLadder();
    });
    main.appendChild(meta);

    top.appendChild(main);

    const actions = document.createElement("div");
    actions.className = "rung-actions";
    const did = document.createElement("button");
    did.className = "rung-did";
    did.textContent = "✓";
    did.title = "Aangedurfd";
    did.addEventListener("click", () => logExposure(r.id));
    actions.appendChild(did);
    if (ladderEdit) {
      const del = document.createElement("button");
      del.className = "q-btn del";
      del.textContent = "✕";
      del.title = "Verwijderen";
      del.addEventListener("click", () => { if (confirm("Deze stap van de ladder verwijderen?")) deleteRung(r.id); });
      actions.appendChild(del);
    }
    top.appendChild(actions);
    card.appendChild(top);

    // geschiedenis (reflecties)
    if (ladderOpen.has(r.id) && logs.length) {
      const hist = document.createElement("div");
      hist.className = "rung-hist";
      logs.forEach((l) => {
        const row = document.createElement("div");
        row.className = "rlog";
        const head = document.createElement("div");
        head.className = "rlog-head";
        const date = document.createElement("span");
        date.className = "rlog-date";
        date.textContent = fmtDate(l.ts);
        const ldel = document.createElement("button");
        ldel.className = "q-btn del rlog-del";
        ldel.textContent = "✕";
        ldel.title = "Deze keer verwijderen";
        ldel.addEventListener("click", () => { if (confirm("Deze beurt verwijderen?")) deleteLog(r.id, l.id); });
        head.appendChild(date);
        head.appendChild(ldel);
        const note = document.createElement("textarea");
        note.className = "rlog-note";
        note.rows = 2;
        note.dataset.log = l.id;
        note.value = l.note || "";
        note.placeholder = "Knap dat je dit deed. Hoe ging het?";
        note.addEventListener("change", () => editLog(r.id, l.id, note.value));
        note.addEventListener("blur", () => editLog(r.id, l.id, note.value));
        row.appendChild(head);
        row.appendChild(note);
        hist.appendChild(row);
      });
      card.appendChild(hist);
    }

    wrap.appendChild(card);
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

document.getElementById("sortBtn").addEventListener("click", cycleSort);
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

function renderJournalMoodRow() {
  const row = document.getElementById("journalMoodRow");
  if (!row) return;
  renderMoodPicker(row, journalMood, (m) => { journalMood = m; renderJournalMoodRow(); });
}
document.getElementById("journalForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const ta = document.getElementById("journalInput");
  addJournalEntry(ta.value, journalMood);
  ta.value = "";
  journalMood = "";
  renderJournalMoodRow();
  ta.blur();
});

document.getElementById("ladderForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = document.getElementById("ladderInput");
  addRung(inp.value);
  inp.value = "";
  inp.blur();
});
document.getElementById("ladderEditBtn").addEventListener("click", () => {
  ladderEdit = !ladderEdit;
  renderLadder();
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
loadSort();
loadSigils();
load();
loadJournal();
loadCharacter();
loadLadder();
if (!localStorage.getItem(FIRSTUSE_KEY)) {
  try { localStorage.setItem(FIRSTUSE_KEY, String(Date.now())); } catch (e) {}
}
render();
showPage(localStorage.getItem(PAGE_KEY) || "quests");
checkBackupReminder();
