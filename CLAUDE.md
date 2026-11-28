# QuestLog: werkafspraken

Statische PWA (geen build-stap, geen dependencies): `index.html`, `styles.css`, `app.js`,
`sw.js`, `manifest.webmanifest`. Eén stijl: Oblivion (de andere thema's zijn in nov 2026 bewust verwijderd). Taal van de interface én van de code-commentaren: Nederlands.

## Harde regels
- **De repo is publiek.** Nooit echte quests, namen of andere persoonlijke inhoud in de code,
  testdata, commits of screenshots zetten. Gebruikersdata leeft alleen in `localStorage` en
  komt binnen via *Backup terugzetten*. Gebruik bij testen neutrale voorbeelden ("Heg snoeien").
- **Gedeeld domein.** De app draait op `simonbaijens.github.io/questlog/`; andere projecten
  op hetzelfde domein delen `localStorage` en de Cache Storage. Daarom:
  - alle opslagsleutels beginnen met `questlog.`;
  - `sw.js` ruimt alleen caches op die met `questlog-` beginnen.
- **Opslagformaat blijft achterwaarts leesbaar.** `questlog.v1` is een array van
  `{ id, text, tag, status: "open"|"active"|"done", doneAt?, sub?: [{ id, text, done }],
  repeat?: { freq: "day"|"workday"|"week"|"2week"|"month"|"year", wd?, md?, nth?, mo? },
  until?: "JJJJ-MM-DD", lastCopy? }` (zie het commentaar boven `FREQS` in app.js).
  Een herhalende quest met `until` "slaapt": hij staat niet in de lijsten (wel onder
  *Komt terug*) en telt niet mee in `normalizeOrder`/tellers; `wakeRecurring()` haalt hem op
  die dag terug naar Actief en op Vandaag.
  Vandaag: `questlog.daily` = `{ day, items: [{ id, text, done, questId?, prevStatus? }] }`.
  Verder: `questlog.collapsed` (ingeklapte questlines) en `questlog.morning` (dag van het
  laatste ochtendmoment).
  Import (`importData`) moet ook oude backups (v1 = kale array, v2/v3 met journal e.d.) blijven
  slikken; alles gaat door `sanitizeQuests` / `sanitizeDaily`.

## Publiceren
Push naar `main` = binnen ~2 minuten live via GitHub Pages. Daarna controleren op de live url.
- De service worker haalt app-bestanden *network-first* op (met 3 s time-out naar de cache),
  dus een gewone herlaadbeurt toont de nieuwe versie.
- Verhoog `CACHE` in `sw.js` als fonts, iconen of de `ASSETS`-lijst veranderen.

## Testen
Lokaal: `python -m http.server 8123` in deze map. Gebaren (vegen, vasthouden-en-slepen) zijn te
testen door `PointerEvent`s met `pointerType: "touch"` op een `.card` te dispatchen; houd voor
slepen eerst > 380 ms vast (`LONGPRESS_MS`). Na een veeg of sleep wordt de klik 350 ms
onderdrukt; wacht dus even tussen twee testgebaren.

## Opbouw van app.js
State (`quests`, `daily`, `sigils`) → acties (`changeStatus`, `deleteQuest`, ...) → `render()`
bouwt de lijsten opnieuw op. Destructieve acties lopen via `undoable(msg, fn)` (snapshot +
toast met *Ongedaan maken*). Details bewerken gebeurt in het paneel (`openSheet(build)`);
na een wijziging bouwt `refreshSheet()` het paneel opnieuw op. Doe dat níet vanuit een
`change`-event van een tekstveld, anders gaat de tik op een knop verloren.
