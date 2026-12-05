# Alran – Architekturvorschlag

**Stand:** 05.12.2026 · **Status:** Vorschlag von Claude; die sechs Fragen in Abschnitt 6 sind entschieden
**Analysiert:** `Alran-AI/nimbalyst` (v. a. `feat/alran-renderer-browser-20261204`, Commit `6cb5612a`), `nimbalyst/nimbalyst` (v0.85.0), `paperclipai/paperclip` (`58d4f0d6`), Claude und ChatGPT (öffentliche Quellen), Alran Blueprint v2 (gezielt)
**Methode:** Code und Doku gelesen, nichts gestartet oder gemessen.

> **Korrektur (05.12.2026, nach dem Umbau in Stufe 0.1):** Die alte Sandbox war schlimmer als in 1.3 beschrieben. Die Instanz lief als volles root mit allen Capabilities und teilte das Netz des Hosts (`--share-net`). Seit 0.1 läuft jede Instanz mit eigener uid, eigenen Namespaces (auch Netz), ohne Capabilities, mit Limits und eigener Platte; Verbindungen nach außen gehen nur über den Proxy. Beleg: `STAGE0-1-SANDBOX.md`.

---

## 🎯 0. In einem Satz

**Nimbalyst ist der Arbeitsplatz, ein neuer Leitstand (Ideen aus Paperclip) organisiert die Arbeit, austauschbare Runner mit Alran Code erledigen sie.**

Der Zweck: Menschen und Agents arbeiten an denselben Dateien und Aufgaben. Die Arbeit läuft weiter, wenn niemand zuschaut, und meldet sich nur, wenn sie jemanden braucht.

---

## 🧭 0.1 Positionierung (mit Willi besprochen, 05.12.)

**Alran hat zwei Formen, eine Agent-Laufzeit:**

| Form | Was es ist |
|---|---|
| **Alran in Ottili** (HQ, LD3) | nur der KI-Agent im Produkt |
| **Alran App** (eigenständig) | KI-Workspace für Firmen: Team, Office, Code, Projekte |

**Zielnutzer:** Leute wie Willi: ggf. Coding, Schwerpunkt auch Team- und Office-Arbeit.

**Ergänzt HQ und LD3, ersetzt sie nicht.** HQ hält die Geschäftsdaten, LD3 veröffentlicht, Flows führt bekannte Abläufe aus. Alran ist für die Arbeit, die noch kein Ablauf ist. Alran darf HQ und LD3 bedienen, das Ergebnis bleibt dort.

```text
Anlass oder Ausnahme aus HQ / LD3 / Flows
  → Auftrag in Alran → Ergebnis + Beweis → Abnahme
  → Ergebnis geht als Action zurück
  → wiederholt sich stabil? → wird Flow oder LD3-Regel
```

**Unterschied zu anderen (Vorschlag):** "KI-Workspace für Firmen" sagen viele. Alrans Satz dazu: Arbeit abgeben, abnehmen, zur Routine machen. Vertrauen wird pro Auftragsart verdient, Kennzahl sind die Minuten Aufmerksamkeit pro fertigem Auftrag. Weder Beweis-Artefakte noch Autonomiestufen sind für sich neu.

**Aufgaben sind geteilt (entschieden):** ein Aufgabenbestand für HQ und Alran. Vorschlag zur Umsetzung:

- Er gehört der **Platform**, weil HQ und die Alran App jeweils ohne das andere funktionieren sollen
- gemeinsamer Kern: Titel, Status, Zuständiger (Mensch oder Agent), Fälligkeit, Verknüpfungen
- Alran ergänzt Claim, Abnahmekriterien, Runs; HQ ergänzt den Bezug zu Geschäftsdaten
- Nimbalysts Tracker wird Oberfläche darauf; die Linear-Features gehören in diesen Dienst
- ⚠️ Das ändert den HQ-Plan (Aufgaben liegen dort im Core) und sollte feststehen, bevor HQ das ausbaut
- ungeprüft: was Platform und HQ dazu heute schon haben

**Folge für HQ (Schlussfolgerung, noch nicht bestätigt):** Die für 2027 angedachten Office- und Chat-Apps in HQ werden nicht separat gebaut, das ist die Alran App.

---

## 🔍 1. Befund

### 1.1 Nimbalyst: starker Arbeitsplatz für eine Person

| Bereich | Was da ist |
|---|---|
| Editoren | Markdown, Code, CSV mit Formeln, Mockups, Excalidraw, Mermaid, Datenmodelle, Canvas, Browser u. a. |
| Review | Rot/Grün-Diff direkt im gerenderten Dokument, Annehmen/Ablehnen |
| Sessions | parallel, Workstreams, Kanban nach Phasen, Meta-Agent, Sessions starten Sessions |
| Dev | Worktrees, Git, Terminal, Super Loops, Blitz |
| Tracker | Pläne, Entscheidungen, Bugs, Tasks, Ideen, Meilensteine, Releases mit Abhängigkeiten |
| Team | geteilte Dokumente, Team-Tracker, Konversationen, Inbox, Feedback-Anfragen, Entscheidungsblöcke |
| Erweiterbar | Extension-SDK (`EditorHost`), MCP, Automations, Mobile-Apps |

**Aufbau upstream:** Electron-App. `renderer` rund 270k Zeilen, `main` rund 280k Zeilen (ohne Tests), dazu `runtime`, `collab-client`, `collab-protocol`, `extensions`.

**Lizenz:** MIT, Copyright-Hinweis muss drinbleiben. **Der Team-Sync-Server ist ein separates Projekt und nicht im Repo.** Client und Protokoll sind da, den Server baust du selbst.

### 1.2 Alran-Fork: wo du wirklich stehst

`main` ist veraltet: dort liegt noch die kleine selbstgebaute Seite (`packages/web`). Der echte Stand ist der Renderer-Branch:

- Der **echte Renderer** läuft im Browser, der **echte Main-Prozess** läuft pro Mitglied als eigene Node-Instanz in bubblewrap.
- IPC läuft über WebSocket, eine "Door" macht Login und Proxy. Die Instanz hält keine Platform-Credentials. Das ist gut gelöst.
- Alran Code ist über ACP (`alran acp`) die einzige Harness.
- Ottili Files, Chatverlauf-Spiegel und ein Teil der Settings hängen an der Platform.
- Offen laut Handover: Memory, Plugin/Skill Library, Extensions ausliefern, Nebenfenster, Permission-Antwort noch unbewiesen.

### 1.3 🚨 Probleme, die vor allem anderen kommen

| # | Problem | Beleg | Folge |
|---|---|---|---|
| 1 | Sandbox teilt das Host-Netz und läuft als root mit allen Capabilities (Korrektur) | `web-host/instances.mjs`: `--share-net` | Ein Agent mit Shell erreicht vermutlich Dienste auf localhost und im Tailnet des Servers |
| 2 | Ganzes `/etc` des Hosts lesbar, keine CPU/RAM-Grenzen sichtbar | `instances.mjs`: `--ro-bind /etc /etc` | Info-Leak, ein Nutzer kann den Server lahmlegen |
| 3 | Idle-Shutdown ist nicht für den Browser gebaut: der alte Desktop-Quit-Guard verhindert das Beenden bei streamender Session, sein Dialog braucht aber einen offenen Tab, und danach wird erst beim nächsten Tab-Schließen ein neuer Idle-Timer gesetzt | `web-host/instance.ts` (`scheduleIdle`), `main/index.ts` (`before-quit`) | Läufe überleben eher zufällig; die Instanz läuft danach vermutlich weiter, bis wieder jemand einen Tab öffnet und schließt (nicht getestet) |
| 4 | Platform-Identität kommt im Tracker nicht an: Stytch ist durch einen Stub ersetzt, `getUserEmail()` gibt immer `null` | `services/auth/collabSession.ts`, `TrackerIdentityService.ts` | Fallback auf git config, sonst "Local User" (auf deinem Screenshot sichtbar) |
| 5 | Team-Räume fehlen im Backend | `packages/web/src/features.ts`: Platform-Issues #100–#105 | Team-Funktionen gehen nicht; passt zu "Sync pending" am Tracker |

Kleinkram von den Screenshots: Der Agent nennt sich "Werk … im Alran Code **Terminal**" (System-Prompt passt nicht zum Web, und nach deiner Namensregel stellt er sich zuerst als "Alran" vor). In der Sidebar steht noch `proj_ZR7B…`, obwohl der Handover den Projektnamen als erledigt führt.

### 1.4 Paperclip: der Betrieb für viele Agents

Node-Server plus React-UI: Firmen, Agents mit Rollen und Org-Chart, Aufgaben mit Ziel-Kette, Heartbeats, Budgets, Approvals, Routinen, Skills, viele Adapter.

Die starken Ideen stecken im **Ausführungsmodell**: Wer bearbeitet was, warum wacht ein Agent auf, was darf er kosten, wer ist verantwortlich. Editoren und Review sind dagegen nicht der Kern, da ist Nimbalyst weit vorne.

### 1.5 Claude und ChatGPT

| Produkt | Idee | Quelle |
|---|---|---|
| Claude Projects (neu) | ein Koordinator-Chat startet parallele Threads | [claude.com](https://claude.com/changelog/claude-projects-beta-team-enterprise) |
| Claude Tag | ein gemeinsamer Agent pro Slack-Channel, mit Channel-Gedächtnis und Zugriff pro Channel | [Docs](https://claude.com/docs/claude-tag/concepts/how-it-works) |
| Claude Code | Agent Teams, Nachrichten zwischen Sessions, Remote Control | [Docs](https://code.claude.com/docs/en/agent-teams) |
| ChatGPT dots | dauerhafter Agent mit eigenem Cloud-Rechner, Regeln (erlauben / fragen / blocken), Activity View | [OpenAI](https://openai.com/index/introducing-dots/) |

---

## 🧱 2. Zielarchitektur

```text
 CLIENTS      Web (echter Renderer) · Desktop (gleicher Renderer) · alran CLI · Handy
                    │ UI-RPC (WebSocket)                  │ REST / SSE
                    ▼                                     ▼
 ┌─ WORKBENCH (pro Mitglied) ─┐      ┌─ LEITSTAND (mandantenfähig, immer an) ────┐
 │ heutige Host-Instanz       │◄────►│ Claims · Wakes · Runs                     │
 │ Editoren, Diff, Dateien    │      │ Agent-Profile · Auftragsarten & Vertrauen │
 │ wegwerfbar, kein Zustand   │      │ Team-Räume · Memory · Skills              │
 └────────────────────────────┘      └───────────────────┬───────────────────────┘
                                                         │ Runner-Protokoll
                                                         ▼
 RUNNER       Cloud-Sandbox · eigener Rechner · Firmenserver  →  Alran Code (ACP)
 ───────────────────────────────────────────────────────────────────────────────
 PLATTFORM    Ottili Platform: Auth, Files, Aufgaben, Actions, Approvals, Inbox, Flows, Audit, Billing
 MODELLE      Ottili AI Platform: Werk, Router, BYOK
```

### 2.1 Die drei Regeln

1. **Die Workbench ist nur ein Fenster.** Sie darf jederzeit sterben, ohne dass Arbeit oder Daten verloren gehen.
2. **Item = Arbeit, Session = Gespräch, Run = Rechenzeit.** Heute vermischt sich das in der Session.
3. **Kein zweites Backend.** Der Leitstand liegt in `alran-platform` und `ottili-platform` (wie von dir entschieden). Aufgaben, Actions, Freigaben, Autonomie-Obergrenze, Inbox und Zeitpläne (Flows) gehören der Platform und werden nicht nachgebaut. Was davon schon läuft, ist ungeprüft.

⚠️ Regel 1 hat noch eine Lücke bei den Arbeitsdateien, siehe 7.1.

### 2.2 Objektmodell

| Objekt | Bedeutung | Herkunft |
|---|---|---|
| **Projekt** | Ottili-Files-Ordner plus optional Repos | Nimbalyst + Ottili |
| **Item** | Aufgabe, Plan, Bug, Entscheidung, Ziel | geteilter Aufgabendienst, Oberfläche aus dem Nimbalyst-Tracker |
| **Agent-Profil** | Name, Anweisung, Skills, Tools, Autonomie, Budget, verantwortlicher Mensch | Paperclip, dots |
| **Session** | sichtbarer Verlauf | Nimbalyst |
| **Run** | ein Ausführungsversuch: Runner, Modell, Kosten, Ergebnis | Paperclip |
| **Wake** | Grund für einen Run: Zuweisung, Kommentar, @Erwähnung, Zeitplan, Event, Blocker erledigt | Paperclip |
| **Request** | wartet auf einen Menschen: Frage, Permission, Plan, Review, Budget | Nimbalyst Interactive Prompts |
| **Routine** | Zeitplan oder Trigger, erzeugt Item plus Wake | als Flow der Platform |

Neue Felder am Item: `assignee` (Mensch **oder** Agent), `claim` (Run-ID + Ablauf), `responsible_user`, `acceptance_criteria`, `review_policy`, `budget`.

⚠️ **Claims dürfen kein normales Sync-Feld sein.** Zwei Clients können es gleichzeitig setzen. Ein Claim ist eine Transaktion in Postgres beim Aufgabendienst; der Tracker zeigt nur das Ergebnis.

### 2.3 Runner (der wichtigste Umbau)

Heute startet die Workbench den Agent selbst. Ziel: ein eigener `alran runner`-Prozess.

- verbindet sich **nur ausgehend** zum Leitstand (damit gehen eigener PC und Firmenserver ohne Portfreigabe)
- holt Runs mit Lease; ein abgestorbener Runner verliert den Lease
- streamt ACP-Events in ein **Event-Log, das die Wahrheit ist** (heute: lokale DB, alle 10 s gespiegelt)
- Kanäle zurück: Permission-Antwort, Abbrechen, **Nachricht einschieben** (deckt auch Nachrichten zwischen Sessions ab)
- Cloud-Variante: eigenes Netzwerk, Egress nur über Proxy, CPU/RAM/Disk-Limits, Secrets nie in der Sandbox
- Ultra läuft darin einfach als Run-Typ

**Zwischenschritt:** eigener Idle-Check für die Browser-Instanz: nicht beenden, solange eine Session läuft oder auf dich wartet, und den Timer danach neu setzen. Kleiner Fix, hilft sofort.

### 2.4 Team

Hier liegt der größte Hebel: **Die Team-Oberfläche ist in Nimbalyst schon da.** Im Browser-Build ist sie aber abgeschaltet (`nimbalystCollab: false`), Login-Zustand für Teams ist ein Stub. Es fehlen also Server **und** die Verdrahtung auf Platform-Identität.

| Raum (aus `collab-protocol`) | Bringt | Stand laut Repo |
|---|---|---|
| document | gemeinsam schreiben | als verfügbar markiert |
| team | Mitglieder, Dokumentindex | fehlt |
| tracker | Team-Aufgaben | fehlt; kommt aus dem geteilten Aufgabendienst (0.1) |
| conversation | Team-Chat mit Agent | fehlt |
| inbox | Erwähnungen, Zuweisungen | fehlt |
| feedbackRequest | Review anfragen | fehlt |
| projectSync | Dateien | **nicht nachbauen**, Ottili Files macht das |

Organisation, Einladungen und Rollen kommen aus der Ottili Console, nicht aus Nimbalysts Stytch-Logik.

### 2.5 Die Oberfläche

Bestehende Modi bleiben (Files, Agent, Tracker, Team). Dazu kommt wenig:

- **"Braucht dich"**: Alrans Ansicht auf die gemeinsame Platform-Inbox, mit Push. Das wichtigste neue Element.
- **Agents**: Profile, was läuft gerade, Aktivität, Kosten, Stopp.
- **Projekt-Chat**: Koordinator, der Threads startet. Nimbalyst hat `spawn_session` und Workstreams schon, es fehlt vor allem die Oberfläche.
- **Standard / Developer**: eine App, ein Schalter. Standard blendet Git, Terminal und Worktrees aus; Dateien erscheinen als Artefakte.
- **Autonomie-Regler** T0–T5 (Standard T3), durchgesetzt **außerhalb** des Modells.

### 2.6 HQ-Anbindung

HQ bleibt Besitzer seiner Geschäftsdaten. Alran liest und schreibt über HQ-Actions (MCP), nichts wird kopiert. Aufgaben sind geteilt (0.1).

---

## ⚖️ 3. Was wir übernehmen und was nicht

### Aus Paperclip (Idee nachbauen, kein Code)

| ✅ Rein | ❌ Raus |
|---|---|
| atomarer Checkout, ein Assignee | Org-Chart mit CEO/CTO-Theater |
| Wake-Queue mit Zusammenfassen und Idempotenz | Heartbeat-Timer als Standard (Paperclip hat ihn für neue Agents selbst aus) |
| Budgets pro Firma / Projekt / Agent: Warnung und Stopp | viele Adapter (du hast eine Harness) |
| verantwortlicher Mensch pro Run | Cases und Pipelines (dafür hast du Flows) |
| Routinen mit Regeln für Überlappung und verpasste Läufe | Telegram/Discord/Voice-Connectoren (später) |
| Watchdog-Agent und Abnahmekriterien | |
| Skills mit Versionen und Tests | |

Budget-Hinweis: Paperclip bezeichnet die Durchsetzung selbst als "best effort". Du hast Wallet und Gateway, also **vorab reservieren** statt hinterher zählen.

### Aus Claude und ChatGPT

| Übernehmen | Als was in Alran |
|---|---|
| Koordinator-Threads | Projekt-Chat |
| Claude Tag | `@alran` in Team-Konversationen, Gedächtnis und Rechte pro Raum |
| Remote Control | ausgehender Runner plus Handy-Client |
| dots | "Stamm-Agent": Profil mit dauerhaftem Workspace, Routinen, Aktivitätsansicht |
| Regeln erlauben / fragen / blocken | Feinsteuerung unter dem Autonomie-Regler |
| Artefakte | deine Artefakt-Idee plus Generative UI (eigener Branch existiert) |

Nicht jetzt: Meetings, Sprachanrufe, tausende App-Integrationen.

---

## 📜 4. Alran Blueprint v2: was noch gilt

**Überholt:** DeerFlow und Codex als Harness, "kein Fork" (AL-02), eigene Web-Apps pro Form, Modellnamen Pico/Vale/Cairn/Spire.

**Weiter richtig:** eine Runtime für alle Formen (AL-01), Arbeit überlebt Abstürze (AL-08), Autonomie außerhalb des Modells (AL-10), kuratiertes Memory (AL-13), kein Agent-Theater (AL-14), Kosten als Pflichtfeld (AL-15), ein Kill-Switch (AL-20), Freigabe bei Außenwirkung nach fremden Inhalten (AL-31).

---

## 🛠️ 5. Baureihenfolge

Fertig heißt jeweils: **als angemeldeter Nutzer in der App benutzt**, nicht nur Tests grün.

| Stufe | Inhalt | Fertig, wenn |
|---|---|---|
| **0 Fundament** | Renderer-Branch nach `main`, `packages/web` weg, Probleme 1–4, RAM pro Instanz messen, Aufgaben-Vertrag mit HQ festlegen | Sandbox erreicht keine Host-Dienste; Lauf überlebt geschlossenen Tab, Instanz endet danach sauber |
| **1 Solo komplett** | Permissions, Memory, Store, Extensions, Nebenfenster, Desktop-only ausblenden | du arbeitest einen Tag nur darin |
| **2 Runner** | Runner-Protokoll, Event-Log, "Braucht dich", Push | Workbench-Neustart während eines Laufs ändert nichts |
| **3 Team** | fehlende Räume, Identität, Rechte | zwei Konten teilen Tracker, Chat, Inbox |
| **4 Agents im Team** | Profile, Zuweisung, Claim, Wakes, Budgets, Review | Item an Agent geben, Ergebnis reviewen, Kosten sehen |
| **5 Proaktiv** | Routinen, Projekt-Chat, Watchdog, lokaler Runner, HQ-Plugin | ein Agent erledigt eine Woche lang eine Routine |

**Ehrliche Einschätzung (Schätzung, nicht gemessen):** Bis Mitte Januar neben HQ und LD3 halte ich Stufe 0–2 für machbar, Stufe 3 für knapp. Alles bis Stufe 5 nicht.

**Skalierung:** Eine volle Main-Prozess-Instanz pro Mitglied bringt schnell Parität, kostet aber RAM pro aktivem Nutzer. Deshalb nicht neu schreiben, sondern Stück für Stück Zustand und Agents herausziehen. Die Instanz wird dabei immer dünner.

**Upstream:** Upstream bewegt sich schnell (v0.85.0 von heute). Neues in eigene Pakete (`packages/alran-*`) legen und Upstream-Dateien so wenig wie möglich anfassen.

---

## ✅ 6. Entscheidungen

Stand 05.12.2026: Willi hat die Entscheidung an Claude übergeben ("entscheide du"). Jederzeit änderbar.

| # | Frage | Entschieden |
|---|---|---|
| 1 | Org-Chart oder nur Agent-Profile? | Profile |
| 2 | Instanz pro Mitglied behalten und ausdünnen, oder Main-Prozess neu als Services? | behalten und ausdünnen |
| 3 | Eine App mit Standard/Developer oder zwei Builds? | eine App |
| 4 | Lokaler Runner schon im ersten Release? | Protokoll ja, Feature später |
| 5 | Was muss ins Januar-Release? | Stufe 0–2 |
| 6 | Schreiben Hintergrund-Runs direkt ins Projekt oder liefern sie ein Änderungspaket (7.1)? | Änderungspaket |

---

## 🧩 7. Weitere Architektur-Ideen

### 7.1 Änderungspaket statt gemeinsamer Arbeitsordner (wichtigste Ergänzung)

**Lücke in Abschnitt 2:** Dort steht nicht, wo die Arbeitsdateien eines Runs liegen. Heute liegt die Arbeitskopie auf der Platte der Mitglieds-Sandbox (`/home/alran/projects/<project-id>`) und wird mit Ottili Files synchronisiert (Handover). Ein Runner auf einem anderen Rechner sieht diese Platte nicht.

**Vorschlag:**

```text
Projektstand (Files-Versionen + Git)
      │  Kopie mit gemerkter Basisversion
      ▼
Run auf beliebigem Runner  →  Änderungspaket (Basis + Diff + neue Dateien + Belege)
                                      │
                                      ▼
              Review in der Workbench (Rot/Grün)  →  Annehmen = neuer Projektstand
```

- Cloud, eigener PC und Firmenserver funktionieren gleich
- parallele Agents überschreiben sich nicht
- Code: Worktree/Branch (hat Nimbalyst schon). Dokumente: Files-Versionen (gibt es laut Handover)
- **Ausnahme:** Die interaktive Session in der Workbench darf wie heute direkt arbeiten
- **Preis:** Konflikt-Oberfläche nötig, Binärdateien lassen sich nicht mergen, Hintergrund-Runs sieht man nur über den Event-Stream live
- **Stand Files:** Die Vorbedingung `base_version` liegt laut Handover in `ottili-platform` PR #122 (Draft), Drei-Wege-Merge gibt es schon. Git-Sync ist noch offen.

### 7.2 Platform-Actions für Mensch und Agent

Jede **neue** Alran-Funktion wird als Action in der Platform registriert, keine eigene Schicht in Alran. UI, API und MCP-Tool nutzen dieselbe Action mit denselben Rechten, Freigaben und Audit. Nimbalysts vorhandene `electronAPI`-Aufrufe werden dafür nicht umgeschrieben.

### 7.3 Run-Ausweis

Jeder Run bekommt ein kurzlebiges Token: welches Projekt, welche Actions, wie viel Budget, bis wann. Echte Secrets setzt erst der Egress-Proxy ein. Stopp heißt Token sperren. Das führt weiter, was die Instanz heute schon richtig macht (keine Platform-Credentials). Ob die Platform solche Tokens schon ausstellen kann, ist ungeprüft.

### 7.4 Ein Ereignisstrom im Leitstand

Items und Claims bleiben normale Postgres-Tabellen, jede Änderung schreibt zusätzlich ein Ereignis (Outbox, über die Platform-Events). Wakes, "Braucht dich", Aktivität, Kosten, Push und Übersichten lesen alle daraus. Kein volles Event Sourcing.

### 7.5 Nahtstellen im Fork

Feste Schnittstellen für Identität, Dateien, Sessions, Collab und Harness. Upstream-Code ruft die Schnittstelle, Alran liefert die Implementierung. Das hält Upstream-Merges klein. Der Stub `collabSession.ts` geht schon in diese Richtung.

### 7.6 Wann was

| Idee | Wann |
|---|---|
| Nahtstellen | ab sofort bei jeder Änderung |
| Änderungspaket, Run-Ausweis | vor dem Runner festlegen (Stufe 2) |
| Platform-Actions | mit der ersten neuen Leitstand-Funktion |
| Ereignisstrom | mit dem Leitstand |

Das Änderungspaket vergrößert Stufe 2. Die Einschätzung "bis Mitte Januar" wird damit enger.

---

## 💡 8. Feature-Ideen

| Idee | Kurz | Stufe | Aufwand (Schätzung) |
|---|---|---|---|
| Beweis-Karte | Abgabe nur mit Belegen aus der eingeloggt benutzten App, Diff und offenen Punkten | 2 einfach, 4 voll | mittel |
| Entscheidungs-Check | Tracker-Entscheidungen gehen in Runs, Widerspruch löst Rückfrage aus | 4 | mittel |
| Während du weg warst | pro Projekt: fertig, hängt, Kosten, deine Entscheidungen | 2 | klein bis mittel |
| Screenshot → Item | Screenshot plus ein Satz oder Sprachnotiz | 1 | klein |
| Mach das nochmal | gelungener Run wird Skill oder Routine | 5 | mittel |
| Zweitmeinung | anderes Modell reviewt mit frischem Kontext, pro Item zuschaltbar | 4 | klein, wenn Runs stehen |

---

## 🤖 9. Prompt für Claude Opus

Diese ganze Datei an Opus anhängen und den Block darunter als Auftrag schicken. Er deckt Stufe 0–2 ab.

````text
# Mission: build stages 0-2 of the Alran architecture

You are the lead engineer for Alran. The attached document (ALRAN_ARCHITEKTUR_VORSCHLAG_2026-12-05.md, written in German) is the architecture and the context. This section (9) is your brief. Where they differ, this brief wins. The document is based on reading code and docs only; nothing was run or measured. Verify every finding yourself before you act on it, and correct the document where it is wrong.

## What Alran is
The standalone Alran app is the AI workspace for companies: team, office, code, projects. Inside HQ and LD3, Alran is only the agent. The app complements HQ and LD3 and never replaces them. HQ owns business data, LD3 publishes, Platform Flows runs known processes, Alran is for work that is not a process yet.

## Where things are (verify first)
- Fork: Alran-AI/nimbalyst. Real state: branch feat/alran-renderer-browser-20261204 (was at 6cb5612a). Worktree per handover: /ottili/work/worktrees/nimbalyst/alran-renderer-browser-20261204. Source checkout: /ottili/source/02_alran/nimbalyst. `main` is outdated.
- Read first: docs/alran/HANDOVER.md, docs/alran/FILES-SYNC-DESIGN.md, docs/alran/ELECTRONAPI-INVENTORY.md, CLAUDE.md, AGENTS.md.
- Platform integration checkout: /ottili/work/worktrees/ottili-platform/alran-live-20261205 (branch integration/alran-live-20261205), Platform PRs #121, #122, #123. Locate alran-platform yourself.
- Running app: https://ottiliserver02.tailf3a9d6.ts.net:18490 (Tailnet only). How to build and run: HANDOVER.md.
- Paperclip, reference for ideas only, never copy its code: /ottili/work/scratch/paperclip.

## Before you change anything
- The branch received commits on 2026-12-05. Check for another running agent, uncommitted work and open worktrees. Never overwrite work you did not create.
- Another agent works on HQ. Do not edit HQ or LD3 repositories.
- Check free disk space (the server ran full on 2026-12-04).
- CLAUDE.md still carries upstream rules about the Nimbalyst cloud, Stytch and the alran-collab Cloudflare service. Alran does not use them; the Ottili Platform replaces them. All other repository rules apply.

## Decisions already taken
1. Agent profiles, no org chart.
2. Keep one main-process host instance per member and thin it out step by step. No rewrite of the main process.
3. One app with a Standard/Developer switch, never two builds.
4. The runner protocol is built now; running a runner on the member's own PC comes later.
5. Scope of this mission: stages 0, 1 and 2.
6. Background runs return a change package. The interactive session in the workbench may keep editing the project directly.

## Platform owns the shared capabilities
Tasks, Actions, Approvals, autonomy ceiling, inbox, schedules (Flows), Files, auth, audit and billing belong to the Ottili Platform. Do not build a second one inside Alran. Check what exists before you assume it does or does not.

## Stage 0: foundation
0.1 Sandbox isolation. web-host/instances.mjs starts bubblewrap with --share-net and binds the whole host /etc. Give each instance its own network namespace with controlled egress, bind only the /etc files that are needed, and enforce CPU, memory, process and disk limits. The door and the Platform gate already talk to the instance over Unix sockets, which helps here. Proof: from a member terminal, host loopback services, Tailnet and private addresses are unreachable, while model calls, the Platform gate and package installs still work.
0.2 Idle shutdown. The desktop before-quit guard and the browser idle timer (src/web-host/instance.ts) do not fit together. Reproduce first. The instance must stay alive while a session runs or waits for the member, even with no tab, and must shut down cleanly afterwards.
0.3 Identity. services/auth/collabSession.ts is a stub and getUserEmail() returns null, so the tracker shows "Local User". Wire in the signed-in Platform member.
0.4 Errors seen in the running app: window.electronAPI.collabAccount.onAuthStateChange is not a function (Files mode error list); tracker items stuck on "Sync pending"; the agent introduces itself as working in the "Alran Code Terminal" although it runs in the web app (its name is Alran first); the sidebar still shows a raw proj_ id in some places.
0.5 Measure memory and start time per instance and record the numbers.
0.6 Task contract. Tasks are shared between HQ and Alran and should live in the Platform. Survey what Platform and HQ already have, then write the contract as a proposal (shared core: title, status, assignee human or agent, due date, links; Alran adds claim, acceptance criteria, runs; HQ adds business references). Document only; show it to the owner before anyone implements it.
0.7 Once 0.1-0.4 are proven: merge the renderer branch into main with a normal merge and push main. Remove packages/web.

## Stage 1: complete for one person
Everything still open in HANDOVER.md, including: answering permissions in the browser (wire /v2/alran/sessions/{id}/permissions); memory (/v2/agent-memory); Plugin and Skill Library; built-in extensions built and served over HTTP; secondary windows as tabs; context menus; hide or disable desktop-only features by capability flag; browser uploads to Files; large files; git bundle; remaining settings on the Platform; remove the posthog package entries.
Done when the owner can work a full day only in this app.

## Stage 2: runner
Write the design as docs/alran/RUNNER-DESIGN.md first, then build it.
- A separate runner process starts Alran Code over ACP. It only connects outbound, takes runs with a lease, and loses the lease when it dies.
- An append-only event log on the Platform side is the source of truth for a run. The 10 second mirroring is replaced.
- Channels back to a running run: permission answer, cancel, inject message.
- Keep item (work), session (conversation) and run (compute) separate. Claims are database transactions, never a plain sync field.
- Change package: a run works on its own copy with a recorded base (git worktree or branch for code, Files versions for documents) and returns base, diff, new files and evidence. The workbench reviews it red/green. Accepting checks the base (Platform PR #122 adds a base_version precondition; check its state).
- Run pass: a short-lived token per run limited to project, actions, budget and time; real secrets are injected outside the sandbox; stopping a run revokes it.
- "Needs you": Alran's view on the Platform inbox, with push notifications.
- Put identity, files, sessions, collab and harness behind stable interfaces so upstream merges stay small. New Alran code goes into packages/alran-*.
Done when restarting the workbench during a run changes nothing.

Out of scope: stages 3-5, team rooms, HQ and LD3 code, the generative-ui branches.

## How to work
- Order: 0.1, 0.2, 0.3, 0.4, then the rest. Security comes first.
- An item is done only when it was used in the running app as a signed-in member. Green tests are necessary and not enough. Save a screenshot or log line in docs/alran/ for each item.
- Build each item completely. No placeholders, no fake data, no hidden fallbacks. If something cannot be done, say so.
- Code and comments in English. All UI strings through i18n. German UI text uses no gendered forms.
- You are asked to commit: small commits on a feature branch, one sentence per subject, push your branches. Platform changes go on your own branch as draft pull requests; do not merge them. Never force-push or rewrite history. The only push to main is step 0.7.
- You may build, start and restart the Alran door, member instances and the local development Platform. A Platform restart signs everyone out, so note it in your report. Do not touch production services. Never print or commit secrets.
- Keep docs/alran/HANDOVER.md current after every item, so a fresh session can resume from it at any time. Keep your context lean.
- Do not stop to ask about details; decide, write the decision down and continue. Stop and ask only before something that cannot be undone, such as deleting member data or changing an existing Platform contract that HQ or LD3 use.

## Report to the owner
Reply in casual German. Say what works and how you saw it, what does not work, what you did not check, and which decisions you took.
````
