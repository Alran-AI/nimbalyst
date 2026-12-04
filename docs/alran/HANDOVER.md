# Alran in the browser on the Ottili Platform: handover

Updated: 2026-12-04 23:55 (Europe/Berlin). Branch `feat/alran-renderer-browser-20261204`, worktree `/ottili/work/worktrees/nimbalyst/alran-renderer-browser-20261204`.

## Goal (owner, 2026-12-04)

The real Nimbalyst renderer, named Alran, runs in the browser and is coupled fully to the Ottili Platform: login, Alran Code as the only agent harness, settings, custom features such as memory, Plugin Library, chat histories, and all files through Ottili Files. An item is done only when it was used in the running app as a signed-in member.

## Checklist (done = used in the running app as a signed-in member)

- [x] Real renderer boots in the browser (Milestone 1): Project Manager (`m1-boot.png`), the tutorial project window in Agent mode after onboarding and a reload (`m1-agent-mode-after-reload.png`, onboarding stayed done), Project Manager listing the project (`m1-project-manager-recent.png`). Served over HTTPS at https://ottiliserver02.tailf3a9d6.ts.net:18490 (Tailnet).
- [ ] Login (Platform OIDC; the local test world uses the door's development password form)
- [ ] Agent harness: Alran Code only (Claude Code, Codex and the other agents removed, with their settings, onboarding and UI entries)
- [ ] Agent mode: start a run, see the transcript, answer permissions
- [ ] Chat histories persist and reappear after reload and after an instance restart
- [ ] Files mode: project files from Ottili Files (sync design in FILES-SYNC-DESIGN.md, awaiting approval)
- [ ] Settings persist across reload
- [ ] Memory
- [ ] Plugin Library (Alran Code store)
- [ ] Desktop-only features hidden or disabled by capability flag
- [ ] App started, URL handed over

## Architecture as built

- `packages/electron` restored from `f42a23d4a` (before PR #1, includes the PR #2 activity view), renamed to Alran. Copyright and third-party notices unchanged.
- Browser build `vite.web.config.ts` -> `out/web`: the renderer and the real preload unchanged; `electron` resolves to `src/web/electronBridge.ts` (IPC over one WebSocket); `src/web/boot.ts` connects, takes the main-process window for this tab, then loads the renderer.
- Host instance `vite.host.config.ts` -> `out/web-host/instance.cjs`: the real main process (`src/main/bootstrap.ts`) on Node with `electron` resolved to `src/web-host/electron` (windows are tabs, `ipcMain` is the WebSocket, dialogs and tray throw "not available in the browser").
- Door `web-host/server.mjs`: Platform sign-in (OIDC handoff; development password form only with ALRAN_DEV_PASSWORD_LOGIN against a loopback Platform), `/v2` proxy, `/alran-host/ws` piped to the member's instance. `web-host/instances.mjs` starts one instance per member in bubblewrap (read-only system and app, member directory as `/home/alran`, private /tmp and PID/IPC/UTS namespaces).
- Inventory of every `window.electronAPI` call: `docs/alran/ELECTRONAPI-INVENTORY.md`.

## How to run (local)

```
cd packages/electron
NODE_ENV=production ../../node_modules/.bin/vite build -c vite.web.config.ts
NODE_ENV=production ../../node_modules/.bin/vite build -c vite.host.config.ts
node build/build-worker.js            # database workers (out/*.bundle.js)
cd web-host && ALRAN_PLATFORM_URL=http://127.0.0.1:<gateway> ALRAN_PUBLIC_URL=http://<host>:18490 \
  PORT=18490 HOST=<host> ALRAN_DEV_PASSWORD_LOGIN=1 ALRAN_HOST_ROOT=<data dir> node server.mjs
```

better-sqlite3 must be built for Node (`npm run build-release` in `node_modules/better-sqlite3`).

## Known gaps after Milestone 1

- Built-in extensions are not built (`dist/` missing) and extension modules are loaded from disk paths the browser cannot fetch: needs the extension build and an HTTP route for extension assets.
- Secondary windows (team management, usage report, database browser) open as hidden windows in the instance; the browser has no tab for them yet.
- The renderer still lists Claude Code, Codex and other agents; harness removal is the next work item.
- Instance state (SQLite, settings store) lives in the member's sandbox directory; chat history and settings move to the Platform in the next steps.
- PostHog analytics code is still present in the restored main process and must be removed (PR #1 had removed it).

## Notes

- 2026-12-04 23:20 the server disk ran full; the owner had it cleaned. The cleanup removed the worktrees' `node_modules` (reinstalled; better-sqlite3 rebuilt for Node) and the local Platform stack was restarted (new gateway port, see the session file).
- The renderer needs a secure context (crypto.randomUUID): the door serves HTTPS with ALRAN_TLS_CERT/ALRAN_TLS_KEY (the host's existing Tailscale certificate, read only).
- The tutorial's agent sessions are seeded demo transcripts that still name Claude; no agent has run yet.
