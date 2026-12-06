# Alran in the browser on the Ottili Platform: handover

Updated: 2026-12-06 03:05 (Europe/Berlin). Branch `feat/alran-renderer-browser-20261204`, worktree `/ottili/work/worktrees/nimbalyst/alran-renderer-browser-20261204`.

## Goal (owner, 2026-12-04)

The real Nimbalyst renderer, named Alran, runs in the browser and is coupled fully to the Ottili Platform: login, Alran Code as the only agent harness, settings, custom features such as memory, Plugin Library, chat histories, and all files through Ottili Files. An item is done only when it was used in the running app as a signed-in member.

## Checklist (done = used in the running app as a signed-in member)

- [x] Real renderer boots in the browser (Milestone 1): Project Manager (`m1-boot.png`), the tutorial project window in Agent mode after onboarding and a reload (`m1-agent-mode-after-reload.png`, onboarding stayed done), Project Manager listing the project (`m1-project-manager-recent.png`). Served over HTTPS at https://ottiliserver02.tailf3a9d6.ts.net:18490 (Tailnet).
- [x] Login: the door signs the member in with the Platform (the local test world uses the door's development password form). Inside the app the Account panel and the user menu show the Platform member, read live from `GET /v2/profile` through the member's gate (`t3-settings-account-platform.png`, `t3-user-menu-platform-account.png`). Stytch and PostHog are removed: no `posthog-*` package is left in any `package.json` or in `pnpm-lock.yaml`, and nothing imports one (checked 2026-12-06); the remaining mentions are comments in the local no-op analytics layer.
- [x] Agent harness: Alran Code is the only agent in the runtime, main process and UI; Settings > Agent lists Alran Code only and the chat uses "Alran Code default" (`t2-settings-alran-code-only.png`). Stored models and sessions of removed agents fall back to Alran Code.
- [~] Agent mode: Alran Code runs in the member's sandbox and answers in the browser chat (`t10-alran-code-answer.png`). Model calls go sandbox -> loopback forwarder -> Platform gate `/ai/v1/*` -> Ottili AI Platform with the host's credential (`ALRAN_AI_URL`, `ALRAN_AI_SESSION_FILE`, `ALRAN_AI_MEMBERS`); no login in the sandbox. Answering a permission in the browser is not proven yet: blocked since 2026-12-05 15:41 because the host's AI credential (`ALRAN_AI_SESSION_FILE`, a production Platform login of the owner) has expired; the AI Platform answers `401 invalid_session` and the gate turns that into `503 ai_host_credential_expired` (door log `[platform-gate] AI Platform refused the host credential`). Every agent run fails until the owner renews that login; I did not touch the production login. `alice` is also not in `ALRAN_AI_MEMBERS`, so her model calls are refused with `503 ai_not_configured` even with a fresh credential. Decision: stage 1 "browser permissions" means the app's own permission widget (`ToolPermissionWidget`) answered in the browser; the Platform route `/v2/alran/sessions/{id}/permissions` belongs to the Platform-hosted runtime and is wired with the stage 2 runner ("Needs you").
- [x] Chat histories on the Platform (owner decision 2026-12-05: the agent runs in the member sandbox, the history lives in agent-governance). Every session of a Platform project is a member session (`runner: member`, `client_ref` = local id; Platform PR #123) and its rows are recorded as transcript entries every 10 s (`sessionMirror.ts`, `sessionMirrorManager.ts`, state in `.alran-sync/sessions.json`). A new sandbox restores them before the project window opens: proven by moving the member's data aside, opening the project in a fresh sandbox (10 sessions, 197 messages restored, `t11-restored-sessions.png`) and moving it back. Alran Code's own session id is not carried over, so the next prompt in a restored session starts a new Alran Code session. Permissions through `/v2/alran/sessions/{id}/permissions` are not wired.
- [~] Files mode on Ottili Files (task 4). Done and used in the running app as `owner`:
  - Project Manager lists the company's Platform projects (`t4-project-manager-platform-projects.png`); opening one binds it to its Files folder (`metadata.alran.files_root_folder_id`) and builds `/home/alran/projects/<project-id>`.
  - A file written in Ottili Files appears in the working copy and the file tree (`t4-files-pulled-from-ottili-files.png`).
  - A file written in the app (terminal) is stored as a version in Ottili Files (`t4-file-written-in-app.png`, checked through the Files API).
  - Concurrent edits on different lines are merged three-way and stored as a new version; a conflicting state keeps a conflict copy next to the file (`t4-concurrent-edit-merged.png`).
  - Platform side: change feed and `base_version` precondition, Ottili-ONE/ottili-platform#122 (draft).
  - File history lists every stored Ottili Files version of a synced file next to the local snapshots and opens its content from Files (`t12-history-files-versions.png`; `filesHistory.ts`). Files versions are read-only in the dialog.
  - A Platform project's window, sidebar and project rail show the project's name, recorded in `.alran-sync/project.json` when the project opens, instead of its id folder (`t12-project-name.png`; `projectDisplayName.ts`).
  - Sync status in the file sidebar header: one icon for synced, syncing (with the number of changes) and failing, and on click the files tracked, the last sync time, recent conflicts and failures (`t12-sync-status.png`, `t12-sync-syncing.png`; `ProjectSyncIndicator.tsx`, pushed by main on every change through `platform-projects:sync-status-changed`).
  Open in task 4: browser uploads to Files, lazy large files (files over 32 MB stay local and are reported), git bundle, the project name in the Project Manager's recent list.
- [~] Settings on the Platform (alran-workspace). The app settings live on the member's sandbox disk, so they survive reload and instance restart. Theme and default model are also kept in `/v2/alran/settings` (`settingsSync.ts`, `settingsSyncManager.ts`, a pass every 15 s, state in `<userData>/platform-settings-sync.json`): a change here is saved there, a change made elsewhere is applied here, and a new sandbox starts with them. On its first pass an instance keeps its own choices and fills only settings still at their default. Live: theme applied from the Platform and theme saved on the Platform (log `[SettingsSync]`). Other settings have no field on the Platform yet.
- [x] Memory on the Platform (`/v2/agent-memory`): a Platform project's agent memory (the memory engine's fact files in `alran-local/voice-memory`) and the project's company memory on the Platform (namespace = project id) stay the same, a pass when the project opens and every 30 s (`memorySync.ts`, `memorySyncManager.ts`, state in `.alran-sync/memory-sync.json`, log `[ProjectSync] memory: ...`). Memories are matched by the SHA-256 of their text. Used as `alice` on 2026-12-06: a fact added in Project > Memory reached the Platform as a company note (`s1-memsync-1-added.png`); a note created on the Platform appeared in her Memory view under its category (`s1-memsync-2-received.png`); deleting her fact in the view made the Platform forget it, the Platform note stayed (`s1-memsync-3-deleted.png`, Platform list checked through her gate socket). Decisions: company scope with namespace = project id, because the fact files already travel to every member with Files sync, so a per-user scope would not keep them private; a memory forgotten on the Platform is not deleted locally (a sync pass does not remove a member's files), it stays and is not sent again; a note another member may not forget (Platform: creator or admin only) is not retried and not written back. Not checked: two members at once, the 500-file import batches with real volume.
- [x] Plugin and Skill Library: Settings > Plugins & Skills (Agent group, i18n) lists the member's library on the Platform (`/v2/alran/library`) with search, category, "only enabled" and paging; Enable/Disable saves the choice on the Platform, and a main-process sync (`librarySync.ts`, `librarySyncManager.ts`, a pass after every change and every 5 minutes, log `[Library]`) installs the enabled set into the instance's Alran Code with the `alran` CLI and removes what was disabled. The panel shows Installing, Installed, Removing and failures from the sync status. Used as `alice` on 2026-12-06: plugin `skill-seekers` installed (`s1-library-plugin-installed.png`, files in her `.alran/plugins`) and removed again (`s1-library-plugin-removed.png`); a skill installed and removed (`s1-library-skill-installed.png`, `s1-library-skill-removed.png`); the German panel (`s1-library-de-DE.png`). Decisions: the sync removes only items it installed or adopted, never a plugin the member installed by hand; the Claude Code plugin panel is hidden in the browser (`claudeCodePlugins` capability), since an instance runs Alran Code only; on the desktop the route shows "not connected". Not checked: that an Alran Code session uses the installed plugin (the host AI credential has expired).
- [ ] Desktop-only features hidden or disabled by capability flag (partly: `nimbalystCollab` hides organization, mobile sync, shared links and Cloudflare sandboxes)
- [x] Built-in extensions in the browser: 19 renderer extensions load over the IPC file bridge at startup without errors (Memory and Crew stay off until the member turns them on, as on the desktop). Every built-in extension backend (memory engine, crew runtime, knowledge curator, run manager, GitHub issues importer) starts in the member's instance: the host build now emits `extensionBackendBootstrap.js` next to `instance.cjs` (`vite.host-backend.config.ts`). Used as `alice`: Settings > Installed shows `memory-engine (utility-process) RUNNING` (`s1-extension-backend-running.png`); after turning Alran Memory on, Project > Memory shows the index built by the backend: coverage ready, chunks and tracker indexed, local keyword search, auto-refresh on file change (`s1-memory-backend-indexed.png`).
- [ ] Secondary windows as tabs; context menus in the browser
- [x] Project settings show the Platform project: Project > Appearance names the project ("Website") and derives its initials from the name instead of the id folder; Appearance and the Agent Permissions header go through i18n, and the Agent Permissions header no longer names Claude Code CLI or OpenAI Codex (neither runs in Alran). Used as `alice` in English and German (`s1-appearance-project-name-de.png`, `s1-permissions-header-en.png`). The settings navigation itself is still English.
- [x] packages/web removed (e0d47dc91)
- [x] App started, URL handed over (https://ottiliserver02.tailf3a9d6.ts.net:18490, Tailnet only)

## Stage 0 of the architecture proposal (2026-12-05)

Order 0.1, 0.2, 0.3, 0.4, then the rest. Each item has an evidence file here.

- [x] 0.1 Sandbox isolation: own uid, namespaces, no capabilities, resource limits, own disk, egress only through the proxy (`STAGE0-1-SANDBOX.md`).
- [x] 0.2 Idle shutdown keeps running agent sessions alive and stops afterwards (`STAGE0-2-IDLE.md`). `ALRAN_HOST_IDLE_SECONDS` is 900.
- [x] 0.3 Identity: authorship and the Account panel use the Ottili member; the name is saved in the Ottili profile (`STAGE0-3-IDENTITY.md`). Also fixed: the welcome dialog came back on every reload.
- [x] 0.4 Errors: `onAuthStateChange` gone, tracker items without a shared tracker show "lokal" instead of "Sync pending", the agent names itself Alran in the web app, Platform projects show their name instead of the `proj_` id (`STAGE0-4-ERRORS.md`). The trust dialog was not seen live (unit test only).
- [x] 0.5 Memory and start time per instance: socket ready in under 1 s, app usable after 8 to 9 s cold and 4 to 5 s on reload; about 0.5 GiB peak at start, 0.2 to 0.45 GiB idle (`STAGE0-5-RESOURCES.md`). Measured while the test gate ran.
- [x] 0.6 Task contract proposal (document only, for the owner): written in [TASK-CONTRACT-PROPOSAL.md](./TASK-CONTRACT-PROPOSAL.md), waiting for the owner. Nothing implemented, no Platform contract changed.
- [x] 0.7 Merged into main with a merge commit (1e583aac0, pushed 2026-12-06, gate green: 2046 files, 17223 tests); packages/web removed before the merge.

Unit test gate (2026-12-05): `pnpm typecheck` passes and the full vitest suite passes (2032 files, 17162 tests). It had hung because the root vitest config had lost the Electron setup, the `electron-log/renderer` stub and the node-only routing when PR #1 removed the desktop package; restored on 2026-12-05. Tests that asserted removed providers, Stytch or PostHog were rewritten for Alran Code or removed with their feature.

## Architecture as built

- `packages/electron` restored from `f42a23d4a` (before PR #1, includes the PR #2 activity view), renamed to Alran. Copyright and third-party notices unchanged.
- Browser build `vite.web.config.ts` -> `out/web`: the renderer and the real preload unchanged; `electron` resolves to `src/web/electronBridge.ts` (IPC over one WebSocket); `src/web/boot.ts` connects, takes the main-process window for this tab, then loads the renderer.
- Host instance `vite.host.config.ts` -> `out/web-host/instance.cjs`: the real main process (`src/main/bootstrap.ts`) on Node with `electron` resolved to `src/web-host/electron` (windows are tabs, `ipcMain` is the WebSocket, dialogs and tray throw "not available in the browser").
- Door `web-host/server.mjs`: Platform sign-in (OIDC handoff; development password form only with ALRAN_DEV_PASSWORD_LOGIN against a loopback Platform), `/v2` proxy, `/alran-host/ws` piped to the member's instance. `web-host/instances.mjs` starts one instance per member in bubblewrap (read-only system and app, member directory as `/home/alran`, private /tmp and PID/IPC/UTS namespaces).
- Inventory of every `window.electronAPI` call: `docs/alran/ELECTRONAPI-INVENTORY.md`.

## How to run (local)

Platform for development (gateway on 127.0.0.1:36933, real services incl. Files and Projects, data in `alran_live_*`): `ALRAN_PLATFORM_DIR=<platform checkout with #121 and #122> OTTILI_PG_ADMIN_URL=... ALRAN_DEV_USERS=... node packages/electron/web-host/dev/local-platform.mjs --runtime sandbox --persist alran_live --gateway-port 36933`. The integration checkout used here is `/ottili/work/worktrees/ottili-platform/alran-live-20261205` (branch `integration/alran-live-20261205`). Restarting it ends every Platform session; members sign in again.


```
cd packages/electron
NODE_ENV=production ../../node_modules/.bin/vite build -c vite.web.config.ts
NODE_ENV=production ../../node_modules/.bin/vite build -c vite.host.config.ts
node build/build-worker.js            # database workers (out/*.bundle.js)
cd web-host && ALRAN_PLATFORM_URL=http://127.0.0.1:<gateway> ALRAN_PUBLIC_URL=http://<host>:18490 \
  PORT=18490 HOST=<host> ALRAN_DEV_PASSWORD_LOGIN=1 ALRAN_HOST_ROOT=<data dir> node server.mjs
```

better-sqlite3 must be built for Node (`npm run build-release` in `node_modules/better-sqlite3`).

Ottili Files bytes are in Hetzner Object Storage since 2026-12-05: bucket `ott`, prefix `alran-dev/` (the bucket's `test/` and `openrouter-*` prefixes belong to other uses and are never touched). The Platform reads `FILES_OBJECT_STORE=s3` and `FILES_S3_*` from `/root/.config/ottili-secrets/alran-dev-files-s3.env` (0600, outside every repository), sourced by the start script. The Platform's S3 client sends path-style requests without a bucket name, so `FILES_S3_ENDPOINT` is the bucket host `https://ott.nbg1.your-objectstorage.com` and `FILES_S3_REGION=nbg1`. The 344 objects written before the switch were copied with their keys unchanged and each was read back and compared; the filesystem copy under `runtime-live/files` was kept.


## Known gaps

- Extensions that ship no `dist/` (canvas, feedback, planning are Claude-plugin-only; example-theme is alpha-only) have no renderer module; that is how they are built, not a browser gap. Extension asset paths beyond the entry module (PDF worker, Excalidraw chunks) are not checked in the browser yet.
- Model calls need the host's AI credential; it expired on 2026-12-05 and has to be renewed by the owner (see Agent mode).
- Secondary windows (team management, usage report, database browser) open as hidden windows in the instance; the browser has no tab for them yet.
- Instance state (SQLite, settings store) lives in the member's sandbox directory; chat history and settings move to the Platform in tasks 5 and 6.
- The instance reaches the Platform only through `platform.sock` in its run directory (`web-host/platformGate.mjs`): the door adds the member's own live session, refuses `/v2/auth/*` and path traversal, and strips cookies. The instance never holds a Platform credential.

## Notes

- 2026-12-04 23:20 the server disk ran full; the owner had it cleaned. The cleanup removed the worktrees' `node_modules` (reinstalled; better-sqlite3 rebuilt for Node) and the local Platform stack was restarted (new gateway port, see the session file).
- The renderer needs a secure context (crypto.randomUUID): the door serves HTTPS with ALRAN_TLS_CERT/ALRAN_TLS_KEY (the host's existing Tailscale certificate, read only).
- The tutorial's agent sessions are seeded demo transcripts that still name Claude; no agent has run yet.
