# pip-remember

A Pi Pocket drop-in that gives a **session** a plain-file memory store for the repository it works in, built on
[`@seangle/remember-core`](https://github.com/Esensats/agents-remember) 0.1.1.

- **Status:** Phase 2 (revised). Project scope only. No pending queue, no approval UI.
- **Store:** `<root>/.agents/memory`, in the working tree; the root is the parent of a `.git` common dir. Outside git,
  `<cwd>/.agents/memory`.
- **PiP:** not served. PiP keeps the built-in `memory` extension and `pocket.memory`.
- **Design:** [docs/design.md](docs/design.md)
- **Runbook:** [docs/runbook.md](docs/runbook.md)

## Tools

| Tool | Arguments | Does |
|---|---|---|
| `memory_note` | `title`, `body` | Writes a note in `notes/`; returns its path and id |
| `memory_append` | `text` | Appends 1 entry, 300 characters at most, to `MEMORY.md` |
| `memory_search` | `query` | Searches facts and note bodies |
| `memory_forget` | `id` | Removes 1 entry or note; core writes the recovery record |
| `memory_status` | none | Shows the path, counts, size, and cap; names a legacy `.pi/memory` store |

The prompt section `project_memory` holds `MEMORY.md` plus the note titles, capped at 1800 characters. The built-in
`memory` section stays in place.

## Build and test

```sh
npm ci
npm run check
bash scripts/install.sh
```

`npm run check` runs the type check, builds the 1-file bundle, and runs the tests. `scripts/install.sh` copies only
`/data/extensions/pip-remember.ts`; it creates no `node_modules`. The bundle contains `@seangle/remember-core` and
`@seangle/remember-migrators` 0.1.1, and only Node's builtins are external.

The tests use temporary folders only. They do not touch a real store and need no network.

## Gallery

The leading `/** ... */` comment is the description in the Extensions panel and in the Share sheet. The Share sheet
writes `entry.description` (170 characters) and `entry.tags` in the gallery entry; the values are in
`gallery/pip-remember.json`.
