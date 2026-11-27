# QuestLog 🗡️

Een minimalistische 8-bit fantasy **questlog / todolijst** als PWA. Werkt offline,
slaat alles lokaal op je toestel op, geen account, geen server.

Live: https://simonbaijens.github.io/questlog/

## Wat het kan
- Drie lijsten: **⚔ Actief**, **📜 Open**, **🏆 Voltooid**
- **Questlines** (zoals Skyrim-guilds): typ `Tuin: heg snoeien` en de quest komt in het
  vak *Tuin*. Een dubbele punt telt alleen mét spatie erachter, dus `Om 10:30 bellen`
  blijft gewoon een quest. Een bestaande questline mag zonder spatie (`tuin:heg`).
- **Gebaren op een quest**
  - **tik**: paneel met tekst, status, questline, stappen, *Op Vandaag zetten* en verwijderen
  - **veeg naar rechts**: volgende stap (Open → Actief → Voltooid; bij Voltooid: terug)
  - **veeg naar links**: verwijderen. Half vegen laat de knop staan, doorvegen voert meteen uit
  - **vasthouden en slepen**: volgorde bepalen. Een quest blijft binnen zijn questline, een
    questline-kop sleept het hele vak mee. Aan de rand van het scherm scrolt de lijst mee.
- **Ongedaan maken**: na voltooien, verwijderen, opheffen of terugzetten staat er 5 seconden
  een knop *Ongedaan maken* onderin.
- **Stappen** (subtaken) per quest, op de kaart zelf af te vinken.
- **Vandaag**: je lijstje voor de dag. Zelf typen of met *Kies uit je quests* een quest
  erop zetten. Vink je een gekoppelde quest af, dan is de quest ook voltooid (en andersom).
  Op een nieuwe dag verdwijnt wat af is; de rest schuift mee.
- **Zoeken** (🔍) in alle drie de lijsten tegelijk, ook in stappen.
- Tik op een **questline-kop** om hem te hernoemen, een emoji als sigil te kiezen, er een
  quest aan toe te voegen of hem op te heffen.
- Menu (☰): thema (Oblivion, Westeros, Nightfall, Kingswood), tekstgrootte, geluid,
  questlines, backup maken en terugzetten, voltooide quests wissen.

## Op je iPhone zetten
Open de url in **Safari** → deel-knop → **"Zet op beginscherm"**. Eenmaal toegevoegd opent
de app fullscreen zonder browserbalk.

## Data & backup
Quests staan in `localStorage` op dít toestel. Ze raken weg als je de websitegegevens wist
of het toestel reset. Na 14 dagen zonder backup herinnert de app je eraan.

- **Backup maken** (☰): op de iPhone opent het deelmenu, kies *Bewaar in Bestanden* of
  iCloud Drive. Op de computer wordt het een download.
- **Backup terugzetten** (☰): laat eerst zien wat erin zit en vraagt of je wilt vervangen.
  Ook dat kun je daarna nog ongedaan maken. Oude backups (met journal, karakter, ladder)
  worden gewoon gelezen; die onderdelen worden overgeslagen.

## Lokaal bekijken
Een PWA met service worker moet via http(s) draaien, niet als `file://`:

```bash
cd questlog
python -m http.server 8123
```
Open dan http://localhost:8123

## Bestanden
| Bestand | Doel |
|---|---|
| `index.html` | de app |
| `styles.css` | de vier thema's en alle opmaak |
| `app.js` | questlogica, gebaren, panelen, opslag |
| `manifest.webmanifest` | maakt het installeerbaar |
| `sw.js` | offline service worker |
| `icons/` | app-icoontjes |
| `fonts/` | pixel-font (Press Start 2P) en MedievalSharp |

## Versiebeheer & publiceren (git + GitHub Pages)
GitHub Pages serveert de `main`-branch rechtstreeks als website: **push je een commit, dan
staat hij binnen een minuut of twee live.** De service worker haalt de app-bestanden eerst
van het net, dus een update komt bij de eerstvolgende keer openen binnen.

```bash
git add -A && git commit -m "beschrijving"
git push
```

De repo is publiek en bevat alleen app-code. Je quests staan in `localStorage` op je eigen
toestel en komen dus nooit in de repo terecht.

Handige commando's (in deze map):
```bash
git log --oneline          # geschiedenis van alle versies
git status                 # wat is er nu gewijzigd?
git diff                   # toon de wijzigingen sinds de laatste commit
git revert <commit>        # een eerdere commit netjes terugdraaien (nieuwe commit)
git checkout <commit> -- <bestand>    # 1 bestand terug naar een oudere versie
```
