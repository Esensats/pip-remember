# pip-remember: a file-based memory adapter for Pi Pocket

Status: Phase 1 design, then Phase 2 revised. Section 11 describes the shipped code. Sections 1-10 keep the phase 1
plan, which section 11 replaces where the two differ.
Target: Pi Pocket 0.27.0 (`POCKET_API` = 2, `/app/src/server/extension-web.ts:45`), `@seangle/remember-core` 0.3.0,
`@seangle/remember-migrators` 0.3.0.
Repository: `Esensats/pip-remember`, `https://github.com/Esensats/pip-remember`.

## 1. Summary

Pi Pocket's `memory` extension keeps lessons in a Pi Durable document (`pocket.memory`). Pi proposes a lesson with the
`memory` tool. The lesson waits for the owner, and only then reaches a system prompt.

`pip-remember` replaces that store with the plain-file store of `agents-remember` (`@seangle/remember-core`):

- global scope: `~/.pi/agent/memory`;
- project scope: `<workspace>/.agents/memory`;
- the same lesson format as the Pi, OpenCode, and DSH adapters: `MEMORY.md` facts, `notes/`, `recovery/`, `remember.json`;
- the same asynchronous approval: a write by Pi, or by a guest, waits for the owner and does not reach a prompt until the
  owner approves it.

`pip-remember` is a Pi Pocket drop-in module in `/data/extensions`. It is off until the owner turns it on. The built-in
`memory` extension stays enabled until the owner turns it off, and its document is never modified.

## 2. The current extension: facts

### 2.1 The tool and the data

`/app/src/server/extensions/memory.ts` (178 lines) installs one extension, `pocket-memory`:

- the tool `memory`, with actions `add`, `update`, `remove`, and `list`
  (`/app/src/server/extensions/memory.ts:51`, `:71`);
- the prompt section with key `memory` (`/app/src/server/extensions/memory.ts:168`).

The data is **not a SQL table**. It is one Pi Durable document:

```ts
// /app/src/server/docs.ts:595
export type Lesson = {
    id: string;              // 5 lowercase hex characters (memory.ts:324: randomUUID().slice(0, 5))
    text: string;            // at most 300 characters (MAX_LESSON, memory.ts:30)
    project?: string;        // the repository's shared git folder, or the folder outside git
    projectName?: string;    // the folder name, for people to read
    from?: { conversationId: number; title: string };
    by: string;              // the user id; "" when nobody is known
    byPi: boolean;
    createdAt: number;       // milliseconds since the epoch
    updatedAt?: number;
    pending?: boolean;       // saved by Pi or a guest, not in force
    proposal?: { text?: string; forget?: boolean; by: string; byPi: boolean; at: number };
    key?: string;            // "taskId:callId", so a repeated call finds its row
};

// /app/src/server/docs.ts:625
export const MemoryDoc = defineDoc<{ items: Record<string, Lesson> }>({
    kind: "pocket.memory",
    version: 1,
    scope: "session",
    initial: () => ({ items: {} }),
    // ...rebased
});
```

There is no `status` column and no `kind` column. The state is derived from two optional fields:

| State | How the row says it | Where |
|---|---|---|
| in force | `pending` absent, `proposal` absent | `memory.ts:172` (`inForce` filters `pending !== true`) |
| waiting, new lesson | `pending: true` | `memory.ts:342` |
| waiting, new text | `proposal.text` set on an in-force lesson | `docs.ts:616` |
| waiting, forgetting | `proposal.forget: true` on an in-force lesson | `docs.ts:616` |

In `/data/pocket.sqlite` the lessons are one `documents` row (kind `pocket.memory`, scope `session`, owner 0) plus its
`document_revisions` rows (`base` + `delta`). The `documents.record` column holds the document address, not the lessons;
the lessons are in `document_revisions.content`.

### 2.2 The pending queue, end to end

| Step | Who | What happens | Where |
|---|---|---|---|
| 1 | Pi | calls `memory` with `action: "add"` | `extensions/memory.ts:71` |
| 2 | `Memory.add` | `pending = this.#held(writer)`; true for every Pi write and every non-owner write | `memory.ts:291` |
| 3 | `Memory.add` | writes the row with `pending: true`; a `key` makes a repeated call idempotent | `memory.ts:324-345` |
| 4 | tool | returns at once; the row is not in force | see 2.3 |
| 5 | owner | taps Approve on the card under the call, or in the Memory sheet | `web/sheets/memory.js:466`, `:308` |
| 6 | `Memory.change("approve")` | `delete lesson.pending;` | `memory.ts:437-438` |
| 7 | prompt | `inForce` no longer filters the row out | `memory.ts:167-175` |

Who approves: only a person whose role is `owner` (`memory.ts:177-179`, `:411`).
A guest can **discard** their own waiting row (`memory.ts:455-476`), and can withdraw their own proposal
(`memory.ts:518-526`), but cannot approve it.

### 2.3 What the tool returns before approval

The call does not wait. The tool returns a normal result with `details: { lesson: "<id>" }`
(`extensions/memory.ts:15`), so the transcript can draw the card under the call (`web/transcript.js:1094-1101`).
The texts are:

- add, waiting: `Saved [<id>] for <where>; it waits for the owner's approval (a tap under this call, or in Menu →
  Memory) before sessions get it.` (`extensions/memory.ts:111`, `WAITS` at `:17`)
- update, waiting: `Proposed new text for [<id>]: the old one stays in force until the owner approves; it waits for the
  owner's approval ...` (`extensions/memory.ts:157`)
- remove, waiting: `Proposed forgetting [<id>]: it stays in force until the owner approves; it waits for the owner's
  approval ...` (`extensions/memory.ts:132`)
- `list`: a waiting row is shown only to its proposer, marked `(waiting for the owner's approval)`
  (`extensions/memory.ts:81-99`).

### 2.4 How the queue reaches the web UI

Route: `GET /api/c/<conversation>/memory`, with `?pending=all` for the owner's cross-project queue
(`src/server/http/conversation-routes.ts:251`). The handler calls
`app.memory.view(id, user, pendingMemory)` (`conversation-routes.ts:255`). Changes go to
`POST /api/c/<conversation>/memory/<id>[/approve|/discard|/remove]` (`conversation-routes.ts:272-306`).
`app.memory` is the service `src/server/memory.ts`, not the extension: the route stays while the extension is off.

Web UI (`web/sheets/memory.js`, 531 lines):

- `MemorySheet` (`:308`) draws the lessons of the open conversation, grouped by project and everywhere.
- `LessonCall` (`:466`) draws the card under a `memory` call and its Approve/Discard buttons.
- `PendingMemories` in PiP (`web/pip.js:861`) calls `useMemory(id, true)` (`:862`) and shows the owner's queue across
  projects; it opens the same sheet with `pendingOnly: true`.
- the launcher row (`web/launcher.js:368-372`) and the `/remember` command (`web/commands.js:317-320`) open the sheet.

The owner's cross-project queue is owner-only twice: the route sets `pendingMemory`, and `Memory.view` calls
`#requirePendingOwner` (`memory.ts:213-221`, `:579`), which also requires the owner's private PiP conversation.

### 2.5 The multi-user rule, with the exact lines

- Every write by Pi waits: `return writer.byPi || !this.#isOwner(writer.userId);` (`memory.ts:187`, in `#held`).
- A write by the owner applies at once.
- A write by a guest waits.
- Only the owner approves: `throw new HttpError(403, "Only the owner approves lessons.");` (`memory.ts:411`).
- Each user does **not** approve their own rows. A non-owner sees only their own waiting rows
  (`.filter((lesson) => lesson.pending !== true || owner || lesson.by === user.id)`, `memory.ts:593`).
- **One** approval applies the row for **all** users of that scope: approval runs `delete lesson.pending;`
  (`memory.ts:438`), and every later prompt in that project, or everywhere, includes it, whoever reads it
  (`memory.ts:167-175`; the prompt section does not filter by user, `extensions/memory.ts:168-177`).

## 3. How a drop-in module loads

`/data/extensions` is the drop-in folder: `const dropIn = join(this.dataDir, "extensions");`
(`/app/src/server/app.ts:851`), passed to the loader at `app.ts:877`. The server loads it once at start:
`await this.loader.loadAll();` (`app.ts:891`). A normal session loads no module; it receives the tools and sections that
the server installed. The owner's toggle calls `loader.apply(file)` (`app.ts:3081`), and an edit calls `reload`
(`app.ts:3121`); neither is a session.

The filter and the exact lines (`/app/src/server/reload.ts`):

```ts
// reload.ts:402-413
const dropIns = this.#dropIn === undefined ? [] : moduleFiles(this.#dropIn).sort();

return [
    ...builtIn.map((file) => ({ file, directory: this.#builtIn, source: "built-in" as const })),
    ...dropIns
        .filter((file) => !builtIn.includes(file))
        .map((file) => ({ file, directory: this.#dropIn!, source: "drop-in" as const })),
];
```

`moduleFiles` takes `.ts` files only, except `*.test.ts` and names that start with `_` (`reload.ts:197-205`).
So a drop-in named `memory.ts` is never loaded: `#reportClashes` warns about it (`reload.ts:421-438`).

A drop-in is **off** until the owner turns it on:

```ts
// reload.ts:441-446
#isOn(module: Module): boolean {
    return (
        REQUIRED.has(module.file) ||
        (this.#choice(module.file) ??
            (module.source === "built-in" && !OFF_BY_DEFAULT.has(module.file)))
    );
}
```

The choice comes from `config.json`: `enabledExtensions` and `disabledExtensions` (`app.ts:875`, `/data/config.json`).
Today two drop-ins are enabled: `browser-sign-in.ts` and `keenable.ts`.

Name rules (`reload.ts:114`, `:117`, `:866-890`):

- an extension name may not match `/^(pocket-.*|coding-tools)$/`;
- a tool name may not be a built-in tool name: `BUILT_IN_TOOLS` includes `"memory"` (`reload.ts:117-155`);
- a drop-in that breaks these rules is refused before it installs anything.

A section key **may** be the same as a built-in's. `resolveAgent` builds a `Map` by key, last installed wins
(`@earendil-works/pi-durable/dist/harness/agent.js:199-203`). Drop-ins load after built-ins, so a drop-in section
keyed `memory` replaces the built-in section while the drop-in is on; turning the drop-in off gives the built-in
section back. This is the takeover mechanism in section 5.1.

## 4. The drop-in API: `host` and `web`

`/app/src/server/host.ts:734-742`:

```ts
export type ExtensionModule = {
    default: (
        host: PocketHost,
        web: ExtensionWeb,
    ) => Extension | readonly Extension[] | void | Promise<Extension | readonly Extension[] | void>;
    pocketApi?: unknown;
};
```

### 4.1 `host: PocketHost` (`host.ts:344-542`)

| Member | Use for the adapter |
|---|---|
| `guard`, `approvals` | not used |
| `agentDir` | `~/.pi/agent`: the global store is `join(agentDir, "memory")` |
| `dataDir` | `/data`: not used for lessons |
| `pocketVersion` | log only |
| `modelInfo`, `skills`, `skillPaths`, `resolveModel`, `subagentModels`, `modelProblem`, `registerModelProvider`, `shapeModelRequests` | not used |
| `fetchPublic` | not used |
| `requesterOf(conversationId)` | the user Pi works for: the `by` of a pending row |
| `roleOf(personId)` | a second check of "owner" |
| `on(event, listener)` | optional: refresh the UI |
| `ask`, `hide`, `commandEnv`, `browser`, `heldBack`, `onLimitsChanged` | not used |
| `notice(level, message, conversationId?)` | report a failed write |
| `linkedSessions`, `schedules`, `background`, `goals`, `browsers` | not used |
| `pip`, `pipCompaction`, `watches`, `repoWatches` | not used |
| `memory` | the **current** service: `Pick<Memory, "project" \| "applying" \| "inForce" \| "add" \| "change">` (`host.ts:510`) |
| `text` | `quoted`/`defang` for text from files |
| `thinkingLevels`, `gallery`, `updates` | not used |

Storage in `host`: `agentDir` and `dataDir` only. A module does not get a document API on `host`.

Tools and prompt sections are not `host` methods: the module builds them with `defineTool`, `section`, `hook`,
`wrapTool`, and `wrapSection` from `@earendil-works/pi-durable`
(`node_modules/@earendil-works/pi-durable/dist/harness/define.d.ts:6-17`), and returns them in an `Extension`
(`defineExtension`). The section's `render(input, context)` gets `PromptInput` with `conversationId` and the agent's
`cwd`; the tool's `execute(args, api, context)` gets `api.agent(context).cwd` and `api.conversationId`, as the current
extension uses (`extensions/memory.ts:71-75`).

### 4.2 `web: ExtensionWeb` (`host.ts:671-733`)

| Member | Signature | Use for the adapter |
|---|---|---|
| `api` | `readonly number` | check `>= 2` |
| `module` | `readonly string` | the route prefix `/api/x/<module>/` |
| `route` | `(method, path, handler, { access })` | `queue`, `lessons`, `add`, `edit`, `approve`, `discard` |
| `conversationRoute` | `(method, path, handler, { conversation, access })` | bind a conversation for `cwd`/project |
| `client` | `(entry, { access })` | the sheet and the badge |
| `send` | `(event, data?, { to? })` | tell tabs that the queue changed |
| `error` | `(status, message)` | 400/403/404/409 to the browser |
| `onDispose` | `(fn)` | stop the file watcher and timers |
| `command` | `(name, { scope, ... })` | optional `/remember` |
| `publicPage`, `links` | — | not used |
| `provide`, `use`, `onService` | — | not used |
| `settings`, `setting`, `onSettings` | — | caps and `autoInject` |

A route request is a `WebRequest` (`host.ts:553-581`): `method`, `params`, `query`, `body`, `user {id, name, role}`,
`signal`, `snapshot`, `context`, `commit`, `sessions()`. That is the module's storage API:
`snapshot(doc, context)` reads a document, `commit(fn)` writes one, both with the request's context. A module declares
a document with `defineDoc` from `@earendil-works/pi-durable` (linked into `/data/extensions/node_modules`). The adapter
uses this **read-only** for the migration (section 7.9); lessons are files.

`ConversationWebRequest` adds `conversation {id, title, cwd, model?, thinkingLevel}` and `linkedSessions`
(`host.ts:583-595`).

## 5. The `remember-core` and `remember-migrators` API

### 5.1 `@seangle/remember-core` 0.3.0

The package exports `store.ts`, `notes.ts`, `search.ts`, `inject.ts`, `workspace.ts`, and `migration.ts`
(`/workspace/repos/agents-remember/packages/core/src/index.ts:9-14`).

**Store paths** — `resolveStores(cwd, globalDir, configDirName)` (`store.ts:108-131`):

| Scope | `dir` | `memoryFile` | `notesDir` | `recoveryDir` |
|---|---|---|---|---|
| `global` | `globalDir` | `<globalDir>/MEMORY.md` | `<globalDir>/notes` | `<globalDir>/recovery` |
| `local` | `join(cwd, configDirName, "memory")` | `<local>/MEMORY.md` | `<local>/notes` | `<local>/recovery` |

The Pi adapter passes `~/.pi/agent/memory` as `globalDir` and `.agents` as `configDirName`
(`packages/pi/src/context.ts:38-43`). The same paths are the design's paths.

**Write path**

| Function | File:line | Writes |
|---|---|---|
| `appendEntry(store, content)` | `store.ts:266` | one fact: `<!-- <minute> [8hex] -->` + line, appended to `MEMORY.md`; refuses duplicates |
| `writeNote(store, title, content, slug?)` | `store.ts:584` | `notes/<date>-<slug>.md` with frontmatter |
| `updateMemo(store, id, content, queue?)` | `store.ts:702` | replaces one memo in place, keeps the metadata comment, writes a recovery record |
| `forgetEntries(store, query, queue?)` | `store.ts:289` | removes matching facts/notes, writes a recovery record |

`appendEntry` uses `randomUUID().slice(0, 8)` and `minuteStamp()` (`store.ts:275-280`); the id is 8 hex.

**Read path**

| Function | File:line | Reads |
|---|---|---|
| `readMemoryText(store)` | `store.ts:207` | `MEMORY.md` |
| `readNotes(store)` | `store.ts:224` | frontmatter of every `notes/**/*.md` |
| `readCatalogue(store)` | `store.ts:249` | `MEMORY.md` + the derived note catalogue; note bodies are not read |
| `readMemo(stores, input, scopes?)` | `store.ts:658` | one memo by 8-hex id, in a fact or a note |
| `parseEntries(text)` / `serializeEntries(entries)` | `store.ts:133` / `:155` | the fact format: metadata comment + line |
| `statMemory(store)` | `store.ts:536` | paths, bytes, counts |

**Search path**: `searchStores(stores, query, scopes, limit = 20)` (`search.ts:201`), a query-local BM25F ranking over
facts and note bodies, no index and no model call. `searchInText` (`search.ts:185`) ranks one text; `tokenize`
(`search.ts:32`) is exported too.

**Recovery path**: `restoreEntry(stores, recoveryId, queue?, scopes?, validate?, prepare?)` (`store.ts:358`). Records are
`recovery/<8hex>.json`; `ensureRecoveryDirectory` creates `recovery/.gitignore` with `*` (`store.ts:149-170`).

**Prompt path**: `buildSnapshot(globalText, localText, projectName, opts)` (`inject.ts:44`) with
`middleTruncate(text, maxChars)` (`inject.ts:29`) and `InjectOptions { maxGlobalChars, maxLocalChars, tag?, intro?,
wrap? }` (`inject.ts:1-9`). `wrap: false` omits the outer tag, for a host that wraps the section itself.

**Marker / version**: `CURRENT_VERSION = 1` (`migration.ts:11`), `VERSION_FILE = "remember.json"` (`:14`),
`readStoreVersion` (`:52`), `ensureStoreVersion` (`:120`, `create` for a new store), `assertCurrentStoreVersion`
(`:105`), `storeHasContent` (`:76`), `writeStoreVersion` (`:92`). A store with content but no marker is refused, not
adopted.

**Workspace**: `resolveWorkspaceStores(cwd, globalDir, configDirName, root?)` (`workspace.ts:25`), `initializeMemory`
(`:102`), `initializationError` (`:84`), `workspaceAccessError` (`:73`).

**Notes**: `parseNote` (`notes.ts:73`), `serializeNote` (`:96`), `readNoteHeader` (`:104`), `minuteStamp` (`:19`).

**All other exports**, for completeness: `normalizeForCompare` (`store.ts:163`), `findDuplicates` (`:174`),
`findSimilar` (`:190`), `noteEntry` (`:219`), `slugifyTitle` (`:559`), `validNoteSlug` (`:579`),
`resolveNotePath` (`:631`), `InvalidNoteError` (`notes.ts:14`), `isNoteTimestamp` (`notes.ts:28`),
`scoreLine` (`search.ts:179`), and the types `StorePaths` (`store.ts:93`), `MemoryEntry` (`:101`), `NoteRecord`
(`:212`), `AppendResult` (`:258`), `ForgetResult` (`:283`), `RestoreResult` (`:338`), `MemoryStat` (`:526`),
`NoteResult` (`:569`), `NoteResolution` (`:626`), `MemoLookup` (`:652`), `UpdateResult` (`:696`),
`SearchHit` (`search.ts:18`), `Snapshot` (`inject.ts:22`), `InjectOptions` (`inject.ts:1`).

### 5.2 `@seangle/remember-migrators` 0.3.0

| Export | File:line |
|---|---|
| `migrators` (one strategy: `piRememberV1`) | `index.ts:8` |
| `defaultLocations(workspace)` → `{source: "<ws>/.pi/memory", target: "<ws>/.agents/memory"}` | `index.ts:11-13` |
| `detectMigrations(source, target)` | `index.ts:16` |
| `migrate({source, target, migrator?, dryRun?})` | `index.ts:33` |
| `piRememberV1` | `pi-remember.ts:75` |
| `MigrationPlan`, `MigrationReport`, `MemoryMigrator`, `MigrationError` | `types.ts:21-66` |

`pi-remember-v1` detects `pi-remember.json` (`pi-remember.ts:14`) in the source, plans a selective copy of facts and
notes, and writes version 1 (`pi-remember.ts:75-200`).

**It does not know `pocket.memory`.** There is no SQLite source and no document source. The adapter must write its own
import for `pocket.memory` (section 7.9). `remember-migrators` is not a dependency of `pip-remember`.

## 6. Measurements (read-only)

### 6.1 What `pocket.memory` holds now

One document (`id` 419, kind `pocket.memory`, scope `session`, owner 0) and two revisions:

- base, seq 2681: one lesson, `id` `53368`, **no `project` key** (everywhere), `pending: true`, `byPi: true`,
  `key` `418:call_...`, `createdAt` 1793747433050;
- delta, seq 2713: `[["d",["items","53368"]]]` deletes it.

Replaying base + delta gives `{"items":{}}`.

| Question | Answer |
|---|---|
| lessons now | **0** |
| distinct directory keys (`project`) now | **0** (the one historical lesson was everywhere) |
| rows with `pending: true` now | **0** (the historical row was pending, then deleted) |
| lessons ever | 1 |

No lesson body is printed here. The historical body is not a secret, but it is not needed.

### 6.2 Prompt budget

Measured from the newest session, conversation 2026, entry 2041 (12 sections, system `content` empty). The system
prompt is the sections joined with `\n\n` (`@earendil-works/pi-ai/dist/utils/text.js:11-17`).

| Part | Characters | Bytes |
|---|---|---|
| `project_context` | **1008** | 1010 |
| `memory` | **0** (the section is absent: no lesson is in force) | 0 |
| total system prompt | **8622** | 8628 |

`project_context` is `/home/node/.pi/agent/AGENTS.md` (921 bytes) inside `<project_context>` and
`<file path="...">` (`/app/src/server/extensions/prompt.ts:129-134`, `:150`). The other 11 sections are `preamble`,
`guidelines`, `pocket_docs`, `skills`, `environment`, `artifacts`, `subagents`, `schedules`, `codemode`, `ask`, and
`deferred_tools`. The tool declarations are extra and not counted here.

## 7. Design

### 7.1 Package, module, names

- Repository `Esensats/pip-remember`, package name `pip-remember`, one build step.
- Build output, installed in `/data/extensions`:
  - `remember.ts`: the drop-in entry, one self-contained file, with `@seangle/remember-core` bundled in. It exports
    `default` and `pocketApi = 2`.
  - `remember-ui/`: the browser module folder, with `index.js` (the sheet, the menu row, the badge).
- It imports `@earendil-works/pi-durable` as the built-in modules do, through the linked `node_modules`; only
  `@seangle/remember-core` is bundled.
- Why one bundled `.ts`: the drop-in folder's `node_modules` is a link to `/app/node_modules`
  (`/data/extensions/node_modules -> /app/node_modules`), which is rebuilt on every restart. A package installed there
  is lost, and writing into it changes Pi Pocket's own tree. Core is about 1,500 lines with Node builtins only, so the
  bundle has no runtime dependency.
- Extension name `pip-remember` (not `pocket-*`); tool `remember`; section key `memory` (the takeover, section 3);
  browser menu row "Remember".
- Settings (`web.settings`): `cap_global` (number, default 1200), `cap_local` (number, default 1800),
  `auto_inject` (boolean, default true), `search_results` (number, default 8).

The tool name cannot be `memory`: `BUILT_IN_TOOLS` refuses it for a drop-in (`reload.ts:117-155`, `:883-887`). The
actions are the same, plus `search`:

```ts
parameters: {
  action: "add" | "update" | "remove" | "list" | "search",
  text?: string,      // add, update: 1 or 2 sentences, at most 300 characters
  scope?: "project" | "everywhere",
  id?: string,        // update, remove: 8 hex, or a migrated legacy id
  query?: string,     // search
}
replay: "safe"        // key = `${taskId}:${callId}`, as today
```

### 7.2 Storage layout

```
~/.pi/agent/memory/                 # global scope
  MEMORY.md                         # approved facts, one per line, with <!-- 2026-11-04T19:20Z [8hex] -->
  MEMORY.pending.md                 # pending adds, updates, forgets (section 7.3)
  notes/                            # phase 2; empty in phase 1
  recovery/                         # undo records; recovery/.gitignore = "*"
  remember.json                     # {"version": 1}
  .pip-remember.json                # adapter-private index of project stores seen

<workspace>/.agents/memory/         # project scope, same files
  MEMORY.md
  MEMORY.pending.md
  remember.json
  ...
```

`<workspace>` is resolved the same way Pi Pocket builds its project key (`/app/src/server/memory.ts:97-140`):

1. `git -C <cwd> rev-parse --path-format=absolute --git-common-dir`; realpath it. This is the project key.
2. No git folder: realpath of `cwd` is the key.
3. Workspace root from the key:
   - basename `.git` → its parent (`/repo/.git` → `/repo`); this makes every worktree share `/repo/.agents/memory`;
   - basename ends with `.git` (a bare repository) → the parent of the key;
   - otherwise → the key itself (a folder outside git).
4. Store = `resolveStores(root, join(host.agentDir, "memory"), ".agents").local` (core `store.ts:108`).

A read never creates a store. A write calls `ensureStoreVersion(store, { create: true })` first (`migration.ts:120`).
File modes are in section 7.10.

### 7.3 Pending rows: the smallest addition that stays compatible

**`remember-core` cannot hold a pending row.** Every read path that reaches the prompt includes everything in the
store: `readCatalogue` (`store.ts:249`) reads `MEMORY.md` plus the note index from `readNotes` (`store.ts:224`), and
`buildSnapshot` (`inject.ts:44`) renders that text. A note in `notes/` is indexed as soon as its frontmatter parses.
`recovery/` is not injected, but it is undo history, git-ignored, and `restoreEntry` accepts only its own record
shapes. There is no `pending` concept in core.

**The smallest addition** is a sibling file, `<store>/MEMORY.pending.md`, in the *same entry format*:

```
<!-- 2026-11-04T19:20Z [a1b2c3d4] pip kind=add by=b037e11b byPi=1 at=1793747433050 scope=project project=/repo/.git from=3 title=PiP key=418:call_x -->
The one-line proposed text.
```

- It is a valid core entry list: `parseEntries` (`store.ts:133`) returns `{meta, line}` and ignores the extra words
  inside the comment; `serializeEntries` (`store.ts:155`) writes it back byte-for-byte. `entryId` still finds the
  8-hex id in the comment.
- No core function reads `MEMORY.pending.md`: `readMemoryText` reads `store.memoryFile`, `readCatalogue` reads
  `MEMORY.md` and `notes/`, `searchStores` reads the same, `statMemory` counts only those. The file never reaches a
  prompt, a search, or another adapter.
- `remember.json` stays version 1. No new store version, no change to `MEMORY.md`, no change to core, and the other
  adapters keep working unchanged.
- A record holds the fields the queue needs: `kind` (`add` | `update` | `forget`), `by`, `byPi`, `at`, `scope`,
  `project` (the key), `from` (conversation id and title), `key` (the replay key), and `target` for `update`/`forget`.
  Unknown fields are ignored by core.
- Approval moves the two lines from `MEMORY.pending.md` to `MEMORY.md` as they are (same id, same stamp), so a card
  and a lesson id stay valid. Discard deletes them.

`MEMORY.pending.md` is written atomically: a temporary file and `rename`. One queue per store path serialises the tool,
the sheet, and the approver, in one process. If the process crashes after applying a row and before removing the
pending record, the approval is idempotent: an `add` whose id is already in `MEMORY.md` is only removed from the queue;
`updateMemo` returns `unchanged`; `forgetEntries` returns `removed: []`.

### 7.4 The approval flow (non-blocking, same behaviour)

```
Pi ── remember(add) ──▶ write MEMORY.pending.md ──▶ return text + details {lesson: id}   (no wait)
                                                     │
owner ── Menu → Remember ──▶ GET /api/x/pip-remember/queue (access: owner)
                                                     │
owner ── Approve ──▶ POST /api/x/pip-remember/approve {id, expected}
                       ├─ not owner              → 403
                       ├─ record changed         → 409 "This record changed since you looked: check it again."
                       ├─ add                    → append meta+line to MEMORY.md; rewrite queue
                       ├─ update                 → updateMemo(target, text); rewrite queue
                       └─ forget                 → forgetEntries(target); rewrite queue
```

Rules, copied from the current extension:

- A Pi write always waits (`byPi`). A guest write waits. The owner's own write applies at once.
- Only a person with role `owner` approves. A guest may discard their own pending row.
- One approval applies the record for **all** users of that scope (project, or everywhere). The prompt is per
  conversation, not per user.
- The queue is visible to its proposer and to the owner. Other users do not see it, in the sheet or in `list`.
- Limits: 300 characters per lesson; 20 waiting rows per proposer; 40 approved rows per project; 30 approved rows for
  everywhere. A waiting row does not take the room of an approved one (`memory.ts:195-205`, `:299-314`).
- The approving call sends what the owner saw (`text` or `forget`), so a changed record is refused.
- The tool result carries `details: { lesson: id }`, as today. The adapter's UI reads its own queue.

The one difference: **the card under the call is not available to a drop-in.** `web/transcript.js:1094-1101` checks
`call.name === "memory"`, and `LessonCall` (`web/sheets/memory.js:466`) calls the built-in route. The adapter cannot
add a card for `remember`. Approval happens in the adapter's own surface: the global command `/remember-queue` first,
then a sheet (section 8.1). This is open question 1.

### 7.5 Multi-user rule in the file store

The rule is enforced in the adapter, because a file has no record of the role:

| Actor | `add` | `update` / `remove` of an approved row | approve | discard |
|---|---|---|---|---|
| owner | in force at once | in force at once | yes | any row |
| guest (the proposer) | pending | proposal (pending) | no | own rows and own proposals |
| Pi (`byPi: true`) | pending | proposal (pending) | no | no |
| viewer | refused | refused | no | no |

The writer is `{ userId: host.requesterOf(conversationId), byPi: true, name: "Pi" }` for the tool, and
`{ userId: request.user.id, byPi: false, name: request.user.name }` for the route. `by` is the user id; an unknown
user is refused for `add`, as today (`by` is `""` only when nobody is known, `memory.ts:290`).

The adapter rechecks `request.user.role === "owner"` in the handler as well as in `access: "owner"`, as
`#requirePendingOwner` does (`memory.ts:213-221`).

### 7.6 Prompt selection: `MEMORY.md` plus a capped index, search for the rest

The section key is `memory`, so it replaces the built-in section while the adapter is on. The renderer:

1. Read the global store and the project store (`readCatalogue`, `store.ts:249`).
2. `buildSnapshot(globalText, localText, projectName, { wrap: false, maxGlobalChars: cap_global, maxLocalChars:
   cap_local, intro })` (`inject.ts:44`).
3. Return `undefined` when both texts are empty: no section, as today.
4. Pi wraps the text as `<memory>\n...\n</memory>` (`@earendil-works/pi-durable/dist/harness/prompt.js:22-40`).

The intro keeps the meaning of the current one and states the approval rule:

> Persistent memory: one-line facts, global and project. Facts that Pi or a guest proposes wait for the owner and are
> not here until the owner approves them. Note bodies are not included. Search for the rest.

Caps: 1200 characters global and 1800 local, 3000 in total. With the measured baseline (total 8622, `memory` 0), the
worst case is about 11,622 characters, +35%. `middleTruncate` keeps the head (20%) and the tail, so the oldest and the
newest facts survive. A lesson that does not fit is reached with `search` (`searchStores`, `search.ts:201`), which
returns the best passage of up to 280 characters per hit. The cap is a setting, so the owner can raise it.

Pi's own adapter uses 3000 per scope (`packages/pi/src/context.ts:43-44`); 1200/1800 is smaller on purpose, because
Pi Pocket already spends 8622 characters on the rest of the prompt.

### 7.7 The web UI

Phase 1 uses the global command `/remember-queue` (section 8.1.5): 1 server file, no browser module, owner only.
Phase 2 adds a browser module `remember-ui/index.js` (`web.client("remember-ui", { access: "steer" })`):

- `pocket.menu({ id: "remember", label: "Remember", group: "session", sheet: "remember", badge })`: a waiting count
  for the owner, 0 for others (the route filters).
- `pocket.sheet({ id: "remember", title: "Memory", component })`: the project and everywhere groups, a text box, and
  Approve/Discard for waiting rows.
- The sheet uses `pocket.conversationId()` and `pocket.api("lessons/<id>")` on a `conversationRoute` that binds the
  id, so the server knows the `cwd`; no path comes from the browser.
- `pocket.on("queue", refresh)` receives `web.send("queue")` after a write or an approval.
- The owner's cross-project queue is a second route (`GET queue`, owner only) and a second group in the sheet.
- PiP gets the count through the same route, or through its own extension later. Phase 1 keeps PiP unchanged.

### 7.8 Migration from `pocket.memory`

Read-only, idempotent, owner-run, with a dry run first. The adapter reads the `pocket.memory` document directly, with a
compatible declaration (the doc kind and version are the identity):

```ts
const PocketMemoryDoc = defineDoc<{ items: Record<string, LegacyLesson> }>({
    kind: "pocket.memory",
    version: 1,
    scope: "session",
    initial: () => ({ items: {} }),
});
```

It is never written. A snapshot is taken in a route handler (`request.snapshot(PocketMemoryDoc, request.context)`),
so the read uses a committed state and the request's context.

Mapping:

| `pocket.memory` | `pip-remember` |
|---|---|
| `project` absent | global store `~/.pi/agent/memory` |
| `project = /repo/.git` | `/repo/.agents/memory` (all worktrees) |
| `project = /folder` | `/folder/.agents/memory` |
| `project = /bare.git` | `/bare/.agents/memory` |
| `id` 5 hex (`53368`) | a new 8-hex id; the old id stays in the comment as `pocket=53368` |
| `createdAt` ms | `minuteStamp(new Date(createdAt))`; the exact ms stays as `pocketAt=` |
| no `pending`, no `proposal` | appended to `MEMORY.md` |
| `pending: true` | `MEMORY.pending.md`, `kind=add` |
| `proposal.text` | `MEMORY.pending.md`, `kind=update`, `target=<new id>` |
| `proposal.forget` | `MEMORY.pending.md`, `kind=forget`, `target=<new id>` |
| `from`, `by`, `byPi`, `key` | copied into the comment |
| `projectName` | copied, for display only; never used for a path |

Why a new id: `parseMemoId` accepts exactly 8 hex (`store.ts:11-13`); a 5-hex id is not a core memo id. The alias
`pocket=<old>` lets `update`, `remove`, and `list` resolve an old id. The adapter resolves an alias before it refuses
"there is no lesson".

Steps:

1. Dry run: count rows per scope and per state; write nothing.
2. Report the target paths, the new ids, and the skipped rows.
3. Apply: write a copy of the source document to
   `~/.pi/agent/memory/.pip-remember/migration-<ISO date>.json` (mode 0600).
4. Write `MEMORY.md` (append, then check for the id), `MEMORY.pending.md`, and `remember.json` (version 1). Save the
   project keys in `.pip-remember.json`, so the owner's queue can scan every store.
5. Verify: counts equal the source counts; every waiting row is still waiting.
6. Never delete or change `pocket.memory`.

The migration is idempotent: a second run finds `pocket=<old>` in `MEMORY.md` or in the pending file and skips that
row. The import is an owner-only route (`access: "owner"`, and `role === "owner"` checked again), with `dryRun`
that defaults to true.

Why not `remember-migrators`: its only strategy reads `pi-remember.json` and `.pi/memory` (`pi-remember.ts:14`,
`types.ts:52-66`). It has no source for a Pi Durable document or SQLite. An owner who also has an old `.pi/memory`
store can run it later, before the first write; it is a separate, optional step.

### 7.9 Rollback: keep `memory` enabled until the owner turns it off

The current extension is the fallback. Nothing in `/data/pocket.sqlite` is changed. The steps:

1. Install `remember.ts` and `remember-ui/` in `/data/extensions`. A drop-in is off by default (section 3), so nothing
   runs.
2. Turn on `remember` in Menu → Extensions. The tool `remember`, the section `memory` (the drop-in's version), and the
   menu row appear. The built-in `memory` tool is still there; the built-in section is replaced, not duplicated.
3. Run the migration dry run, then the import.
4. Check: the sheet lists the same approved lessons; the waiting rows are still waiting; a new `remember` call returns
   at once; the next prompt shows the file facts.
5. Only when the owner is satisfied, turn `memory` off (Menu → Extensions). Its tool, its section, its card, its
   `/remember` command, its launcher row, and PiP's "Pending memories" go; the service `app.memory` and the route stay,
   so the old data can still be read.
6. Keep the `pocket.memory` document for at least 30 days. It is a cold backup.

Rollback before step 5: turn `remember` off. The built-in section returns at once (last-wins map), the built-in tool is
unchanged, and `MEMORY.md` / `MEMORY.pending.md` are inert files. No lesson written by `remember` is in
`pocket.memory`, so the owner must copy new facts back by hand, or turn `remember` on again. That is the cost of the
cutover; state it before step 5.

There is no reverse migration in phase 1. If the owner needs one, it is a small import from `MEMORY.md` into
`pocket.memory`; design it as a separate change.

### 7.10 Security and concurrency

- Files: the adapter chmods `MEMORY.md` and `MEMORY.pending.md` to `0600` after each write, and store directories to
  `0700`; core writes notes and recovery records `0600` (`store.ts:39-44`) in `0700` directories (`store.ts:598`, `:149-170`).
- `recovery/` stays local: `recovery/.gitignore` = `*` (`store.ts:149-170`). Recommend
  `.agents/memory/.gitignore` with `MEMORY.pending.md` and `recovery/`, so unapproved text is not committed; ask the
  owner (open question 3).
- No secrets in lessons: the tool description says so, as today (`extensions/memory.ts:20`). The migration skips a
  row that matches a secret heuristic (private key header, `AKIA`, `ghp_`, `sk-`, a long base64 blob) and reports it,
  instead of copying it.
- Paths: only from `cwd` and the git common dir, never from a request body; `realpath` before use; core's
  `assertNoRedirect` refuses a symlink inside a store (`store.ts:59-76`).
- Routes: `access: "owner"` for `queue`, `approve`, `discard`; `access: "steer"` for `lessons`, `add`, `edit`; the
  handler rechecks the role.
- Concurrency: one promise queue per store path in the module (`Map<string, Promise<unknown>>`); every read-modify-write
  of `MEMORY.md`, `MEMORY.pending.md`, and `recovery/` runs through it. Another process (the Pi CLI adapter on the same
  `.agents/memory`) is not locked; core's `replaceFile` is atomic and `appendEntry` is one `O_APPEND` write, so the
  window is small. Do not run two PiP servers on the same stores.

## 8. Open questions

1. **Under-the-call approval.** The card is app code keyed on `call.name === "memory"` and the built-in route
   (`web/transcript.js:1094-1101`, `web/sheets/memory.js:466`). A drop-in cannot supply it. Options: (a) approve in
   the adapter's own surface only (the command in section 8.1, then the sheet); (b) a small PiP change that lets a
   module draw the card. Recommend (a) for phase 1.
2. **Approved lessons of other projects.** A drop-in can read the document directly (section 7.8), which is internal
   but stable (kind + version 1). The public `host.memory` gives only the conversation's project. Confirm that reading
   the document is acceptable, or add a small host method later.
3. **Git.** Is `<workspace>/.agents/memory` committed, or ignored? Recommended: commit `MEMORY.md`, ignore
   `MEMORY.pending.md` and `recovery/`.
4. **Caps.** 1200/1800 characters, or Pi's 3000/3000? Measured baseline: total 8622, `memory` 0.
5. **Notes.** Phase 1 stores facts only (at most 300 characters). Add notes (`writeNote`) in phase 2?
6. **Targeted forget.** Core has no forget-by-id; `forgetEntries` matches by substring (`store.ts:289`). The adapter
   can rewrite the entry itself, or core can gain `forgetMemo(id)`. Which?
7. **Who may edit an approved lesson.** Today the owner or the proposer changes it at once (`#mayChange`,
   `memory.ts:209`). In a shared file store, should a guest be able to rewrite an approved fact, or must that be a
   proposal? Recommend owner, or proposer with a proposal.
8. **The `memory` tool name.** `remember` is the only option for a drop-in; a future PiP core could allow a module to
   replace a built-in tool name, which would let the adapter keep `memory` and the card. No change in phase 1.
9. **`pocket.memory` retention.** 30 days, or longer? Recommend 30 days after the owner turns `memory` off.
10. **Aliases.** Keep `pocket=<old>` in the metadata forever, or drop it after one release? Recommend keep.
11. **Viewer access.** The built-in memory sheet is readable by a viewer (`canWrite: false`). The adapter's sheet uses
    `access: "steer"`; a viewer would not load it. Is that acceptable, or should the sheet be `view` with a read-only
    mode? Recommend `view` for the sheet, `steer` for writes.
12. **PiP count.** Should PiP's "Pending memories" row show the adapter's count before `memory` is turned off? It
    calls the built-in route today (`web/pip.js:861-880`). Phase 1 leaves it on the built-in data; phase 2 adds a row.

### 8.1 The approval surface: 4 candidates

The card under a `memory` call is app code (`web/transcript.js:1094-1101`), and `pocket.memory` is empty (section 6.1).
A drop-in must bring its own surface. Four exist.

| # | Surface | Type, file:line | A list | 2 actions | Owner only |
|---|---|---|---|---|---|
| 1 | `web.command` | `ExtensionCommand`, `host.ts:327-332`; `web.command`, `host.ts:711` | yes, a text card | typed arguments | yes, with `scope: "global"` |
| 2 | `web.client` | `web.client`, `host.ts:694`; `Pocket`, `types/pocket.d.ts:2472` | yes, any HTML | buttons | yes, with `access: "owner"` |
| 3 | `host.approvals` | `Approvals`, `host.ts:229`; `request`, `host.ts:242` | no, per session | Allow/Deny | no |
| 4 | `host.notice` | `notice`, `host.ts:447-451`; `App.notice`, `app.ts:1400-1419` | no | no | no |

#### 8.1.1 `web.command`: a slash command in the composer

Type: `ExtensionCommand` (`host.ts:327-332`): `description`, `args?` (a hint, 200 characters at most,
`extension-web.ts:607`), `scope: "conversation" | "global"`, and `handler(args: string, context: CommandContext)`.
`CommandContext` (`host.ts:311-320`) gives `user {id, name, role}`, `conversationId`, `cwd`, `signal`, `snapshot`,
`context`, and `commit`.

The handler returns `CommandResult` (`host.ts:306-308`): a toast (`level`, `message`, 500 characters at most) or a card
(`output: string`, 30,000 characters at most, `extension-commands.ts:34`). The card is text, not HTML, and it has no
buttons. The argument string is free text, 4,000 characters at most (`extension-commands.ts:31`). So a command can show
a list and take an argument. It cannot show a tap target.

The name must have a hyphen: `COMMAND_NAME = /^(?=[^-]*-)[a-z][a-z0-9_-]{0,63}$/` (`extension-web.ts:111`).
`remember` is a built-in command name (`extension-web.ts:77`), so the drop-in command is `/remember-queue`.

```ts
// remember.ts: the drop-in entry
export default function create(host: PocketHost, web: ExtensionWeb) {
    web.command("remember-queue", {
        description: "List waiting memory records; approve or discard one",
        args: "[approve|discard] <id>",
        scope: "global",
        handler: async (args, ctx) => {
            const [action, id] = args.trim().split(/\s+/);

            if (action === undefined) {
                return { type: "card", output: await listWaiting(host, ctx.user) };
            }

            if (ctx.user.role !== "owner") {
                throw web.error(403, "Only the owner approves lessons.");
            }

            return { type: "card", output: await applyWaiting(host, action, id, ctx) };
        },
    });
}
```

On a phone the owner types `/remember-queue`, taps the command in the suggestion list, and reads the card. Approving
needs the id: `/remember-queue approve a1b2c3d4`.

#### 8.1.2 `web.client`: extra browser JavaScript

Type: `client(entry: string, options?: { access?: WebAccess }): void` (`host.ts:694`). `WebAccess` is `"owner" |
"steer" | "view"` (`host.ts:548`). The browser module gets `pocket`, type `Pocket` (`types/pocket.d.ts:2472`), with
`rail` (`:2640`), `menu` (`:2645`), `sheet` (`:2652`), `page` (`:2655`), and `panel` (`:2666`). It can render any HTML,
so a sheet with a list and 2 buttons for each row works. `access: "owner"` loads the module only in the owner's tabs
(`host.ts:545-548`).

```ts
// remember.ts: the drop-in entry
web.client("remember-ui", { access: "owner" });
```

```js
// remember-ui/index.js: the browser module
export default function setup(pocket) {
    const { html, useEffect, useState } = pocket;

    function Waiting() {
        const [rows, setRows] = useState(null);

        useEffect(() => {
            pocket.api("queue").then(setRows);
        }, []);

        if (rows === null) return html`<${pocket.Loader} />`;

        return rows.map(
            (row) => html`<div class="lesson">
                <div>${row.text}</div>
                <button onClick=${() => pocket.api("approve", { id: row.id, expected: row })}>
                    Approve
                </button>
                <button onClick=${() => pocket.api("discard", { id: row.id })}>Discard</button>
            </div>`,
        );
    }

    pocket.menu({ id: "remember", label: "Remember", sheet: "remember" });
    pocket.sheet({ id: "remember", title: "Waiting records", component: Waiting });
}
```

The sheet is the only surface here that gives a tappable list with both actions on a phone.

#### 8.1.3 `host.approvals`: an approval without a tool call

Type: `Approvals` (`host.ts:229`), `request(asked: ApprovalRequest, context: Context): Promise<ApprovalAnswer>`
(`host.ts:242`). `ApprovalRequest` (`host.ts:99-117`) requires `id`, `conversationId`, `taskId`, `tool`, `subject`,
`reason`, and `createdAt`. `callId` is optional, so no tool call is attached.

This surface is not usable for the queue:

- A route or a command has no `TaskId`: `WebRequest` (`host.ts:553-581`) and `CommandContext` (`host.ts:311-320`) do not
  give one. A cast (`0 as TaskId`) compiles, but it is not a real task.
- The card says `Lancet Guard asks before this <tool> call` (`web/transcript.js:1797`), so a memory record looks like a
  shell command.
- The answer is not owner-only. `answerApproval` requires only `requireSteer` (`app.ts:2610`) and applies
  `approvalRule`, which defaults to `anyone` (`app.ts:2590`). The answer carries `by: user.name` (`app.ts:2637`), a
  name, not an id.
- Each answer writes a chat activity, "allowed the remember call: ..." (`app.ts:2662`).
- The approvals are in memory (`host.ts:227-231`); a restart drops them.
- There is no global approvals list: `room.ts:705` gives the approvals of 1 conversation, and a peeks tile shows 1
  approval (`web/agent-tile.js:22`, `web/peeks.js:508-560`).

So the answer to the question is: a module can *create* an approval with no tool call (`callId` omitted), but the owner
sees it as a guard card in that session, not in a list of waiting records. It is not the approval surface for memory.

```ts
// Not supported: no TaskId in a route or command.
const answer = await host.approvals.request({
    id: `remember:${record.id}`,
    conversationId,
    taskId: 0 as TaskId,          // a lie: the type wants a real TaskId
    tool: "remember",
    subject: record.text,
    reason: "Approve this lesson?",
    createdAt: Date.now(),
}, context);
```

#### 8.1.4 `host.notice`: a message with actions

Type: `notice(level: "info" | "warning" | "error", message: string, conversationId?: ConversationId): void`
(`host.ts:447-451`). `App.notice` sends `{ level, message }` to each client (`app.ts:1400-1419`). The web toast accepts a
`link` with 1 action (`web/store.js:958-968`), but `App.notice` never sets it. The browser module's own
`pocket.notify(level, message)` (`types/pocket.d.ts:2635`) has no action either. So the answer is no: 0 actions, and
certainly not 2.

```ts
host.notice("info", `${count} records wait for the owner's approval.`);
```

#### 8.1.5 Answers

5. **Smallest surface:** `web.command` with `scope: "global"`. It is 1 server file, no browser module, and it gives a
   list and 2 actions (`approve <id>`, `discard <id>`). The actions are typed, not tapped; on a phone that is the
   minimum. `web.client` is the smallest **tappable** surface: a sheet with 2 buttons for each row. Both are drop-ins.
6. **Owner only:** yes, with `scope: "global"`. `#authorize` throws 403 for `user.role !== "owner"`
   (`extension-commands.ts:273-276`). `run` also requires `requireSteer` (`:303`). The session view hides global
   commands from guests and viewers: `user.role === "owner" || (user.role === "guest" && command.scope ===
   "conversation")` (`app.ts:2247-2252`). A `scope: "conversation"` command is for any driver of that session
   (`:277-281`).
7. **The `pocket.memory` document:** yes, a drop-in can read and write it. A module declares a compatible document
   with `defineDoc` (`@earendil-works/pi-durable/dist/documents.js:3`) and uses `snapshot` (`host.ts:565`, `:316`) and
   `commit` (`host.ts:568`, `:319`). The address is kind + scope, so the storage layer does not check which module
   wrote it. The design does not write it: it is empty, and 2 writers would race with the built-in `memory` extension.
   A read is safe for a one-time check.
8. **If the answer to 5 is "none":** it is not "none". No core change is needed for the command or the sheet. The only
   optional core change is a card under a `remember` call: `web/transcript.js:1094-1101` hard-codes
   `call.name === "memory"`. That change is not needed for phase 1.

### 8.2 Phase 2 gate: PiP does not see a drop-in tool

Question: does PiP, the always-on assistant, see a tool that a drop-in registers? **No.**

PiP runs with an exact list of extension names: `/app/src/server/pip.ts:62-72`:

```ts
export const PIP_EXTENSIONS = [
    "coding-tools",
    "pocket-core",
    PIP_EXTENSION,        // "pocket-pip"
    "pocket-artifacts",
    "pocket-schedules",
    "pocket-guard",
    "pocket-codemode",
    "pocket-memory",
];
```

An array in `AgentState.extensions` selects exactly those extensions, in order
(`@earendil-works/pi-durable/dist/harness/types.d.ts:354`). `selectExtensions` takes the stored array, looks up each name
in the registry, and returns only those (`.../dist/harness/agent.js:266-283`).

PiP's agent state is that array: `agent.extensions = [...PIP_EXTENSIONS];` (`/app/src/server/pip.ts:371`) and
`state.extensions = [...PIP_EXTENSIONS];` (`pip.ts:422`). The second runs for every PiP at server start
(`#tune`, `pip.ts:410-425`). A drop-in's extension name is not in the array. So its tools are not composed for PiP, and
PiP cannot call them.

A drop-in also cannot take the built-in's name: `RESERVED_EXTENSIONS = /^(pocket-.*|coding-tools)$/`
(`/app/src/server/reload.ts:114`). So it cannot replace `pocket-memory` for PiP.

The tools PiP does get, from the 8 selected extensions, after `PIP_WITHOUT = ["bash", "write", "edit",
"artifact_inline"]` (`pip.ts:77`):

| Extension | Tools PiP gets | Source |
|---|---|---|
| `coding-tools` | `read` | `.../dist/tools/index.js:14-17`; `write`, `edit`, `bash` removed |
| `pocket-core` | none | `/app/src/server/app.ts:766-780` |
| `pocket-pip` | `sessions`, `session_read`, `session_start`, `session_send`, `session_follow`, `session_stop`, `session_archive`, `session_schedule`, `approvals` | `/app/src/server/extensions/pip.ts:680-691` |
| `pocket-pip` (GitHub) | `repo_watch`, `session_watch_pr` | `extensions/pip.ts:694`, `:234-235` |
| `pocket-artifacts` | `artifact` | `extensions/artifacts.ts:648`; `artifact_inline` removed |
| `pocket-schedules` | `schedule` | `extensions/schedules.ts:161` |
| `pocket-guard` | none | hooks only |
| `pocket-codemode` | `codemode` | `extensions/codemode.ts:426` |
| `pocket-memory` | `memory` | `extensions/memory.ts:166` |

So PiP gets 14 tools, or 16 when the server has the GitHub tools (`extensions/pip.ts:234-235`). None is a drop-in tool.

The 2 options:

- **(a) A small change in `/app`.** Add the drop-in's extension name, `pip-remember`, to `PIP_EXTENSIONS`
  (`/app/src/server/pip.ts:62-72`), after `"pocket-memory"` so its `memory` section wins. I cannot make this change:
  `/app` is an npm install, it is rebuilt on restart, and the task says not to change it.
- **(b) Keep the built-in `memory` extension for PiP, and use the file store only for sessions.** PiP keeps the
  `pocket-memory` tool and section. The drop-in serves the other sessions, where the agent state is unset and the host
  default selects all installed extensions. This needs no `/app` change, but PiP and the sessions then use 2 different
  stores, and the owner has 2 queues.

I stopped at the gate. I wrote no adapter code, installed nothing, changed no configuration, restarted nothing, and
disabled nothing.

## 9. Appendix: exact lines used

| Fact | File:line |
|---|---|
| `memory` tool and section | `/app/src/server/extensions/memory.ts:51`, `:71`, `:168` |
| tool return before approval | `extensions/memory.ts:15`, `:111`, `:132`, `:157` |
| `Lesson` fields | `/app/src/server/docs.ts:595-619` |
| `MemoryDoc` | `/app/src/server/docs.ts:625-631` |
| pending decision | `/app/src/server/memory.ts:187` |
| owner check | `memory.ts:177-179`, `:411` |
| approval clears `pending` | `memory.ts:438` |
| prompt filter | `memory.ts:167-175`, `:593` |
| limits | `memory.ts:30-35` |
| route | `/app/src/server/http/conversation-routes.ts:251-306` |
| sheet and card | `/app/web/sheets/memory.js:308`, `:466` |
| PiP queue | `/app/web/pip.js:861-880` |
| drop-in folder | `/app/src/server/app.ts:851`, `:877`, `:891` |
| drop-in filter | `/app/src/server/reload.ts:402-413` |
| drop-in default off | `reload.ts:441-446` |
| reserved names | `reload.ts:114`, `:117-155`, `:866-890` |
| `host` / `web` / module types | `/app/src/server/host.ts:344-542`, `:671-733`, `:734-742` |
| core paths | `packages/core/src/store.ts:108-131` |
| core write/read/search/recovery | `store.ts:266`, `:207`, `:249`, `:658`, `search.ts:201`, `store.ts:358` |
| migrators | `packages/migrators/src/index.ts:8-49`, `pi-remember.ts:14`, `:75` |
| prompt budget | `/data/pocket.sqlite`, conversation 2026, entry 2041 |

## 10. Phases

1. **Phase 1 (this document).** Facts, design, no code.
2. **Phase 2.** The file store, the pending format, the tool, the section, the queue routes, the sheet, unit tests
   (format, limits, multi-user matrix, crash between apply and remove).
3. **Phase 3.** The `pocket.memory` import, dry run and verify, on a copy of `/data/pocket.sqlite`.
4. **Phase 4.** Owner turns `remember` on, then `memory` off. The document stays for 30 days.

## 11. Phase 2 revised: the implemented drop-in

The owner chose option (b) of section 8.2. The built-in `memory` extension stays on, and the file store serves
**sessions only**. There is no pending queue and no approval UI: a session's write is kept at once.

This section replaces the phase 1 plan in sections 7.1-7.9 where the two differ.

| Phase 1 plan | Phase 2 revised |
|---|---|
| global store `~/.pi/agent/memory` | **not used**; the built-in `memory` owns it |
| `MEMORY.pending.md` + owner approval | **none**; writes apply at once |
| section key `memory` | **`project_memory`**; the built-in `memory` section stays |
| store `<workspace>/.agents/memory` | `<root>/.agents/memory`, in the working tree |
| tool `remember` + approval routes + sheet | 5 `memory_*` tools, no UI |

### 11.1 Place and build

- Source: `/workspace/repos/pip-remember/src/` (`index.ts`, `actions.ts`, `store.ts`).
- Bundle: `esbuild` writes `dist/pip-remember.js`; `scripts/install.sh` copies it to `/data/extensions/pip-remember.ts`
  (54,695 bytes, mode 0644). It is 1 file. It **contains** `@seangle/remember-core` and
  `@seangle/remember-migrators` `0.3.0`. Only Node's builtins stay external, and the build turns their imports into
  `process.getBuiltinModule` calls, so the file has no `import` statement and needs no `node_modules`.
- The leading `/** ... */` comment is the module's description in the Extensions panel and in the Share sheet. The
  gallery entry's `description` and `tags` are in `gallery/pip-remember.json`, under `entry`; `Share…` writes them to
  `entry.description` and `entry.tags`.
- The drop-in is **off** until the owner enables it (`/data/extensions/pip-remember.ts` is not in
  `/data/config.json`).

### 11.2 Store

`<root>/.agents/memory`, in the working tree. The root is the parent of the git common dir when that dir is named
`.git` (`repoRoot`, `src/store.ts`). A subfolder and a worktree use the same store. Outside git,
`<cwd>/.agents/memory`. Files: `MEMORY.md`, `notes/`, `recovery/`, `remember.json`. `git status` shows `.agents/` as
untracked. There is no `MEMORY.pending.md`. The global store is never read or written.

A write calls `ensureStoreVersion(store, { create: true })` and `initializeMemory(store)`. A missing git or folder falls
back to the folder. A read-only store throws "The project memory store at <path> is not writable: permission denied."

### 11.3 Tools

| Tool | Arguments | Core calls | Blocking |
|---|---|---|---|
| `memory_note` | `title`, `body` | `writeNote` | no |
| `memory_append` | `text` (300 characters at most) | `appendEntry` | no |
| `memory_search` | `query` | `searchStores` (limit 10) | no |
| `memory_forget` | `id` (8 hex) | `forgetEntries` (writes the recovery record) | no |
| `memory_status` | none | `statMemory`, `readCatalogue`, `detectMigrations` | no |

Every tool returns at once. `replay: "safe"` is set: `writeNote` and `appendEntry` refuse duplicates, and a repeat of a
forget changes nothing. Writes to 1 store run through 1 in-process promise chain, keyed by the store path, because many
sessions share 1 server process.

### 11.4 Prompt section

1 section, key `project_memory` (not `memory`). Content: a fixed header, the facts, the note titles from the catalogue,
then the nested banks. Each part has its own budget: facts 1,200 characters and 8 entries, note titles 400 characters
and 8 titles, nested banks 400 characters and 6 banks (`DELTA_CAP` stays 900 for 1 change block). The header is outside
every budget. Unlike `buildSnapshot`, there is no `middleTruncate`: a section over its budget drops whole entries and
ends with 1 line that says how many were left out, so no entry is cut in half. The section is absent when the store is
empty. Only stored records appear: there are no waiting records.

### 11.5 PiP

PiP is not served. It selects exactly `PIP_EXTENSIONS` (`/app/src/server/pip.ts:62-72`), and `pip-remember` is not in
that list (section 8.2). PiP keeps the built-in `memory` tool, its `pocket.memory` store, and its owner approval.

### 11.6 Tests and checks

`npm test` runs 18 tests with `node --test`; `npm run typecheck` runs `tsc --noEmit`. No network.

The tests cover: a note write and read, a search, a note forget with a recovery record, an append and the 300-character
limit, a fact forget with a recovery record, the 1800-character cap and the truncation, a long `MEMORY.md`, 2
concurrent writes, a read-only store, `memory_status` without a store, the 5 tool names and the `project_memory`
section, a legacy `.pi/memory` detection, the working-tree path, the 3 path cases (subfolder, worktree, no git),
and that `git status --porcelain` lists `.agents/` as untracked, plus a smoke test that loads the built bundle
with stub `host` and `web` objects and gets 8 tools and 1 section.

### 11.7 Limits

- Project scope only: no global store, no cross-project search.
- No review: a session writes at once. The owner has no approval step and no UI.
- PiP keeps the built-in `memory`; the 2 stores are separate and are not merged.
- 1 server process only. The lock does not coordinate a second server or the Pi CLI adapter.
- The store is in the working tree, so `git status` shows `.agents/` as untracked. The adapter writes no `.gitignore`;
  committing or ignoring the store is the owner's choice.
- Core writes `recovery/.gitignore` with `*` as part of its recovery format. The adapter writes no other `.gitignore`.
- `@seangle/remember-migrators` `0.1.1` is bundled and used only to detect a legacy `.pi/memory` store in
  `memory_status`; `src/actions.ts` imports `detectMigrations` from it.
- The drop-in file has no bare import. `/data/extensions/node_modules` is not needed by it; Pi Pocket recreates that
  link for its own drop-ins at each start.
