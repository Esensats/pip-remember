# pip-remember

A Pi Pocket drop-in that gives a **session** a plain-file memory store for the repository it works in, built on
[`@seangle/remember-core`](https://github.com/Esensats/agents-remember) 0.3.0.

- **Status:** Phase 2 (revised). Project scope only. No pending queue, no approval UI.
- **Store:** `<root>/.agents/memory`, in the working tree; the root is the parent of a `.git` common dir. Outside git,
  `<cwd>/.agents/memory`.
- **PiP:** not served. PiP keeps the built-in `memory` extension and `pocket.memory`.
- **Published:** `pip-remember` on npm. Pi Pocket loads a drop-in as one file, so the published
  `dist/pip-remember.js` *is* the installed file: `scripts/install-from-npm.sh` fetches it, checks the hash npm
  publishes for the tarball, and installs it only when the bytes differ. `scripts/install.sh` builds the same file from
  this folder instead.
- **Design:** [docs/design.md](docs/design.md)
- **Runbook:** [docs/runbook.md](docs/runbook.md)

## Tools

| Tool | Arguments | Does |
|---|---|---|
| `memory_note` | `title`, `body`, `root` | Writes a note in `notes/`; returns its path and id |
| `memory_append` | `text`, `root` | Appends 1 entry, 300 characters at most, to `MEMORY.md` |
| `memory_pin` | `id`, `on`, `root` | Pins a fact (`on: true`, the default) or unpins it (`on: false`); a pinned fact comes first in the section. Idempotent |
| `memory_search` | `query`, `root` | Searches facts and note bodies; returns `[id] path: line` |
| `memory_read` | `id` \| `path` \| `query` \| none, `root` | One memo with its note body, one note file, filtered entries, or the catalogue. 30,000 characters at most |
| `memory_update` | `id`, `content`, `root` | Replaces 1 memo in place: the fact line, or a note body without frontmatter. ID, path, title, and creation date stay |
| `memory_forget` | `id`, `root` | Removes 1 entry or note; core writes the recovery record |
| `memory_restore` | `recoveryId`, `root` | Undoes one forget or update; refuses to overwrite a later edit |
| `memory_status` | `root` | Shows the path, counts, size, cap, and the nested banks; names a legacy `.pi/memory` store |

The tools cover the store without leaving the agent: read a note body, revise it in place, and undo either change with
the recovery id that `memory_forget` or `memory_update` returns.

A `pin` token in a fact's metadata comment marks it as pinned, for example `<!-- 2026-12-11T19:32Z [037433a2] pin -->`.
`memory_pin` adds or removes that one token and changes no other byte: the timestamp, the id and the text stay. A pinned
fact is not kept longer, it is shown first in the section, so a tight budget cannot drop it. `memory_pin` with `on:
false` releases it, and repeating either call writes nothing. `memory_status` counts the pinned facts on its facts line,
so an over-pinned bank is visible.

Every tool takes `root`: a directory (absolute, relative to the session, or `~/path`) whose own store is used instead —
how a session reaches one of the nested banks the section lists, and how a session that spans two repositories keeps
each fact in the bank it belongs to. It resolves with that workspace's own repository rule, so a subfolder of a
repository lands on the repository's store, and a write creates the store if it does not exist yet. Without `root`, the
session's own store is the target. There is no explicit init (the first write creates the
store), no migrate tool (status names a legacy `.pi/memory` store), and no global scope: Pi Pocket's built-in `memory`
extension and `pocket.memory` own machine-wide lessons with the owner's approval.

The prompt section `project_memory` holds the facts, the note titles, and the child workspaces that keep a bank of their
own (`repos/<name>/.agents/memory`). A child's facts are never merged into it; `memory_search` does not reach them
either. The built-in `memory` section stays in place.

Each part of the section has its own budget: facts 1,200 characters and 8 entries, note titles 400 characters and 8
titles, child banks 400 characters and 6 banks, pinned facts first in file order, then the newest facts and titles first
and nearest banks first. The header is fixed and outside every budget, so a large store cannot push out the framing
that memory is data, not instructions. A section over its budget drops whole entries, never half an entry, and ends
with 1 line that says how many it left out (`[3 older facts not shown: memory_read({query})]`). Pinned facts keep their
slot when the budget is tight; if even they do not fit, the line names both kinds (`[2 pinned and 5 other facts not
shown: memory_read({query})]`). 1 section over budget never shrinks another, and `memory_status` prints each budget
next to its current use.

Two cues keep the store in use. In a repository with no facts and no notes, the section says so in one paragraph and
names `memory_append` and `memory_note`; without it, a first fact is never written. When a tool touches a path inside a
child bank, one `<system_reminder>` names that bank and the exact `memory_read({root: ...})` call, once per
conversation, and the notice goes away after the session reads the bank.

## The section is frozen; changes arrive as a reminder

The system prompt is the first bytes of every request, so re-rendering the section after a write would discard the
provider's cached prefix for the whole conversation. So:

- the section is rendered once per conversation and then held byte-identical;
- a later change is one `<system_reminder>` block appended at the end of the next request by a `GenerationTask`
  `beforeRequest` hook: added facts with their IDs, removed lines, new note descriptions, nested-bank counts. Nothing
  is stored, so nothing is sent twice and a failed request changes nothing;
- a resumed or restarted session keeps the bytes already in its transcript (read from the section the host shows);
- more than 12 changes at once render as a single line asking the model to read the store instead.

The nested walk is depth 2, 8 banks, 40 ms, and cached for 30 s per root by core; it never runs `git`, a subprocess, or
a synchronous filesystem call.

## Build and test

```sh
npm install
npm run check
bash scripts/install.sh
```

`npm run check` runs the type check, builds the 1-file bundle, and runs the tests. `scripts/install.sh` copies only
`/data/extensions/pip-remember.ts`; it creates no `node_modules`.

`bash scripts/install-from-npm.sh [version]` installs the published release instead of a local build. It resolves the
version from the registry, downloads the tarball, refuses it unless the sha512 matches `dist.integrity`, extracts the
one file, and writes `/data/extensions/_pip-remember-npm.json` with the version, tarball, integrity and file hash. The
installed file is left untouched when it already has the same bytes, so Pi Pocket does not load the module again for
nothing. The bundle contains `@seangle/remember-core` and
`@seangle/remember-migrators` 0.3.0, and only Node's builtins are external.

`@seangle/remember-core` and `@seangle/remember-migrators` come from npm at `^0.3.0`; `npm install` is enough.

The tests use temporary folders only. They do not touch a real store and need no network.

## License

Apache-2.0. The bundle contains code from `@seangle/remember-core` and `@seangle/remember-migrators`, both Apache-2.0 and
copyright the same author; both notices are in `LICENSE`.

## Gallery

The leading `/** ... */` comment is the description in the Extensions panel and in the Share sheet. The Share sheet
writes `entry.description` (170 characters) and `entry.tags` in the gallery entry; the values are in
`gallery/pip-remember.json`.
