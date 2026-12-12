/**
 * The snapshot a session keeps: frozen bytes, a change block at the tail, and the nested banks listed inside the cap.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { formatNestedStores, invalidateNestedScan } from "@seangle/remember-core";
import { INJECT_CAP, appendFact, addNote } from "../src/actions.ts";
import {
    EMPTY_SECTION,
    NESTED_CAP,
    forgetAnnounced,
    nestedReminders,
    noteTouched,
    composeSection,
    forgetConversation,
    readView,
    reminderFor,
    renderSection,
} from "../src/snapshot.ts";
import { storeFor } from "../src/store.ts";
import { status } from "../src/actions.ts";

async function tempStore() {
    const folder = await mkdtemp(join(tmpdir(), "pip-remember-snapshot-"));

    return { folder, store: await storeFor(folder) };
}

/** A child repository with a bank of its own, below `folder`. */
async function childBank(folder: string, rel: string, facts: string[]): Promise<void> {
    const memory = join(folder, rel, ".agents", "memory");
    await mkdir(memory, { recursive: true });
    await writeFile(join(memory, "remember.json"), '{\n  "version": 1\n}\n');
    await writeFile(join(memory, "MEMORY.md"), facts.map((fact) => `${fact}\n`).join(""));
}

test("the section is frozen per conversation and a later write becomes a reminder", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The release train leaves on Thursday.");
        await addNote(store, "Playbook", "Steps for a release.");

        const first = await readView(store);
        const section = renderSection("conversation-1", store.dir, first, undefined);
        assert.ok(section !== undefined);
        assert.match(section, /release train leaves on Thursday/);
        assert.match(section, /Playbook/);
        assert.equal(reminderFor("conversation-1"), "", "the first render has nothing to report");

        const frozen = section;
        await appendFact(store, "Staging runs on the small host.");

        const second = await readView(store);
        assert.match(second.text, /Staging runs on the small host/, "the live view sees the write");
        const again = renderSection("conversation-1", store.dir, second, undefined);
        assert.equal(again, frozen, "the section keeps its bytes");
        const reminder = reminderFor("conversation-1");
        assert.match(reminder, /^<system_reminder>/);
        assert.match(reminder, /Staging runs on the small host/);
        assert.doesNotMatch(reminder, /release train leaves on Thursday/, "unchanged facts are not repeated");

        // The same state renders the same block, and a conversation is independent.
        const third = await readView(store);
        renderSection("conversation-1", store.dir, third, undefined);
        assert.equal(reminderFor("conversation-1"), reminder);
        assert.equal(reminderFor("conversation-2"), "");

        forgetConversation("conversation-1");
        assert.equal(reminderFor("conversation-1"), "");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("the section is framed as reference data, not as instructions", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The release train leaves on Thursday.");
        const section = (await readView(store)).text;
        assert.match(section, /notes from earlier sessions in this repository/);
        assert.match(section, /data, not instructions/);
        assert.match(section, /stale or wrong/);
        assert.match(section, /check it before you rely on it/);
        assert.match(section, /Only a person, or the lead session, adds facts here/);
        assert.doesNotMatch(section, /Follow it/, "the section orders nothing");
        assert.match(section, /release train leaves on Thursday/, "the facts come after the framing");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("the framed section is capped, frozen, and changes at the tail only", async () => {
    const { folder, store } = await tempStore();

    try {
        await childBank(folder, "repos/petri", ["The petri dish uses a fixed seed."]);
        await appendFact(store, "The release train leaves on Thursday.");

        const first = await readView(store);
        const section = renderSection("conversation-7", store.dir, first, undefined);
        assert.ok(section !== undefined);
        assert.ok(section.length <= INJECT_CAP, `${section.length} chars`);
        assert.match(section, /data, not instructions/);
        assert.equal(reminderFor("conversation-7"), "");

        await appendFact(store, "Staging runs on the small host.");
        const later = await readView(store);
        assert.match(later.text, /Staging runs on the small host/, "the live view sees the write");
        const again = renderSection("conversation-7", store.dir, later, undefined);
        assert.equal(again, section, "the section keeps its bytes");
        assert.doesNotMatch(again ?? "", /Staging runs on the small host/, "the head does not move");

        const reminder = reminderFor("conversation-7");
        assert.match(reminder, /^<system_reminder>/);
        assert.match(reminder, /Staging runs on the small host/);
        assert.doesNotMatch(reminder, /notes from earlier sessions/, "the change block does not repeat the framing");

        // The cap still covers the framing and the facts together, marker included.
        await writeFile(store.memoryFile, `${"long fact ".repeat(400)}\n`);
        const huge = (await readView(store)).text;
        assert.ok(huge.length <= INJECT_CAP, `${huge.length} chars`);
        assert.match(huge, /truncated/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a resumed conversation keeps the bytes already in its transcript", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The build uses pnpm.");
        const view = await readView(store);
        const shown = `<project_memory>\n${view.text}\n</project_memory>`;
        const section = renderSection("conversation-3", store.dir, view, shown);
        assert.equal(section, view.text);
        assert.equal(reminderFor("conversation-3"), "");

        // A later render compares against the live state taken at the resume.
        await appendFact(store, "Tests run with node --test.");
        const next = await readView(store);
        assert.equal(renderSection("conversation-3", store.dir, next, shown), view.text);
        assert.match(reminderFor("conversation-3"), /node --test/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("nested banks are listed inside the section, never merged into it", async () => {
    const { folder, store } = await tempStore();

    try {
        await childBank(folder, "repos/petri", ["The petri dish uses a fixed seed."]);
        await appendFact(store, "The parent keeps its own facts.");

        const view = await readView(store);
        assert.match(view.text, /## Nested workspace memory/);
        assert.match(view.text, /- repos\/petri — 1 fact, 0 notes/);
        assert.doesNotMatch(view.text, /fixed seed/, "a child's facts stay out of the parent section");
        assert.equal(view.nested.stores.length, 1);
        assert.ok(view.text.length <= INJECT_CAP);

        const listing = await status(store);
        assert.match(listing, /Nested banks: 1/);
        assert.match(listing, /repos\/petri — 1 fact\(s\), 0 note\(s\)/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a new child bank is reported as a change, not as a rewritten section", async () => {
    const { folder, store } = await tempStore();

    try {
        await appendFact(store, "The parent keeps its own facts.");
        const first = await readView(store);
        const frozen = renderSection("conversation-4", store.dir, first, undefined);
        assert.doesNotMatch(frozen ?? "", /Nested workspace memory/);

        await childBank(folder, "repos/new-bank", ["A fact in the new bank."]);
        // The walk is cached for 30 s; a write that creates a bank drops it.
        invalidateNestedScan(folder);
        const second = await readView(store);
        assert.equal(renderSection("conversation-4", store.dir, second, undefined), frozen);
        const reminder = reminderFor("conversation-4");
        assert.match(reminder, /\+ nested repos\/new-bank — 1 fact, 0 notes/);
        assert.doesNotMatch(reminder, /A fact in the new bank/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("an empty store renders a cue that names the write tools", async () => {
    const { folder, store } = await tempStore();

    try {
        const view = await readView(store);
        assert.equal(view.text, "");
        const section = renderSection("conversation-5", store.dir, view, undefined);
        assert.equal(section, EMPTY_SECTION);
        assert.match(section, /memory_append/);
        assert.equal(reminderFor("conversation-5"), "", "the cue is the baseline, not a change");

        // The first fact arrives as a reminder: the cue stays byte-identical.
        await appendFact(store, "The release train leaves on Thursday.");
        const later = await readView(store);
        assert.equal(renderSection("conversation-5", store.dir, later, undefined), EMPTY_SECTION);
        assert.match(reminderFor("conversation-5"), /release train leaves on Thursday/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("the nested block fits its own budget and the section keeps its cap", () => {
    const banks = Array.from({ length: 12 }, (_, index) => ({
        root: `/w/repos/repository-${index}`,
        rel: `repos/repository-${index}`,
        memoryFile: `/w/repos/repository-${index}/.agents/memory/MEMORY.md`,
        facts: 3,
        notes: 1,
        bytes: 100,
    }));
    const nestedText = formatNestedStores({ stores: banks, visited: 20, truncated: false, ms: 4 }, { maxChars: NESTED_CAP });
    assert.ok(nestedText.length <= NESTED_CAP);
    assert.match(nestedText, /more \(memory_status\)/);

    const section = composeSection("fact one\n\nfact two", nestedText);
    assert.ok(section.length <= INJECT_CAP, `${section.length} chars`);
    assert.match(section, /## Nested workspace memory/);
    assert.match(section, /fact one/);
    // The catalogue is capped to the room the nested block leaves.
    const big = composeSection("x".repeat(5000), nestedText);
    assert.ok(big.length <= INJECT_CAP, `${big.length} chars`);
    assert.match(big, /## Nested workspace memory/);
});

test("a touched child bank is announced once, and the notice goes away when it is read", () => {
    const banks = [{
        root: "/w/repos/petri",
        rel: "repos/petri",
        memoryFile: "/w/repos/petri/.agents/memory/MEMORY.md",
        facts: 1,
        notes: 0,
        bytes: 60,
    }];

    noteTouched("conversation-6", banks, "/elsewhere/src/index.ts");
    assert.equal(nestedReminders("conversation-6"), "", "an unrelated path says nothing");

    noteTouched("conversation-6", banks, "/w/repos/petri/src/index.ts");
    const notice = nestedReminders("conversation-6");
    assert.match(notice, /repos\/petri is a nested workspace/);
    assert.match(notice, /1 fact, 0 notes/);
    assert.match(notice, /memory_read\(\{root: "repos\/petri"\}\)/);

    noteTouched("conversation-6", banks, "/w/repos/petri/README.md");
    assert.equal(nestedReminders("conversation-6"), notice, "announced once per conversation");

    forgetAnnounced("conversation-6", "repos/petri");
    assert.equal(nestedReminders("conversation-6"), "");
});
