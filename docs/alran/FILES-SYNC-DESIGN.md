# Alran files on Ottili Files: sync design (for approval, not built)

Status: approved by the owner on 2026-12-04; being built. Platform gaps checked on 2026-12-05 (below); change feed and upload precondition built in Ottili-ONE/ottili-platform#122, project binding through project metadata in Alran (`services/platform/platformProjects.ts`).

## Rule

Ottili Files is the only store of a project's files. Alran keeps no second file store. The agent and the main-process services (file tree, editors, trackers, git) work on a real folder inside the member's sandbox, but that folder is a working copy: it is created from Ottili Files, and every change goes back to Ottili Files.

## What maps to what

| Alran | Ottili Files (exists today in `services/gateway/src/domains/files.mjs`) |
| --- | --- |
| Project | A top-level folder of the company (`/v2/files/folders`), recorded as the project's root folder id. Project membership comes from `/v2/projects` (exists). |
| Folder in the project | Folder (`parent_folder_id`, `revision`, `deleted_at`). |
| File | File (`file_id`, `folder_id`, `revision`, versions through upload sessions). |
| Save | New version: `POST /v2/files/{id}/uploads` -> bytes or parts -> `complete` with the `sha256` digest. |
| Rename / move | `POST /v2/files/{id}/rename`, `PUT /v2/files/{id}/folder`. |
| Delete | `DELETE /v2/files/{id}` (tombstone, `deleted_at`), restore with `/restore`. |
| Large files | Multipart upload (`/parts`, `/parts/grant`), up to `max_file_bytes` from `/v2/files/quota`; download through `download-url` grants. |

## Working copy in the sandbox

- Location: `/home/alran/projects/<project-id>/` inside the member's sandbox, one per member and project. It is never shared between members.
- A manifest `.alran-sync/manifest.json` (outside the project tree the agent sees as files) records, per path: `file_id`, the `revision` and `sha256` last synced, size and mtime.
- On open: the tree is listed from Ottili Files, and files are downloaded lazily. Text and small files are fetched immediately. Files over a threshold (default 20 MB) are fetched on first read, so a large project does not need to fit in the sandbox.
- A watcher in the host instance (the main process already watches the workspace) queues every local change.

## Writes from Alran (editor, agent, terminal)

1. The change is written to the working copy, as today.
2. The sync queue uploads it as a new version with `expected revision = manifest revision`.
3. If Ottili Files accepts it, the manifest takes the new revision. If it refuses because another revision is newer, there is a conflict (below).
4. Uploads are debounced per file (an editor saving every keystroke produces one version per pause, not per keystroke) and ordered per path. A rename or move is sent as a rename or move, not as a delete plus a create, so version history is kept.

## Changes from elsewhere (web console, another member, another device)

- The instance polls the project's folders with the listing cursor, or uses the change feed (see the gaps below), and compares `revision` with the manifest.
- Changed files that are not modified locally are replaced in the working copy, and the main process sees an ordinary file change (editors reload, as they do for a change on disk today).

## Conflicts

A conflict means the same file changed locally and remotely since the last sync.

- Nothing is overwritten. The remote version stays the current version in Ottili Files.
- The local content is uploaded as a new file next to it: `name (conflict <member> <date>).ext`. Text files also get a three-way merge attempt against the base revision; a clean merge becomes the new version, otherwise the conflict copy is kept.
- The member sees the conflict in Alran's existing "file changed on disk" flow, with both versions available.
- Agent edits are never applied on top of a newer remote version without that check.

## Versions

Every saved version is an Ottili Files version, so the document history Alran shows (`history:*`) reads Ottili Files versions instead of its own snapshot database. The local history snapshots remain only as an undo buffer inside a session.

## Git

- A git repository is part of the project tree, so `.git/` would be synced too. Syncing `.git` object by object is slow and conflict-prone.
- Proposal: `.git/` stays in the working copy and is backed up to Ottili Files as one packed bundle (`git bundle`) per push or commit, stored as a versioned file `.alran-sync/git.bundle`. Opening the project on a fresh sandbox restores the repository from the bundle; the working tree files come from Ottili Files as above.
- Projects with a remote (GitHub, etc.) can also re-clone from the remote; the bundle is the fallback and covers local-only commits.
- Worktrees created by Alran sessions live under the working copy's `.alran-worktrees/` and are synced like any other folder only when the member asks to keep them; by default they are session scratch and are not uploaded.

## Ignored paths

Not uploaded: `node_modules/`, build output listed in `.gitignore`, `.alran-sync/` itself, and OS junk files. The ignore list is the project's `.gitignore` plus Alran's own defaults, and it is visible in project settings.

## Gaps in the Platform to check or close

- A change feed or "changed since" listing for a folder tree. If the listing has no cursor, polling every folder does not scale, so this needs a backend addition.
- Optimistic concurrency on upload completion (`expected revision`). `revision` is published on files and folders; whether `complete` refuses a stale base must be verified. If it does not, that is a backend change.
- A project-root binding: which folder belongs to which `/v2/projects` project.

These are recorded in the inventory's "exists / partial / missing" column once checked.

### Gap check (2026-12-05, Ottili-ONE/ottili-platform `origin/main` 3fc6c9030)

| Gap | Result | Evidence | Plan |
| --- | --- | --- | --- |
| Change feed / "changed since" | missing | `GET /v2/files` accepts only `folder_id`; no cursor, no time filter, deleted files not listed (`services/gateway/src/domains/files.mjs`) | Add `GET /v2/files/changes?root_folder_id=&after=&limit=`: files and folders under one root (recursive), ordered by `(updated_at, id)`, deleted ones included as tombstones, `next_cursor`. Same read ACL and company scope as the listing. |
| Optimistic concurrency on upload complete | missing | `POST /v2/files/{id}/uploads` takes media type and size; `.../complete` takes digest and parts only. No precondition anywhere. | Add optional `base_version` (integer, 0 = no version yet) to upload initiate, kept on the session; `complete` refuses with 409 `version_conflict` when the file's `current_version` moved. The precondition is the content version, not `revision`: `revision` also changes when a scan finishes (`services/files/src/index.mjs`, scan update), which would make every save after a scan look like a conflict. |
| Project to root-folder binding | partial | `/v2/projects` has a free-form `metadata` object and an optimistic `revision` (`project_revision_required`); no Files link. | Reuse it: `metadata.alran.files_root_folder_id`, written with the project revision. Alran validates the folder through `GET /v2/files/folders/{id}` (company scope and ACL) every time it opens the project, so a stale or foreign id is refused, not trusted. No new table. |
