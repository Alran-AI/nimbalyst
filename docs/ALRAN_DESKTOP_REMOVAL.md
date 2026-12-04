# Alran: desktop removal record

Alran is a browser client of the Ottili Platform backend (REST `/v2/*`, SSE, collab WebSocket) with a server-side agent harness. This file records what was removed from the Nimbalyst fork because it only served the Electron desktop or the Nimbalyst-server model, and what was kept and why.

## Removed

| Path | Reason |
| --- | --- |
| `packages/electron` | The desktop shell itself (main process, preload, renderer, auto-updater, local login, PGlite/SQLite). Removed in PR #1. |
| `packages/node` | Headless Node host that ran agent sessions locally against a local database; the Ottili Platform harness replaces it. |
| `packages/cloudflare-sandbox` | Cloudflare container that packaged `packages/node` into the user's own account; same model as above. |
| `packages/opencode-plugin` | File-snapshot plugin for a locally spawned OpenCode process. |
| `packages/marketplace` | Worker for the Nimbalyst extension marketplace (extensions.nimbalyst.com). |
| `packages/browser-extension` | Web clipper that posted to the desktop app over `http://127.0.0.1`; requires the desktop app. |
| `packages/runtime/src/electron/`, `src/electronMain.ts` | Claude CLI environment and runtime recovery for the packaged app, and the Electron main-process entry. |
| `packages/runtime/src/ai/server/` (providers, protocols, `SessionManager`, `ProviderFactory`, permissions, MCP config, attachments) | Local agent execution: spawned the claude, codex, opencode, copilot, cursor, grok and gemini CLIs via `child_process`, or called model APIs with locally held keys. Agents run server-side now. |
| `@agentclientprotocol/sdk`, `@anthropic-ai/claude-agent-sdk`, `@zed-industries/codex-acp`, `shell-quote` (runtime deps) | Only the removed local providers used them. |
| Static gates `check-session-archive-writes`, `check-tracker-policy-reads`, `main-bundle-graph-policy`, `main-bundle-require-policy` and tests of already-deleted gates | Their whole scope was Electron code. |
| CI steps "Sandbox artifact and image checks" and "Build Node package" | Their packages are gone. |

## Kept

| Path | Reason |
| --- | --- |
| `packages/runtime/src/ai/server/types.ts`, `transcript/`, `interactivePromptTools.ts`, `effortLevels.ts`, `toolLookupIds.ts`, small parsers | Transcript types and parsers the browser UI uses to render agent output; no process spawning. |
| `packages/runtime/src/storage/` | Store-agnostic repositories (injected stores, no Node APIs); the browser app can back them with REST. |
| `packages/runtime/src/host/hostEnvironment.ts` | Small injected host abstraction still referenced by kept modules. |
| `packages/cli`, `packages/local-wiki`, `packages/wiki-web` | Standalone `nim` CLI and local wiki, plus the `alran-wiki` agent plugin that runs it (`scripts/build-wiki-plugin.mjs`, `scripts/wiki-repo/`). Not desktop-bound, and entangled with the knowledge extension's skill generation. Needs a product decision; its remote side still targets the old sync server. |
| `packages/ios`, `packages/android` | Out of scope for this change; only their crypto test vectors were regenerated. |

## Follow-ups

- `packages/runtime/src/ui/AgentTranscript/components/__tests__/TutorialSessionFixtures.test.tsx` is excluded in `vitest.config.ts`: it reads tutorial fixtures that lived in `packages/electron/resources`. The web app should own tutorial content and re-enable it.
- `packages/runtime/tsconfig.node.json` (`build:node`) now emits only the sync and session-store subset; drop it once no Node consumer remains (iOS transcript CI still runs it).
- Repository docs (`CLAUDE.md`, `docs/*`, `packages/runtime/CLAUDE.md`) still describe the Electron app and local providers.
