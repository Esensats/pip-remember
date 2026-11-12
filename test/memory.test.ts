import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCatalogue, readMemoryText, statMemory } from "@seangle/remember-core";
import {
    addNote,
    appendFact,
    cap,
    forget,
    MAX_ENTRY,
    search,
    sectionText,
    status,
    INJECT_CAP,
} from "../src/actions.ts";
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

test("the section is capped at 1800 characters and marks the cut", async () => {
    assert.equal(cap("short"), "short");

    const long = sectionText("word ".repeat(2000));
    assert.ok(long !== undefined);
    assert.ok(long.length <= INJECT_CAP);
    assert.match(long, /\.\.\.\[truncated \d+ chars\]\.\.\./);
});

test("a long MEMORY.md is capped in the section", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "first fact");
        await writeFile(store.memoryFile, `${await readMemoryText(store)}${"f".repeat(5000)}\n`);

        const section = sectionText(await readCatalogue(store));
        assert.ok(section !== undefined);
        assert.ok(section.length <= INJECT_CAP);
        assert.match(section, /truncated/);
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

test("status reports the counts and the cap without writing", async () => {
    const { folder, store } = await tempStore();

    try {
        const before = await status(store);
        assert.match(before, /Exists: false/);
        assert.match(before, /Injection cap: 1800/);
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

test("the module registers 8 tools and the project_memory section", () => {
    const extension = create();

    assert.equal(extension.name, "pip-remember");
    assert.deepEqual(
        (extension.tools ?? []).map((tool) => tool.name),
        [
            "memory_note", "memory_append", "memory_search", "memory_read",
            "memory_update", "memory_forget", "memory_restore", "memory_status",
        ],
    );
    assert.deepEqual(
        (extension.sections ?? []).map((each) => each.key),
        ["project_memory"],
    );
});

test("root reaches a nested bank through the read tools, never through the write tools", async () => {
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

        // A write tool has no root: the session store is the only target.
        const noteParameters = extension.tools!.find((tool) => tool.name === "memory_note")!.parameters as {
            properties: Record<string, unknown>;
        };
        assert.deepEqual(Object.keys(noteParameters.properties).sort(), ["body", "title"]);

        const missing = await call("memory_read", { root: "repos/nope" });
        assert.equal(missing.isError, true);
        assert.match(textOf(missing), /Root not found/);
    } finally {
        await rm(parent, { recursive: true, force: true });
    }
});
