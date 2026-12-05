# Stage 0.2: idle shutdown that respects running agents

Date: 2026-12-05. Checked live as the signed-in owner (member `co_7M1EV8N2FW9P3GXAQ4H3/usr_WNER0000000000000000`) at https://ottiliserver02.tailf3a9d6.ts.net:18490.

## Before

The instance stopped a fixed time after its last browser tab closed, even while an Alran Code session was still working. Closing the tab during a long run killed the run.

## Now

`src/web-host/idleGuard.ts`, used by `src/web-host/instance.ts`:

- With a tab open the instance never stops.
- When the last tab closes, a countdown of `ALRAN_HOST_IDLE_SECONDS` (default 900) starts. A tab that opens again cancels it.
- When the countdown ends and an agent session is still running (`getSessionStateManager().getRunningSessionIds()`), the instance keeps running, logs `[alran-host] no tab open, kept running: N agent session(s) running` once, and checks again every 60 s.
- When no tab is open and no session runs, it logs `[alran-host] idle for N s with no tab and no running agent session, stopping` and quits cleanly (database shut down, exit 0).

At start the instance also reads the member's Ottili profile once and logs `Ottili profile read (name set|not set)` or the error. This shows early in the door log whether the gate works.

## Evidence

Measured with the idle time temporarily set to 60 s (now back at 900 s):

- `s0-2-agent-running.png`: a prompt that keeps Alran Code busy for about 150 s (a `sleep 150` in the member terminal through the agent). The tab was then closed at 22:05:48.
- Door log, in order:
  - 22:06:48 `[alran-host] no tab open, kept running: 1 agent session(s) running`
  - the agent finished at 22:08:07
  - 22:08:48 `[alran-host] idle for 60 s with no tab and no running agent session, stopping`, then `instance quitting (0)` and `exited (0)`
- `s0-2-after-reopen.png`: opening the app again started a new instance; the session shows the finished run ("Finished in 2m 39s", 22:08:07).
- Unit tests: `src/web-host/__tests__/idleGuard.test.ts` (stops after the idle time; stays up while an agent runs and stops once it finished; never stops with a tab open, and a reopened tab cancels the countdown).

## Limits and open points

- Only running agent sessions count as busy. A long command a member started by hand in the terminal, without an agent, does not keep the instance up. Decision: that is acceptable for now, because terminals are bound to the open tab anyway; stage 2 moves agent runs to the runner, independent of the instance.
- On every clean quit the log shows `SQLiteProxy worker exited with code 1`. This was already the case before this change (seen at 20:14 and 20:31). Not fixed yet.
