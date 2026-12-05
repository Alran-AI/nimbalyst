# Stage 0.3: identity of the signed-in Ottili member

Date: 2026-12-05. Checked live as the owner (`usr_WNER0000000000000000`) and as the second development member `alice` (`usr_ACE00000000000000000`), both in company `co_7M1EV8N2FW9P3GXAQ4H3`, at https://ottiliserver02.tailf3a9d6.ts.net:18490.

## Before

`collabSession.ts` is a stub with no Nimbalyst account, so `getUserEmail()` returned null and authorship of tracker items and agent work fell back to git config or "Local User". The Account panel showed the member id only, and the name could not be set.

## Now

- `src/main/services/platform/PlatformAccount.ts`: `getPlatformIdentity()` gives the member's subject, company and the display name from their Ottili profile (`GET /v2/profile` through the member's gate). `setPlatformDisplayName(name)` checks it (1 to 120 characters, trimmed) and saves it with `PATCH /v2/profile {display_name}`. That is the existing Platform contract; nothing on the Platform changed.
- `src/main/services/TrackerIdentityService.ts`: the Ottili member comes first. Authorship uses the profile name, else the git user name, else the member id; never "Local User".
- IPC `account:set-display-name` (`SettingsHandlers.ts`, `preload/index.ts`, `electron.d.ts`).
- Settings > Account (`PlatformAccountPanel.tsx`): a name field with Save, the member id, the company and sign out. All strings go through the new i18n module (`src/renderer/i18n`, English and German, locale from the browser). German uses "du" and no gendered forms.

Decisions:

- Email stays null. The Platform profile has no email field, and inventing one would be fake data.
- `collabSession.ts` stays a stub. Making it look signed in would switch on the Nimbalyst cloud sync paths. The few remaining `getUserEmail()` callers (DocumentSyncHandlers, TeamService, SettingsControlService) are behind the disabled collaboration session.
- git `user.name` and `user.email` in the sandbox are not set automatically, because there is no email source.
- The save was proven with the test member `alice`, not with the owner, so no made-up name was written into the owner's real profile.

## Evidence

- `s0-3-account-before.png`: the owner's panel in German ("Konto"), empty name field, hint that no name is set, member id and company.
- `s0-3-alice-saved.png`: `alice` typed "Alice (Testmitglied)" and saved; the panel shows "In deinem Ottili-Profil gespeichert."
- Through alice's gate socket, `GET /v2/profile` returns `usr_ACE00000000000000000` with `display_name` `'Alice (Testmitglied)'`.
- Door log at instance start: `[alran-host] Ottili profile read (name not set)`.
- Unit tests: `TrackerIdentityService.test.ts` (attributes to the member id, never "Local User"; after a save the `PATCH {"display_name":"Ada Lovelace"}` goes to the gate and the identity uses the name; an empty name is refused), `AccountSettingsPanels.test.tsx` (the panel saves the typed name), `src/renderer/i18n/__tests__/i18n.test.ts` (German for `de-*`, same keys in both catalogs).

## Found on the way and fixed

A new member saw the welcome dialog after every reload, even after completing it. The `onboarding=1` flag is fixed in the window URL, and a browser reload keeps it. `WorkspaceManagerOnboarding.tsx` now asks the stored state first and shows the dialog only when onboarding is not done (or the state cannot be read). Live: `s0-3-alice-reload-no-onboarding.png`, alice reloads and gets the Project Manager without the dialog. Tests in `WorkspaceManagerOnboarding.test.tsx`.

## Open points

- The welcome dialog still asks for an email for product updates, collects analytics consent and links Nimbalyst's terms of service. That belongs to stage 1 (PostHog removal, Platform-owned account data).
- Most existing UI strings are not yet in the i18n module (for example the Settings tabs "Application / Account / Project"). Migrating them is stage 1 work.
- The trust dialog for a new member names the project by its raw id (`proj_...`). That is item 0.4.
