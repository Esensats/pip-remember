/** The 3 reading and undo tools: read a body, revise a memo in place, undo it again. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addNote, appendFact, forget, restore, revise, view } from "../src/actions.ts";
import { storeFor } from "../src/store.ts";

async function tempStore() {
    const folder = await mkdtemp(join(tmpdir(), "pip-remember-tools-"));

    return { folder, store: await storeFor(folder) };
}

/** The recovery id the tool text names. */
function recoveryOf(text: string): string {
    const match = /recovery (?:(?:id: )|(?:not written)|)([a-f0-9]{8})/i.exec(text);

    assert.ok(match, `no recovery id in ${text}`);

    return match[1];
}

test("read by id returns the memo and its note body", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Release runbook", "Run scripts/release.sh, then check the registry.");
        const read = await view(store, { id: note.id });

        assert.match(read, /Release runbook/);
        assert.match(read, /scripts\/release\.sh/, "the body comes with the memo");
        assert.match(read, /## Note: notes\//);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("read by path, by query, and with nothing at all", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The proxy runs on port 8899.");
        const note = await addNote(store, "Proxy setup", "Point the client at the local proxy.");

        const byPath = await view(store, { path: note.path.replace(store.dir + "/", "") });

        assert.match(byPath, /Point the client at the local proxy/);

        const byQuery = await view(store, { query: "port 8899" });

        assert.match(byQuery, /8899/);
        assert.doesNotMatch(byQuery, /Point the client/, "the filter is applied");

        const all = await view(store, {});

        assert.match(all, /8899/);
        assert.match(all, /Proxy setup/);
        assert.doesNotMatch(all, /Point the client/, "note bodies stay out of the catalogue");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("read rejects a miss, a bad combination, and an empty store with a clear text", async () => {
    const { folder, store } = await tempStore();

    try {
        await assert.rejects(() => view(store, { id: "abcdef12" }), /Memo not found/);
        await assert.rejects(() => view(store, { id: "abcdef12", path: "notes/x.md" }), /Give one of id, path, or query/);
        await assert.rejects(() => view(store, { path: "notes/missing.md" }), /not found/);
        assert.equal(await view(store, {}), "This project's memory is empty.");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("update replaces a note body, keeps its identity, and can be undone", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Deploy steps", "The first version of the steps.");
        const updated = await revise(store, note.id, "The second version of the steps.");

        assert.match(updated, new RegExp(`Updated \\[${note.id}\\]`));

        const read = await view(store, { id: note.id });

        assert.match(read, /The second version of the steps/);
        assert.doesNotMatch(read, /first version/);
        assert.match(read, new RegExp(note.id));
        assert.match(read, /Deploy steps/, "the title is untouched");

        const again = await revise(store, note.id, "The second version of the steps.");

        assert.match(again, /already has that content/);

        const restored = await restore(store, recoveryOf(updated));

        assert.match(restored, /Restored 1 item/);
        assert.match(await view(store, { id: note.id }), /The first version of the steps/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("update replaces a fact line and refuses an empty body", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The build uses pnpm.");
        const catalogue = await view(store, {});
        const id = /\[([a-f0-9]{8})\]/.exec(catalogue)?.[1];

        assert.ok(id);

        const updated = await revise(store, id, "The build uses npm workspaces.");

        assert.match(updated, /Updated/);
        assert.match(await view(store, { id }), /npm workspaces/);
        await assert.rejects(() => revise(store, id, "   "), /Empty content/);
        await assert.rejects(() => revise(store, "not an id", "x"), /memory_restore|8-character id/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("restore brings back a forgotten note with its body", async () => {
    const { folder, store } = await tempStore();

    try {
        const note = await addNote(store, "Keep me", "A body worth restoring.");
        const forgotten = await forget(store, note.id);

        assert.match(forgotten, /Forgot 1 item/);

        const restored = await restore(store, recoveryOf(forgotten));

        assert.match(restored, /Restored 1 item/);
        const read = await view(store, { id: note.id });

        assert.match(read, /A body worth restoring/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("restore names a missing recovery record instead of failing", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "Something to have a store for.");
        assert.match(await restore(store, "abcdef12"), /No recovery record with id abcdef12/);
        await assert.rejects(() => restore(store, "nope"), /recovery id/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("root reads another workspace's bank, and the session store is untouched", async () => {
    const parent = await mkdtemp(join(tmpdir(), "pip-remember-root-"));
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

        const parentStore = await storeFor(parent);
        const childStore = await storeFor(child);

        assert.match(await view(childStore, { id: "abcdabcd" }), /fixed seed/);
        // The same read through the parent's own store must not see it.
        await assert.rejects(() => view(parentStore, { id: "abcdabcd" }), /Memo not found/);
        assert.match(await view(parentStore, {}), /parent keeps its own facts/);
    } finally {
        await rm(parent, { recursive: true, force: true });
    }
});
