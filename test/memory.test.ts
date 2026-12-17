import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCatalogue, readMemoryText, statMemory } from "@seangle/remember-core";
import {
    addNote,
    appendFact,
    cap,
    CATALOGUE_CAP,
    forget,
    MAX_ENTRY,
    pinFact,
    READ_CAP,
    revise,
    search,
    status,
    view,
} from "../src/actions.ts";
import { EMPTY_SECTION } from "../src/snapshot.ts";
import create from "../src/index.ts";
import { storeFor } from "../src/store.ts";

async function tempStore() {
    const folder = await mkdtemp(join(tmpdir(), "pip-remember-store-"));

    return { folder, store: await storeFor(folder) };
}

test("a note is written with an id and a path, and read back", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Flux capacitor", "The flux capacitor needs 1.21 gigawatts.");

        assert.equal(note.duplicate, false);
        assert.match(note.id, /^[a-f0-9]{8}$/);
        assert.ok(existsSync(note.path));
        assert.ok(note.path.startsWith(join(store.dir, "notes")));

        const catalogue = await readCatalogue(store);
        assert.match(catalogue, /#note \[\[notes\//);
        assert.match(catalogue, /Flux capacitor/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a search finds the note body", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Flux capacitor", "The flux capacitor needs 1.21 gigawatts.");

        const found = await search(store, "flux capacitor");
        assert.match(found, /notes\//);
        assert.equal(found.includes(note.id), true);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("forgetting a note removes it and writes a recovery record", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Temporary", "This note will be forgotten.");
        const message = await forget(store, note.id);

        assert.match(message, /Forgot 1/);
        assert.match(message, /recovery/);
        assert.equal(existsSync(note.path), false);

        const after = await statMemory(store);
        assert.equal(after.notesCount, 0);
        assert.equal(after.recoveryCount, 1);
        assert.ok(existsSync(join(store.recoveryDir, ".gitignore")));
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("an appended fact is saved, and 300 characters is the limit", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "x".repeat(MAX_ENTRY));
        assert.match(saved.id, /^[a-f0-9]{8}$/);
        assert.equal((await statMemory(store)).entries, 1);

        await assert.rejects(() => appendFact(store, "x".repeat(MAX_ENTRY + 1)), /300/);
        assert.equal((await statMemory(store)).entries, 1);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("forgetting a fact removes the entry and writes a recovery record", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "a fact to forget");
        const message = await forget(store, saved.id);

        assert.match(message, /Forgot 1/);
        assert.equal((await statMemory(store)).entries, 0);
        assert.equal((await statMemory(store)).recoveryCount, 1);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a pin and then an unpin keep the comment's timestamp, id and text", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "The build uses npm workspaces.");
        const before = await readMemoryText(store);
        const stamp = /<!-- (\S+) \[/.exec(before)?.[1];

        assert.ok(stamp, `no timestamp in ${before}`);
        assert.match(await pinFact(store, saved.id), /Pinned/);

        const pinned = await readMemoryText(store);
        assert.match(pinned, new RegExp(`<!-- ${stamp} \\[${saved.id}\\] pin -->`));
        assert.equal(pinned.replace(" pin", ""), before, "the pin token is the only change");
        assert.equal((await statMemory(store)).entries, 1, "no fact was added or lost");

        assert.match(await pinFact(store, saved.id, false), /Unpinned/);
        assert.equal(await readMemoryText(store), before, "an unpin restores the exact bytes");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("pinning twice, and unpinning twice, writes nothing the second time", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "The release train leaves on Thursday.");
        await pinFact(store, saved.id);
        const pinned = await readMemoryText(store);

        assert.match(await pinFact(store, saved.id), /already pinned/);
        assert.equal(await readMemoryText(store), pinned, "the second pin writes nothing");

        await pinFact(store, saved.id, false);
        const plain = await readMemoryText(store);

        assert.match(await pinFact(store, saved.id, false), /not pinned/);
        assert.equal(await readMemoryText(store), plain, "the second unpin writes nothing");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("pin refuses a note id, an unknown id, and a malformed id", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Playbook", "Steps that live in a note.");
        const fact = await appendFact(store, "The proxy runs on port 8899.");
        // An older core kept a note's index line in MEMORY.md: that id is still a note, not a fact.
        await writeFile(
            store.memoryFile,
            `${await readMemoryText(store)}\n<!-- 2026-11-01T10:00:00Z [abcdabcd] -->\n#note [[notes/old.md]] An old index line\n`,
        );
        const before = await readMemoryText(store);

        await assert.rejects(() => pinFact(store, note.id), /is the note notes\//);
        await assert.rejects(() => pinFact(store, "abcdabcd"), /is the note notes\/old\.md/);
        await assert.rejects(() => pinFact(store, "abcdef12"), /No fact with id abcdef12/);
        await assert.rejects(() => pinFact(store, "not an id"), /8-character id/);
        assert.equal(await readMemoryText(store), before, "a refused pin writes nothing");

        // A malformed id never reaches the store, and a real fact still pins afterwards.
        assert.match(await pinFact(store, fact.id), /Pinned/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("status counts the pinned facts on the facts line", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "The build uses npm workspaces.");
        await appendFact(store, "Staging runs on the small host.");
        await pinFact(store, saved.id);

        assert.match(
            await status(store),
            /Facts budget: \d+ of 1200 characters, \d+ of 8 entries \(2 in the store\), 1 pinned/,
        );
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("cap keeps a short text and cuts a long one, the marker inside the cap", async () => {
    assert.equal(cap("short"), "short");

    const long = cap("word ".repeat(2000));
    assert.ok(long.length <= CATALOGUE_CAP);
    assert.match(long, /\.\.\.\[truncated \d+ chars\]\.\.\./);
});

test("a long note read by id or path stays inside the 30,000-character cap", async () => {
    const { folder, store } = await tempStore();

    try {
        const body = "n".repeat(35_000);
        const note = await addNote(store, "Huge note", body);
        const byId = await view(store, { id: note.id });
        const byPath = await view(store, { path: note.path.replace(store.dir + "/", "") });

        for (const result of [byId, byPath]) {
            assert.ok(result.length <= READ_CAP, `${result.length} chars`);
            assert.match(result, /\[truncated: showing \d+ of 35\d+ characters\./);
        }
        const shown = Number(/showing (\d+) of/.exec(byId)?.[1]);
        assert.ok(shown > 0 && shown < body.length + 1, `${shown} shown`);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("fact and note-title limits count characters the same way", async () => {
    const { folder, store } = await tempStore();

    try {
        const saved = await appendFact(store, "😀".repeat(150));
        assert.match(saved.text, /Saved/);
        await assert.rejects(() => appendFact(store, "😀".repeat(151)), /302/);
        await assert.rejects(() => revise(store, saved.id, "😀".repeat(151)), /300 characters/);

        const note = await addNote(store, "😀".repeat(100), "A body.");
        assert.match(note.text, /Saved/);
        await assert.rejects(() => addNote(store, "😀".repeat(101), "A body."), /200 characters/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a whole-catalogue read is capped and marks the cut", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "first fact");
        await writeFile(store.memoryFile, `${await readMemoryText(store)}${"f".repeat(5000)}\n`);

        const all = await view(store, {});
        assert.ok(all.length <= CATALOGUE_CAP, `${all.length} chars`);
        assert.match(all, /truncated/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("2 concurrent writes keep both entries", async () => {
    const { folder, store } = await tempStore();

    try {
        await Promise.all([appendFact(store, "alpha entry"), appendFact(store, "beta entry")]);

        const text = await readMemoryText(store);
        assert.match(text, /alpha entry/);
        assert.match(text, /beta entry/);
        assert.equal((await statMemory(store)).entries, 2);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a read-only store gives a clear error", async (t) => {
    if (process.getuid?.() === 0) {
        t.skip("root can write a read-only store");
        return;
    }

    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "before the lock");
        await chmod(store.memoryFile, 0o444);
        await chmod(store.dir, 0o555);

        await assert.rejects(() => appendFact(store, "after the lock"), /not writable: permission denied/);
    } finally {
        await chmod(store.dir, 0o755).catch(() => {});
        await chmod(store.memoryFile, 0o644).catch(() => {});
        await rm(folder, { recursive: true, force: true });
    }
});

test("status reports the counts and each budget without writing", async () => {
    const { folder, store } = await tempStore();

    try {
        const before = await status(store);
        assert.match(before, /Exists: false/);
        assert.match(before, /Facts budget: 0 of 1200 characters, 0 of 8 entries/);
        assert.match(before, /0 pinned/);
        assert.match(before, /Note-title budget: 0 of 400 characters, 0 of 8 titles/);
        assert.match(before, /Nested budget: 0 of 400 characters, 0 of 6 banks/);
        assert.match(before, new RegExp(`Injected now: ${String(EMPTY_SECTION.length)} characters`));
        assert.equal(existsSync(store.memoryFile), false);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("status reports a legacy pi-remember store without writing", async () => {
    const { folder, store } = await tempStore();

    try {
        const legacy = join(folder, ".pi", "memory");
        await mkdir(legacy, { recursive: true });
        await writeFile(join(legacy, "pi-remember.json"), '{"version": 1}\n');
        await writeFile(join(legacy, "MEMORY.md"), "an old fact\n");

        const output = await status(store);
        assert.match(output, /Legacy pi-remember store: /);
        assert.match(output, /not imported/);
        assert.equal(existsSync(join(store.dir, "MEMORY.md")), false);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("the module registers 9 tools and the project_memory section", () => {
    const extension = create();

    assert.equal(extension.name, "pip-remember");
    assert.deepEqual(
        (extension.tools ?? []).map((tool) => tool.name),
        [
            "memory_note", "memory_append", "memory_pin", "memory_search", "memory_read",
            "memory_update", "memory_forget", "memory_restore", "memory_status",
        ],
    );
    assert.deepEqual(
        (extension.sections ?? []).map((each) => each.key),
        ["project_memory"],
    );
});

test("root reaches a nested bank through the read tools", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pip-remember-root-tool-"));
    const child = join(parent, "repos", "child");

    try {
        await mkdir(join(child, ".agents", "memory", "notes"), { recursive: true });
        await writeFile(join(child, ".agents", "memory", "remember.json"), '{\n  "version": 1\n}\n');
        await writeFile(
            join(child, ".agents", "memory", "MEMORY.md"),
            "<!-- 2026-11-01T10:00:00Z [abcdabcd] -->\nThe child bank uses a fixed seed.\n",
        );
        await mkdir(join(parent, ".agents", "memory"), { recursive: true });
        await writeFile(join(parent, ".agents", "memory", "remember.json"), '{\n  "version": 1\n}\n');
        await writeFile(join(parent, ".agents", "memory", "MEMORY.md"), "The parent keeps its own facts.\n");

        const extension = create();
        const api = { agent: async () => ({ cwd: parent }) } as never;
        const call = (name: string, args: Record<string, unknown>) =>
            extension.tools!.find((tool) => tool.name === name)!.execute(args, api, {} as never);
        const textOf = (result: { output?: readonly unknown[] }) =>
            ((result.output ?? []) as { type: string; text?: string }[]).map((block) => block.text ?? "").join("\n");

        assert.match(textOf(await call("memory_read", { id: "abcdabcd", root: "repos/child" })), /fixed seed/);
        assert.match(textOf(await call("memory_search", { query: "fixed seed", root: "repos/child" })), /abcdabcd/);
        assert.match(textOf(await call("memory_status", { root: "repos/child" })), /repos\/child\/\.agents\/memory/);

        // Without root the parent store is read, and the child fact is not there.
        const parentOnly = await call("memory_read", { id: "abcdabcd" });
        assert.equal(parentOnly.isError, true);
        assert.match(textOf(parentOnly), /Memo not found/);

        // Every tool takes root: a session works in one workspace and may keep knowledge in another.
        for (const tool of extension.tools!) {
            const properties = (tool.parameters as { properties: Record<string, unknown> }).properties;
            assert.ok("root" in properties, `${tool.name} must accept root`);
        }

        const missing = await call("memory_read", { root: "repos/nope" });
        assert.equal(missing.isError, true);
        assert.match(textOf(missing), /Root not found/);
    } finally {
        await rm(parent, { recursive: true, force: true });
    }
});

test("root writes into the named workspace's store and leaves this one alone", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pip-remember-root-write-"));
    const child = join(parent, "repos", "child");

    try {
        await mkdir(join(child, ".agents", "memory"), { recursive: true });
        await writeFile(join(child, ".agents", "memory", "remember.json"), '{\n  "version": 1\n}\n');
        await writeFile(join(child, ".agents", "memory", "MEMORY.md"), "");
        await mkdir(join(parent, ".agents", "memory"), { recursive: true });
        await writeFile(join(parent, ".agents", "memory", "remember.json"), '{\n  "version": 1\n}\n');
        await writeFile(join(parent, ".agents", "memory", "MEMORY.md"), "The parent keeps its own facts.\n");

        const extension = create();
        const api = { agent: async () => ({ cwd: parent }) } as never;
        const call = (name: string, args: Record<string, unknown>) =>
            extension.tools!.find((tool) => tool.name === name)!.execute(args, api, {} as never);
        const textOf = (result: { output?: readonly unknown[] }) =>
            ((result.output ?? []) as { type: string; text?: string }[]).map((block) => block.text ?? "").join("\n");
        const parentMemory = await readFile(join(parent, ".agents", "memory", "MEMORY.md"), "utf8");
        const childMemory = await readFile(join(child, ".agents", "memory", "MEMORY.md"), "utf8");

        // A fact and a note, both in the child bank.
        assert.match(textOf(await call("memory_append", { text: "The child bank takes its own facts.", root: "repos/child" })), /Saved/);
        assert.match(textOf(await call("memory_note", { title: "Child note", body: "Body in the child.", root: "repos/child" })), /Saved/);

        assert.match(await readFile(join(child, ".agents", "memory", "MEMORY.md"), "utf8"), /child bank takes its own facts/);
        assert.equal(
            await readFile(join(parent, ".agents", "memory", "MEMORY.md"), "utf8"),
            parentMemory,
            "the session's own store is untouched",
        );
        assert.ok(existsSync(join(child, ".agents", "memory", "notes")));

        // Its note is readable, revisable, forgettable, and restorable, all through root.
        const found = textOf(await call("memory_search", { query: "child bank takes", root: "repos/child" }));
        const id = /\[([a-f0-9]{8})\]/.exec(found)?.[1];
        assert.ok(id, found);

        const revised = await call("memory_update", { id, content: "The child bank takes revised facts.", root: "repos/child" });
        assert.match(textOf(revised), /Updated/);
        assert.match(await readFile(join(child, ".agents", "memory", "MEMORY.md"), "utf8"), /revised facts/);

        const recovery = /Recovery id: ([a-f0-9]{8})/.exec(textOf(revised))?.[1];
        assert.ok(recovery);
        assert.match(textOf(await call("memory_restore", { recoveryId: recovery, root: "repos/child" })), /Restored 1 item/);

        const forgotten = await call("memory_forget", { id, root: "repos/child" });
        assert.match(textOf(forgotten), /Forgot 1 item/);
        assert.doesNotMatch(await readFile(join(child, ".agents", "memory", "MEMORY.md"), "utf8"), /child bank takes/);

        // A store that does not exist yet is created, as it is for the session's own workspace.
        const fresh = join(parent, "repos", "fresh");
        await mkdir(fresh, { recursive: true });
        assert.match(textOf(await call("memory_append", { text: "A fact for a new bank.", root: "repos/fresh" })), /Saved/);
        assert.match(await readFile(join(fresh, ".agents", "memory", "MEMORY.md"), "utf8"), /new bank/);
        assert.equal(childMemory, "", "the child store started empty");

        // A bad root is refused and writes nothing.
        const missing = await call("memory_append", { text: "nope", root: "repos/nope" });
        assert.equal(missing.isError, true);
        assert.match(textOf(missing), /Root not found/);
        assert.equal(existsSync(join(parent, "repos", "nope")), false);
    } finally {
        await rm(parent, { recursive: true, force: true });
    }
});
