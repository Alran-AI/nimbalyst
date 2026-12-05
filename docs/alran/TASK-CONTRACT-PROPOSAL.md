# Aufgaben-Vertrag zwischen Platform, HQ und Alran (Vorschlag)

Stand: 05.12.2026 · Status: **Vorschlag, nicht umgesetzt.** Erst nach deinem OK baut jemand daran. Kein bestehender Platform-Vertrag wurde geändert.

## Kurz

Aufgaben gibt es heute an drei Stellen, die nichts voneinander wissen. Vorschlag: Die Platform bekommt **einen** Aufgabendienst mit einem gemeinsamen Kern. HQ und Alran hängen ihre eigenen Felder als getrennte Erweiterungen dran. Wer an einer Aufgabe arbeitet (Mensch oder Agent), steht im Kern. Das "Ich arbeite gerade daran" eines Agents (Claim) ist eine Datenbank-Transaktion in der Platform, kein Sync-Feld.

## Was es heute gibt (gelesen, nichts geändert)

| Ort | Was | Status-Werte | Zuständig |
|---|---|---|---|
| HQ-Repo, Modul `operations` (`operations_task` in der HQ-Datenbank) | Aufgaben mit Checkliste, Watchern, Teams, Projekt, Meilenstein, Zeitbuchung, Kommentaren, Zuweisungsregeln, Revision | `open`, `in_progress`, `completed`, `cancelled` | `assignee_subject_id` **oder** `assignee_team_id` |
| Platform, Dienst `hq-business` (`/v2/hq/tasks`, Tabelle `hq_business_records` mit `kind='task'`) | Aufgabe als Dokument: Checkliste, Datei-Links auf Ottili Files, Anker auf Kunde/Angebot/Auftrag, Wiedervorlage, Ergebnis, `origin` (`human`, `alran`, `flow`, ...), Revision, Ereignisse `one.hq.operations.task.*.v1` | `open`, `in_progress`, `blocked`, `done`, `cancelled` | `assignee_id`, `team_id` |
| Alran-Tracker (lokale Datenbank pro Projekt, später Tracker-Raum) | Items vom Typ Task, Bug, Plan, Idee, Entscheidung, Feature; verknüpfte Sessions; Autor aus dem Ottili-Profil (0.3) | `to-do`, `in-progress`, `in-review`, `done`, `blocked`, dazu Entscheidungs-Status (`proposed`, `decided`, ...) | `owner` / `assigneeEmail` (Freitext) |

Dazu in der Platform:

- `agent-governance`: `agent_principal` (Agent mit `owner_user_id`, Autonomie T0-T5, Budget, Tools), Agent-Sessions mit `session_lease`, `session_event` (fortlaufendes Ereignis-Log) und `session_token` (kurzlebig, höchstens 60 min). Das passt genau zu Claim, Run und Run-Ausweis.
- Freigaben (`/v2/approvals`, mit Inbox) und Benachrichtigungen (`/v2/notifications/inbox`).
- Der HQ-Vertrag (`contracts/consumers/hq-v2.json`) nutzt aus `hq-business` nur `hq-business.task.list`.

Auffällig: HQ-Modul und `hq-business` haben verschiedene Status-Listen (`completed` gegenüber `done`, nur eines kennt `blocked`). Kein Modell kennt einen Agent als Zuständigen.

## Vorschlag

### 1. Ein Aufgabendienst in der Platform

Neuer Platform-Dienst `tasks` mit eigener Tabelle in Postgres, Mandanten-Schlüssel und Zeilen-Schutz wie die anderen Dienste. Neue Routen unter `/v2/tasks`. **`/v2/hq/tasks` und `hq-business` bleiben unverändert**, bis HQ selbst entscheidet umzuziehen. So bricht nichts, was HQ oder LD3 heute benutzen.

### 2. Gemeinsamer Kern

| Feld | Bedeutung |
|---|---|
| `id` | `tsk_...`, von der Platform vergeben |
| `company_id` | Firma; nie sichtbar für andere Firmen |
| `title` | 1 bis 200 Zeichen |
| `description` | Text, optional |
| `status` | `open`, `in_progress`, `blocked`, `in_review`, `done`, `cancelled` |
| `assignee` | `{ kind: 'user' \| 'agent' \| 'team', id }` oder leer. Ein Agent ist ein `agent_principal`. |
| `responsible_user_id` | Der Mensch, der verantwortet. Pflicht, wenn `assignee.kind = 'agent'` (dann der `owner_user_id` des Agents, falls nicht anders gesetzt). |
| `due_at` | Fälligkeit, optional |
| `priority` | `low`, `normal`, `high`, `urgent` |
| `project_id` | Ottili-Projekt (`proj_...`), optional |
| `links` | Liste getypter Verweise: `file` (Files-ID plus Version), `task` (mit Art `blocks`, `depends_on`, `relates`), `session`, `run`, `hq_record` (Art plus ID), `url` |
| `origin` | `human`, `alran`, `flow`, `integration`, `import`, `system` (wie in `hq-business`) |
| `revision` | Schreib-Vorbedingung: Wer eine veraltete Revision schickt, verliert mit 409 |
| `created_*`, `updated_*`, `completed_at` | Wer und wann |

Status-Wechsel nur über eine eigene Aktion (`POST /v2/tasks/{id}/transition`), mit erlaubten Übergängen als Tabelle:

- `open` -> `in_progress`, `blocked`, `done`, `cancelled`
- `in_progress` -> `blocked`, `in_review`, `done`, `cancelled`
- `blocked` -> `open`, `in_progress`, `cancelled`
- `in_review` -> `in_progress`, `done`, `cancelled`
- `done` und `cancelled` sind Endzustände; Wiederöffnen legt einen Eintrag im Verlauf an und geht nach `open`.

### 3. Erweiterungen

Jede Erweiterung ist ein eigener Namensraum am Item, den nur ihr Besitzer schreibt. Die anderen lesen ihn.

**Alran (`ext.alran`)**

- `item_type`: `task`, `bug`, `plan` (nur Arbeits-Items; siehe Entscheidung 2)
- `acceptance_criteria`: Liste von Sätzen, jeder mit erfüllt ja/nein und Beleg
- `review_policy`: `none`, `human`, `agent_then_human`
- `budget`: Obergrenze in Credits für alle Runs zu diesem Item
- Runs stehen **nicht** im Item. Sie hängen über `links` (`run`) dran und leben im Run-Log der Platform (Stufe 2).

**HQ (`ext.hq`)**

- `anchor` (Kunde, Kontakt, Lead, Deal, Angebot, Auftrag), `case_id`, `follow_up` mit Ergebnis, `checklist`, `estimate_minutes`, `task_type` (firmeneigene Arbeitsarten), Watcher, Meilenstein
- Das sind genau die Felder, die heute in `hq-business` und im HQ-Modul stehen. HQ entscheidet, was davon es in den Kern geben will.

### 4. Claim (ein Agent übernimmt)

- `POST /v2/tasks/{id}/claim { run_id, lease_seconds }` ist eine Transaktion: Sie gelingt nur, wenn kein gültiger Claim besteht. Sonst 409 mit dem aktuellen Halter.
- Der Claim hat einen Ablauf (Lease). Ein Runner verlängert ihn regelmäßig. Stirbt er, läuft der Claim ab und das Item ist wieder frei.
- `POST /v2/tasks/{id}/release` gibt frei; Abbruch des Runs gibt ebenfalls frei.
- Der Claim ist kein Feld, das Clients setzen oder synchronisieren. Tracker und HQ zeigen nur an, was die Platform sagt.
- Baut auf dem vorhandenen Lease-Muster aus `agent-governance` (`session_lease`: Halter, Generation, Ablauf) auf.

### 5. Rechte, Audit, Ereignisse

- Aktionen in der Platform-Registry: `tasks.read`, `tasks.write`, `tasks.transition`, `tasks.claim`. Mensch, UI, API und MCP-Tool nutzen dieselbe Aktion (Architektur 7.2).
- Ein Agent schreibt nur mit seinem Run-Ausweis und nur, was dessen Rechte und die Autonomie-Stufe erlauben.
- Jede Änderung schreibt ein Ereignis über die Platform-Events: `one.platform.task.created.v1`, `.updated.v1`, `.transitioned.v1`, `.assigned.v1`, `.claimed.v1`, `.released.v1`. Daraus lesen "Braucht dich", Aktivität und Push (Architektur 7.4). Audit wie bei allen Platform-Aktionen.

### 6. Wie Alran es nutzt (nach deinem OK)

- In Platform-Projekten liest und schreibt der Alran-Tracker Arbeits-Items über `/v2/tasks`. Der Badge zeigt dann "synchronisiert" statt "lokal".
- In lokalen Projekten (ohne Platform-Projekt) bleibt alles wie heute.
- Ideen und Entscheidungen bleiben vorerst im Projekt (Tracker), weil sie einen eigenen Lebenslauf haben und HQ sie nicht braucht.

## Was du entscheiden musst

1. **Neuer Dienst `tasks` neben `hq-business`, oder `hq-business` erweitern?** Empfehlung: neuer Dienst, weil `hq-business` ein HQ-Fachdienst ist (Angebote, Aufträge) und dessen Vertrag HQ heute nutzt. HQ zieht später um, wenn es will.
2. **Welche Alran-Typen werden geteilt?** Empfehlung: Task, Bug, Plan. Ideen und Entscheidungen bleiben im Projekt.
3. **Darf ein Team zuständig sein?** HQ braucht das (Teams gibt es dort schon). Empfehlung: ja, `assignee.kind = 'team'`.
4. **Wer sieht eine Aufgabe?** Empfehlung: alle Mitglieder der Firma, die das Projekt sehen dürfen; Aufgaben ohne Projekt sieht die ganze Firma.
5. **Der HQ-Agent arbeitet mit HQ zusammen.** Bevor jemand baut, sollte HQ den Kern und die Status-Liste bestätigen, weil HQ heute `completed` statt `done` benutzt.

## Was ich nicht geprüft habe

- Ob LD3 eigene Aufgaben hat. Der LD3-Vertrag wurde nicht durchsucht.
- Wie HQ seine Aufgaben heute tatsächlich zwischen eigenem Modul und `hq-business` aufteilt (nur Schema und Routen gelesen, nichts gestartet).
- Ob die Platform-Registry Aktionen mit Erweiterungs-Namensräumen schon abbilden kann.
