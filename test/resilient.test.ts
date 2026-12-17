/** One malformed note file must not hide good facts or break any of the 9 tools. */
import assert from "node:assert/strict";
import { readFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
    addNote,
    appendFact,
    forget,
    pinFact,
    restore,
    revise,
    search,
    status,
    view,
} from "../src/actions.ts";
import { readView, renderSection } from "../src/snapshot.ts";
import { storeFor } from "../src/store.ts";

async function tempStore() {
    const folder = await mkdtemp(join(tmpdir(), "pip-remember-resilient-"));

    return { folder, store: await storeFor(folder) };
}

test("one malformed note does not break the tools, the section, or status", async () => {
    const { folder, store } = await tempStore();
    const brokenPath = join(store.notesDir, "2026-12-14-broken.md");
    const brokenText = '---\ndescription: "Broken"\n---\nBody.\n';

    try {
        const fact = await appendFact(store, "Good fact stays readable.");
        const goodNote = await addNote(store, "Good note", "Good body stays readable.");
        await mkdir(store.notesDir, { recursive: true });
        await writeFile(brokenPath, brokenText);

        // The prompt section keeps the good fact and note; the malformed file is reported, not fatal.
        const snapshot = await readView(store);
        assert.deepEqual(snapshot.problems.map((problem) => problem.rel), ["notes/2026-12-14-broken.md"]);
        assert.match(snapshot.problems[0].message, /Invalid note frontmatter/);
        assert.match(snapshot.text, /Good fact stays readable/);
        assert.match(snapshot.text, /Good note/);
        const section = renderSection("malformed-note-conversation", store.dir, snapshot, undefined);
        assert.ok(section !== undefined);
        assert.match(section, /Good fact stays readable/);

        // Status names the file and the reason.
        const statusText = await status(store);
        assert.match(statusText, /Notes: 1/);
        assert.match(statusText, /Unreadable notes: 1/);
        assert.match(statusText, /notes\/2026-12-14-broken\.md — Invalid note frontmatter/);

        // Read and search still see the valid memos.
        assert.match(await view(store, { id: fact.id }), /Good fact stays readable/);
        assert.match(await view(store, { id: goodNote.id }), /Good body stays readable/);
        assert.match(await view(store, { query: "Good" }), /Good fact stays readable/);
        assert.match(await search(store, "Good body"), /good-note\.md/);

        // Writes, updates, pins, forget and restore all work around the malformed note.
        assert.match((await appendFact(store, "Second good fact.")).text, /Saved/);
        const newNote = await addNote(store, "Second note", "Second body.");
        assert.match(newNote.text, /Saved/);

        const updated = await revise(store, fact.id, "Updated good fact.");
        assert.match(updated, /Updated/);
        const updateRecovery = /Recovery id: ([a-f0-9]{8})/.exec(updated)?.[1];
        assert.ok(updateRecovery, updated);
        assert.match(await restore(store, updateRecovery), /Restored 1 item/);
        assert.match(await view(store, { id: fact.id }), /Good fact stays readable/);

        assert.match(await pinFact(store, fact.id), /Pinned/);
        await assert.rejects(() => pinFact(store, goodNote.id), /is the note/);

        const forgotten = await forget(store, newNote.id);
        assert.match(forgotten, /Forgot 1 item/);
        const forgetRecovery = /recovery ([a-f0-9]{8})/.exec(forgotten)?.[1];
        assert.ok(forgetRecovery, forgotten);
        assert.match(await restore(store, forgetRecovery), /Restored 1 item/);
        assert.match(await view(store, { id: newNote.id }), /Second body stays|Second body/);

        assert.equal(await readFile(brokenPath, "utf8"), brokenText, "the malformed note is left untouched");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});
