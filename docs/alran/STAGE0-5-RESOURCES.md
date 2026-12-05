# Stage 0.5: memory and start time per member instance

Date: 2026-12-05, 23:00 UTC. Measured on ottiliserver02 (8 cores, 15.6 GB RAM) with two member instances running (owner and `alice`).

Conditions that make these numbers pessimistic: the pre-push gate (typecheck and the full vitest suite) ran at the same time, load average 11.6 on 8 cores, and the host had about 4 GB available, so the kernel had moved parts of the idle instances to swap.

## Method

- Every instance runs in its own systemd scope (`alran-member-<hash>-<id>.scope`, memory limit 4 GiB). Memory comes from that cgroup: `memory.current` (RAM), `memory.swap.current`, `memory.peak`, `pids.current`.
- Start time: alice's instance was stopped cleanly through its host socket (`POST /quit`, the same path the idle shutdown uses), then a signed-in browser opened the app. Measured from navigation start to (a) the instance's host socket existing and (b) the app shell rendered (the workspace header attached to the DOM). Then one browser reload with the instance already running. Three rounds.

## Start time

| Round | Instance socket ready | App usable, cold instance | Reload, instance running |
| --- | --- | --- | --- |
| 1 | 0.9 s | 9.3 s | 5.3 s |
| 2 | 0.7 s | 9.0 s | 3.9 s |
| 3 | 0.7 s | 7.7 s | 3.6 s |

The sandbox and the Node process start in under a second. Most of the cold time is the main process initialising (database, extensions, workspace) and the renderer loading. A reload with a running instance costs 3.6 to 5.3 s, which is mostly the renderer bundle and its first IPC round trips.

## Memory

| Instance | State | RAM | Swap | Peak | Processes |
| --- | --- | --- | --- | --- | --- |
| alice | freshly started, idle, no tab | 180 MiB | 0 | 529 MiB | 14 |
| alice (before the restart) | one tab, agent run with model error, then idle | 140 MiB | 308 MiB | 534 MiB | 25 |
| owner | one tab, one agent run, then idle | 39 MiB | 278 MiB | 507 MiB | 27 |

Inside the scope there is one Node process (about 210 MiB resident when idle) plus the two bubblewrap processes (1 to 2 MiB). The peak of about 0.5 GiB comes from start-up, and every instance reaches it, whether or not an agent ran.

## What this means

- Budget about 0.5 GiB per active member while instances start, and 0.2 to 0.45 GiB per idle member (RAM plus swap). The 4 GiB limit per member leaves room for agent runs and terminals.
- On this server, with the current other load, about 6 to 8 members can be active at once before swapping hurts. Idle shutdown (0.2, 900 s) releases the memory of members who closed their tabs.
- The cold start of about 8 to 9 s happens only for the first tab after an idle shutdown or a door restart. It is the main thing a member notices.

## Not measured

- Many members starting at the same moment (only one instance started at a time).
- A long agent run with many tool calls, and terminals with heavy processes. The model provider returned 503 for alice during this period, so her run ended early.
- Start time on an otherwise idle host.

## Found on the way

Every instance logs `extensionBackendBootstrap.js not found` for the built-in extension backends (memory engine, crew runtime, knowledge curator, run manager, GitHub issues importer). The host build does not emit that file. This belongs to stage 1 ("built-in extensions over HTTP") and is listed in the handover.
