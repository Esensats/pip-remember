/**
 * The snapshot a session keeps: frozen bytes, a change block at the tail, and the nested banks listed inside the cap.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { invalidateNestedScan } from "@seangle/remember-core";
import { HEADER, appendFact, addNote, pinFact } from "../src/actions.ts";
import {
    EMPTY_SECTION,
    FACTS_CAP,
    FACTS_MAX,
    NESTED_CAP,
    NOTES_CAP,
    forgetAnnounced,
    nestedReminders,
    noteTouched,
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
        assert.ok(first.usage.facts.chars <= FACTS_CAP, `${first.usage.facts.chars} chars`);
        assert.ok(first.usage.nested.chars <= NESTED_CAP, `${first.usage.nested.chars} chars`);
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

        // The framing stays outside every budget: a full store never pushes it out.
        for (let index = 0; index < 10; index++) {
            await appendFact(store, `Filler ${String(index)}: ${"word ".repeat(40)}`);
        }
        const full = (await readView(store)).text;
        assert.ok(full.startsWith(HEADER));
        assert.match(full, /\[\d+ older facts not shown/);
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
        assert.ok(view.usage.nested.chars <= NESTED_CAP);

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

test("the header survives a full facts section", async () => {
    const { folder, store } = await tempStore();

    try {
        for (let index = 0; index < 12; index++) {
            await appendFact(store, `Fact number ${String(index)}: ${"detail ".repeat(30)}`);
        }

        const view = await readView(store);
        assert.ok(view.text.startsWith(HEADER), "the framing is the first bytes");
        assert.match(view.text, /data, not instructions/);
        assert.ok(view.usage.facts.chars <= FACTS_CAP, `${view.usage.facts.chars} chars`);
        assert.ok(view.usage.facts.shown > 0 && view.usage.facts.shown <= FACTS_MAX);
        assert.match(
            view.text,
            new RegExp(`\\[${String(12 - view.usage.facts.shown)} older facts not shown: memory_read\\(\\{query\\}\\)\\]`),
        );
        assert.match(view.text, /Fact number 11/, "the newest fact is shown first");
        assert.doesNotMatch(view.text, /Fact number 0:/, "the dropped entries are the oldest");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("each section keeps its own budget and drops whole entries", async () => {
    const { folder, store } = await tempStore();

    try {
        for (let index = 0; index < 10; index++) {
            await appendFact(store, `Fact ${String(index)}: ${"text ".repeat(40)}`);
            await addNote(store, `Note ${String(index)}`, "A body that stays on disk.");
        }
        for (let index = 0; index < 9; index++) {
            await childBank(folder, `repos/child-${String(index)}`, ["A fact in a child bank."]);
        }

        const view = await readView(store);
        assert.ok(view.usage.facts.chars <= FACTS_CAP, `facts: ${view.usage.facts.chars} chars`);
        assert.ok(view.usage.notes.chars <= NOTES_CAP, `notes: ${view.usage.notes.chars} chars`);
        assert.ok(view.usage.nested.chars <= NESTED_CAP, `nested: ${view.usage.nested.chars} chars`);
        // Three budgets, three independent cuts: one section over its cap never starves another.
        assert.match(view.text, /\[\d+ older facts? not shown: memory_read\(\{query\}\)\]/);
        assert.match(view.text, /\[\d+ older notes? not shown: memory_read\(\{query\}\)\]/);
        assert.match(view.text, /more \(memory_status\)/);
        const nestedOmitted = /^- \+(\d+) more \(memory_status\)$/m.exec(view.text);
        assert.ok(nestedOmitted, view.text);
        assert.equal(
            Number(nestedOmitted[1]),
            view.usage.nested.total - view.usage.nested.shown,
            "the section accounts for every bank it left out, including those past the 6-bank cap",
        );
        assert.ok(view.usage.notes.shown > 0, "a full facts section does not empty the note section");
        assert.ok(view.usage.nested.shown > 0, "a full facts section does not empty the nested section");
        assert.ok(view.usage.nested.shown <= 6);
        // No entry is cut in half: no shown fact ends in a middle-truncation marker.
        assert.doesNotMatch(view.text, /\.\.\.\[truncated/);

        const listing = await status(store);
        assert.match(listing, /Facts budget: \d+ of 1200 characters, \d+ of 8 entries \(10 in the store\)/);
        assert.match(listing, /Note-title budget: \d+ of 400 characters, \d+ of 8 titles \(10 in the store\)/);
        assert.match(listing, new RegExp(`Nested budget: \\d+ of 400 characters, ${String(view.usage.nested.shown)} of 6 banks \\(${String(view.usage.nested.total)} found\\)`));
        assert.ok(view.usage.nested.total >= 6, "more banks exist than the budget shows");
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("a pinned fact comes first, and the other facts follow newest first", async () => {
    const { folder, store } = await tempStore();

    try {
        const oldest = await appendFact(store, "The build uses npm workspaces.");
        await appendFact(store, "The tests run with node --test.");
        await appendFact(store, "Staging runs on the small host.");
        await pinFact(store, oldest.id);

        const view = await readView(store);
        const facts = view.text.slice(view.text.indexOf("## Facts"));

        assert.ok(facts.indexOf("The build uses npm workspaces") > 0, facts);
        assert.ok(
            facts.indexOf("The build uses npm workspaces") < facts.indexOf("Staging runs on the small host"),
            "the pinned fact comes before the newest fact",
        );
        assert.ok(
            facts.indexOf("Staging runs on the small host") < facts.indexOf("The tests run with node --test"),
            "the other facts stay newest first",
        );

        // The pin token is in the fact's own comment, so the section says why it is first.
        assert.match(facts, new RegExp(`\\[${oldest.id}\\] pin -->`));
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
});

test("pinned facts keep their slot, and an overflow names both kinds", async () => {
    const { folder, store } = await tempStore();

    try {
        const pinned: string[] = [];

        for (let index = 0; index < 10; index++) {
            const saved = await appendFact(store, `Pinned ${String(index)}: ${"word ".repeat(40)}`);
            pinned.push(saved.id);
        }
        for (let index = 0; index < 4; index++) {
            await appendFact(store, `Loose ${String(index)}: ${"detail ".repeat(40)}`);
        }
        for (const id of pinned) await pinFact(store, id);

        const view = await readView(store);
        assert.ok(view.usage.facts.chars <= FACTS_CAP, `${view.usage.facts.chars} chars`);
        assert.ok(view.usage.facts.shown <= FACTS_MAX);
        assert.doesNotMatch(view.text, /Loose \d/, "no unpinned fact takes a pinned fact's slot");

        const omitted = /\[(\d+) pinned and (\d+) other facts not shown: memory_read\(\{query\}\)\]/.exec(view.text);
        assert.ok(omitted, view.text);
        assert.equal(Number(omitted[1]), 10 - view.usage.facts.shown, "every pinned fact that did not fit is named");
        assert.equal(Number(omitted[2]), 4, "the other facts are named separately");

        // `memory_status` makes an over-pinned bank visible.
        assert.match(await status(store), /14 in the store\), 10 pinned/);
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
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
