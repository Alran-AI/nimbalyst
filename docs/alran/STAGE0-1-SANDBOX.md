# Stage 0.1: member sandbox isolation

Date: 2026-12-05. Checked live as the signed-in owner (dev Platform, member `co_7M1EV8N2FW9P3GXAQ4H3/usr_WNER0000000000000000`) at https://ottiliserver02.tailf3a9d6.ts.net:18490.

## Before

The instance ran in bubblewrap as uid 0 with every capability, in the host network namespace, with the host's whole `/etc`, and with no memory, CPU, process or disk limits. From a member terminal, every service on the server's loopback, the Tailnet and the LAN was reachable.

## Now

Each member instance is started by the door (`web-host/instances.mjs`) as:

1. `systemd-run --scope` with `MemoryMax=4G`, `MemorySwapMax=1G`, `CPUQuota=200%`, `TasksMax=1024` (override with `ALRAN_HOST_MEMORY_MAX`, `_SWAP_MAX`, `_CPU_QUOTA`, `_TASKS_MAX`; `ALRAN_HOST_LIMITS=none` turns limits off).
2. `setpriv` drops the door's root to the member's own sandbox uid (from 200000, recorded in `<root>/sandbox-uids.json`), clears groups, empties the capability bounding set and sets a parent-death signal so a killed door never leaves a sandbox behind.
3. `bwrap` with its own user, pid, ipc, uts (hostname `alran`), cgroup and network namespace, `--cap-drop ALL`, a 1 GB `/tmp` tmpfs (`ALRAN_HOST_TMP_MB`) and a minimal `/etc`: only the files in `ETC_FILES` plus generated `passwd`, `group`, `hosts` and `resolv.conf`.
4. The member directory is the member's own sparse ext4 image (`<root>/disks/<company>/<subject>.ext4`, 5 GB by default, `ALRAN_HOST_DISK_GB`), loop-mounted with `nosuid,nodev` (`web-host/memberDisk.mjs`). Existing data is copied in; the original stays as `<subject>.pre-disk-<timestamp>`.

Network: the namespace has only loopback. The instance runs a relay on `127.0.0.1:3128` (`src/web-host/egressRelay.ts`) to the door's egress proxy on a Unix socket (`web-host/egressProxy.mjs`). `HTTP(S)_PROXY` of every process in the sandbox names the relay. The proxy allows ports 80 and 443 only, resolves names itself and refuses loopback, private, carrier-grade NAT (Tailnet), link-local, multicast, reserved, ULA and the host's own addresses, then connects to the address it checked. Refusals are logged as `[egress <company>/<subject>] refused ...` in the door log. Model calls and the Platform gate keep their Unix sockets.

Stopping: the door asks the instance to quit over `POST /quit` on its socket (so the database shuts down cleanly), SIGKILL after 15 s. On SIGTERM or SIGINT the door stops all instances first.

## Evidence

- `s0-1-sandbox-terminal-probes.png`: the member terminal in the app. `id` is `alran` 1000. Direct TCP to `127.0.0.1:18490` (door), `127.0.0.1:36933` (Platform gateway), `100.93.124.102:18490` (Tailnet) and `192.168.1.1:80` is unreachable. The Tailnet name through the proxy is refused (403), `169.254.169.254` is refused with "resolves to a non-public address". `npm view left-pad version` returns 1.3.0 and `git ls-remote https://github.com/octocat/Hello-World.git` returns the HEAD commit.
- `s0-1-sandbox-agent-model-call.png`: Alran Code answers in the chat (4.6 s and 4.0 s turns) through the loopback forwarder and the Platform gate.
- Door log lines: `[disk ...] created 5 GB image ...`, `[disk ...] copied existing data into the image; original kept at .../usr_WNER0000000000000000.pre-disk-2026-12-05T21-43-11-209Z`, `instance ... ready for usr_WNER0000000000000000`, and the egress refusals for `192.168.1.1:80`, `169.254.169.254:80`, `100.93.124.102:18490` and the Tailnet name.
- Dry run as root before going live (test member, removed afterwards): `CapEff` and `CapBnd` 0, `NoNewPrivs` 1, cgroup `memory.max` 4G, `cpu.max 200000 100000`, `pids.max 1024`; `/root` and the workspace are absent in the sandbox; killing the parent leaves no sandbox processes.
- Unit tests: `src/web-host/__tests__/egressProxy.test.ts` (address classification incl. IPv4-mapped IPv6, the proxy refusing local, Tailnet, LAN, mixed and non-443 targets, limit parsing, the systemd scope arguments, sandbox uid allocation).

## Limits and open points

- Free disk on the server is about 12 GB, so the default member image is 5 GB. Images are sparse; they only use what is written.
- The pre-disk copy of the owner's data (`usr_WNER0000000000000000.pre-disk-2026-12-05T21-43-11-209Z`) is kept on purpose. Deleting it is for the owner to decide.
- Without root (development without systemd), limits, uid drop and the disk image are skipped and the door logs that; namespaces and the egress proxy still apply.
- The hostname `alran` (instead of the server's name) takes effect at the next instance start.
