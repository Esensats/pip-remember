# Runbook: pip-remember

`pip-remember` is a Pi Pocket drop-in. It gives a **session** 9 tools and 1 prompt section for the memory of the
repository it works in. It does **not** serve PiP: PiP selects exactly `PIP_EXTENSIONS` (`/app/src/server/pip.ts:62-72`),
and a drop-in is not in that list. The built-in `memory` extension stays on, and PiP keeps using it and `pocket.memory`.

This runbook is for the owner. Do not run it during a code change.

## 1. What the store is

| Item | Value |
|---|---|
| Base in a git repository | the root: the parent of the git common dir when it is named `.git` |
| Store in a repository | `<root>/.agents/memory`, for example `/repo/.agents/memory` |
| Store outside git | `<cwd>/.agents/memory` |
| Worktrees | all map the common dir to the main root, so they share 1 store |
| Files | `MEMORY.md`, `notes/`, `recovery/`, `remember.json` |
| Global store | **not used**; `~/.pi/agent/memory` stays with the built-in `memory` extension |
| Tools | `memory_note`, `memory_append`, `memory_search`, `memory_read`, `memory_update`, `memory_forget`, `memory_restore`, `memory_status`; every tool takes `root` |
| Prompt section | `project_memory`, 1 budget per section (facts 1,200, note titles 400, nested 400): frozen per conversation, later changes as `<system_reminder>` |
| Nested banks | Child workspaces under `repos/<name>` with a bank of their own, listed by path and count only |
| Waiting records | none; a write is kept at once |

## 2. Install

Prerequisites: the repo `/workspace/repos/pip-remember`, Node 22 or later, `git`, and the repo's npm dependencies.

```sh
cd /workspace/repos/pip-remember
npm install
bash scripts/install.sh
```

`scripts/install.sh` does 2 things, and is idempotent:

1. `node scripts/build.mjs` bundles `src/`, `@seangle/remember-core` `0.3.0`, and `@seangle/remember-migrators` `0.3.0`
   into `dist/pip-remember.js` with `esbuild`. Only Node's builtins stay external; the build turns their imports into
   `process.getBuiltinModule` calls. To install the published release instead of a local build, run
   `bash scripts/install-from-npm.sh [version]`: it verifies the registry hash and writes
   `/data/extensions/_pip-remember-npm.json` with the source record.
2. It copies that 1 file to `/data/extensions/pip-remember.ts` (mode 0644).

It creates no `node_modules`. It does not change `/data/config.json`, does not restart the server, and does not write the
store.

## 3. Enable

Use Menu → Extensions in Pi Pocket, and turn on `pip-remember`. Or add the file name to `enabledExtensions` in
`/data/config.json`:

```json
"enabledExtensions": ["browser-sign-in.ts", "keenable.ts", "pip-remember.ts"]
```

A drop-in is off until the owner turns it on (`/app/src/server/reload.ts:441-446`). Do not remove `memory` from
`disabledExtensions` or add it there: the built-in `memory` stays on.

## 4. Restart

Restart the Pi Pocket server from Menu → Restart server, or by the owner's usual method. The drop-in loads at the
server's start (`/app/src/server/app.ts:891`).

## 5. Verify

1. Open a session whose folder is in a git repository. A subfolder is fine.
2. Call `memory_note` with `title: "Runbook check"` and `body: "The project memory store works."`
   It returns the note path and an 8-character id.
3. Call `memory_search` with `query: "project memory store"`. It returns the note path and the matching line.
4. Call `memory_status`. It shows the store path, the entry and note counts, the size of `MEMORY.md`, and the budget and
   current use of each section (facts, note titles, nested), and lists the nested banks with their counts. The section
   is frozen per conversation: a later write appears as a `<system_reminder>` in the next request, not as a rewritten
   section. It also names a legacy `.pi/memory` store if one exists; it does not import it.
5. The next request's system prompt has the `project_memory` section. It is absent while the store is empty.
6. Check the store: `<root>/.agents/memory`. `MEMORY.md`, `notes/`, and `remember.json` are there. `git status` shows
   `.agents/` as untracked.

The built-in `memory` tool and the Memory sheet still work on `pocket.memory`. PiP does not get the new tools.

## 6. Rollback

1. Turn off `pip-remember` in Menu → Extensions, or remove `"pip-remember.ts"` from `enabledExtensions`.
2. Restart the server. The tools and the `project_memory` section go.
3. The bundle and the store stay. To remove them:
   ```sh
   rm /data/extensions/pip-remember.ts
   rm -rf "<root>/.agents/memory"
   ```
   Delete a store only when its notes are not needed.
4. Do not delete or change `~/.pi/agent/memory`.
5. The built-in `memory` extension needs no action: it was on the whole time.

The drop-in file has no bare import, so it needs no `/data/extensions/node_modules`. Pi Pocket recreates that link to
`/app/node_modules` at each start for the other drop-ins (`prepareDropInFolder`, `/app/src/server/reload.ts:214-240`).

## 7. Limits

- Project scope only. No global store, no cross-project search.
- No waiting records and no approval UI: a session's write is kept at once. The owner reviews nothing.
- PiP is not served. It keeps the built-in `memory` tool and its approval.
- One server process only. The lock is an in-process promise chain per store path. Two PiP servers or the Pi CLI
  adapter on the same store are not coordinated.
- `memory_forget` uses core's search by id; an 8-character id is unique in the store.
- The `recovery/` folder is local undo history. Core writes `recovery/.gitignore` with `*`.
- The store is in the working tree. `git status` shows `.agents/` as untracked. The adapter writes no `.gitignore`;
  committing or ignoring the store is the owner's choice.
