# QuestLog 🗡️

Een minimalistische 8-bit fantasy **questlog / todolijst** als PWA. Werkt offline,
slaat alles lokaal op je toestel op, geen account, geen server.

## Wat het kan
- Drie statussen: **⚔ Actief**, **📜 Open**, **🏆 Voltooid**
- Quest met één tik verschuiven: `◀` terug, `▶` / `✓` vooruit (Open → Actief → Voltooid)
- **Questlines** (zoals Skyrim-guilds): typ `Ramen: nieuwe kozijnen` en de quest komt
  onder de gekleurde questline-kop *Ramen* te staan. Elke questline krijgt een eigen kleur.
- Quest-tekst bewerken: tik op de tekst en typ. Enter of ergens anders tikken = opslaan.
- Verwijderen met `✕`
- Backup: menu (☰) → exporteren/importeren als `.json`

## Lokaal bekijken (op je computer)
Een PWA met service worker moet via http(s) draaien, niet als `file://`:

```bash
cd questlog
python3 -m http.server 8000
```
Open dan http://localhost:8000

## Op je iPhone zetten (het icoontje 🎯)
Open de GitHub Pages-url op je iPhone in **Safari** → deel-knop (vierkant met pijltje)
→ **"Zet op beginscherm"** → klaar.

> Belangrijk: gebruik **Safari** (Chrome op iOS kan dit niet volwaardig). Eenmaal
> toegevoegd opent de app fullscreen zonder browserbalk.

## Data & backup
Quests staan in `localStorage` op dít toestel. Ze raken weg als je de
browsergeschiedenis/website-data wist of het toestel reset. Maak daarom af en toe
een backup via ☰ → *Backup exporteren*. Importeren zet de hele lijst terug.

## Het echte pixel-font toevoegen (optioneel)
Nu valt de app terug op een monospace-font. Voor het volle 8-bit-gevoel:
1. Download "Press Start 2P" (Google Fonts, gratis, OFL-licentie)
2. Zet het `.woff2`-bestand in `fonts/PressStart2P.woff2`
3. Klaar — de CSS pakt het automatisch op.

## Bestanden
| Bestand | Doel |
|---|---|
| `index.html` | de app |
| `styles.css` | 8-bit fantasy stijl |
| `app.js` | questlogica + opslag + questlines |
| `manifest.webmanifest` | maakt het installeerbaar |
| `sw.js` | offline service worker |
| `icons/` | app-icoontjes |
| `fonts/` | (optioneel) pixel-font |

## Versiebeheer & publiceren (git + GitHub Pages)
Deze map is een git-repo die naar GitHub gepusht wordt. GitHub Pages serveert de
`main`-branch rechtstreeks als website: **push je een commit, dan staat hij binnen een
minuut of twee live.**

```bash
git add -A && git commit -m "beschrijving"
git push
```

De repo bevat alleen app-code. Je quests staan in `localStorage` op je eigen toestel en
komen dus nóóit in de repo terecht, ook niet als die publiek is.

Handige commando's (in deze map):
```bash
git log --oneline          # geschiedenis van alle versies
git status                 # wat is er nu gewijzigd?
git diff                   # toon de wijzigingen sinds de laatste commit
git add -A && git commit -m "beschrijving"   # nieuwe versie vastleggen

# Terugdraaien:
git restore <bestand>                 # ongecommitte wijziging in 1 bestand ongedaan maken
git checkout <commit> -- <bestand>    # 1 bestand terug naar een oudere versie
git revert <commit>                   # een eerdere commit netjes terugdraaien (nieuwe commit)
git checkout <commit>                 # de hele map even bekijken op een oud punt
```
Tip: `git log --oneline` geeft je per versie een korte code (hash); die gebruik je bij
`checkout`/`revert`.

