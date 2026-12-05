# Stage 0.4: the four reported errors

Date: 2026-12-05. Checked live at https://ottiliserver02.tailf3a9d6.ts.net:18490 with a German browser locale, as the owner (`usr_WNER0000000000000000`, local project "Alran Tutorial") and as the development member `alice` (`usr_ACE00000000000000000`, Platform project "Website", `proj_ZR7BA4HR8N33EJARRKXX`).

## 1. `window.electronAPI.collabAccount.onAuthStateChange is not a function`

Cause: `WorkspaceProjectSharingPanel.tsx` subscribed to an IPC event that the web app does not provide, and Settings rendered the "project sharing" and "team" pages although collaboration is not available.

Fix (commit `0e4eac36e`): the panel reads the central `stytchAuthAtom` instead of subscribing itself (components never subscribe to IPC). `isBuiltinSettingsRouteAvailable()` in `settingsRoutes.ts` hides `project-sharing` and `team` when collaboration is unavailable, and `SettingsView.tsx` uses it.

Seen live: the console of a full run as alice (agent, files, trackers, Settings > Project, opening a tracker item) contains no `onAuthStateChange` message. Tests: `settingsRoutes.test.ts`, `UnsharedProjectSharingState.test.tsx`.

## 2. Tracker items stuck on "Sync pending"

Cause: every database tracker item in a project without a shared tracker room has the sync status `pending`, because no room will ever pick it up.

Fix (commit `ee824d17d`): `TrackerMode/trackerSyncBadge.ts` shows "pending" only when a tracker sync connection exists for the same project with a project id. Otherwise the item is "local", with the hint "Nicht geteilt: Dieses Projekt hat noch keinen geteilten Tracker. Der Eintrag bleibt in diesem Projekt." The label goes through i18n (`tracker.sync.*`, English and German).

Seen live: `s0-4-alice-tracker-badge.png`. alice created the task "Badge-Probe" in her test project "Website"; the detail shows "Sync: lokal" with the hint as the tooltip, and "Created by Alice (Testmitglied)" from stage 0.3. Test: `trackerSyncBadge.test.ts`.

Decision: the test item "Badge-Probe" stays in alice's test project as evidence. It is not in the owner's data.

## 3. The agent calls itself "Alran Code Terminal"

Cause: the system prompt described a terminal tool. Nothing told the agent that it runs inside the web app.

Fix (commit `6520a1047`): `packages/runtime/src/ai/prompt.ts` takes `hostSurface: 'web'` and then adds a short identity text: its name is Alran, it runs in the Alran web app in the browser on the company's Ottili Platform, and it is not a terminal. `HeadlessCliAgentProvider.ts` sets `hostSurface` when the instance runs behind the Platform (`ALRAN_PLATFORM_SOCKET`).

Seen live: `s0-4-owner-identity.png`. Asked "Wer bist du und wo läufst du?", the owner's agent answered: "Ich bin Alran, der KI-Agent der Alran-Web-App, die im Browser auf der Ottili-Plattform deines Unternehmens läuft. Als Modell dahinter arbeitet Werk von Ottili, ausgeführt über die Alran-Code-Engine." Tests: `prompt.test.ts` (two new cases).

## 4. Raw `proj_` ids in the sidebar and in the trust dialog

Cause: Platform projects live in a folder named after the project id, and the sidebar headers and the trust dialog showed the folder name.

Fix (commits `20d0472f8`, `4170a4e90`): `App.tsx` writes the project name into `workspaceDisplayNameAtom` through the app's Jotai store. `WorkspaceSummaryHeader.tsx` shows that name and leaves out the folder path when the name differs from the folder; the path stays available as the tooltip. The trust dialog takes `workspaceName` from the same source (`trustDialogProjectName()`).

Seen live: in alice's "Website" project all three sidebar headers (agent, files, trackers) read "Website" and no path row is rendered (DOM dump of every `.workspace-summary-header`; the tracker header without the path is visible in `s0-4-alice-tracker-badge.png`). The visible text of the owner's window contains no `proj_`.

Not seen live: the trust dialog. It only appears for a project that was never trusted, and both test members had already answered it. Covered by `projectTrustChoices.test.ts` and the shared `workspaceName` source that the sidebar proves. Tests: `WorkspaceSummaryHeader.test.tsx`, `projectTrustChoices.test.ts`.

## Found on the way (not fixed here)

- The first fix wrote the display name with `getDefaultStore()`. The app renders under its own `JotaiProvider` store, so nothing changed on screen. Fixed with `useSetAtom` in `4170a4e90`; this is the kind of bug the live check exists for.
- alice's agent got "BYOK provider alran_api upstream error: 503" from the model provider, while the owner's run a few minutes later worked. External; not investigated further.
- The tracker item header shows a "Published" chip for a database item that is not shared. Stage 1.
- The console shows "electron-log: logger isn't initialized" once per load. Stage 1.
