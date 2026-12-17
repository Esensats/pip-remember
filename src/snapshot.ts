/**
 * The snapshot a session keeps: rendered once, then held byte-identical, with later changes delivered as a
 * `<system_reminder>` at the end of the next request.
 *
 * The system prompt is the first bytes of every request. Rendering the section again after a memory write would discard
 * the provider's cached prefix for the whole conversation, so the section is frozen per conversation and the change
 * travels at the tail instead.
 */
import { dirname } from "node:path";
import {
    NESTED_SECTION_HEADER,
    SnapshotLedger,
    describeCounts,
    discoverNestedStores,
    isPinned,
    nestedBankReminder,
    noteReference,
    stateFromCatalogue,
    type Catalogue,
    type MemoryEntry,
    type NestedScan,
    type NestedStore,
    type NoteRecord,
    type SnapshotState,
    type StorePaths,
} from "@seangle/remember-core";
import { HEADER } from "./actions.ts";
import { readSafeCatalogue, type NoteProblem } from "./resilient.ts";

/** The prompt section this module writes. */
export const SECTION_KEY = "project_memory";
/** Facts section: characters and whole entries it may show. */
export const FACTS_CAP = 1200;
export const FACTS_MAX = 8;
/** Note-title section: characters and whole titles it may show. */
export const NOTES_CAP = 400;
export const NOTES_MAX = 8;
/** Nested-bank section: characters and whole banks it may show. */
export const NESTED_CAP = 400;
export const NESTED_MAX = 6;
/** One change block: 900 characters at most. */
export const DELTA_CAP = 900;
/** Directory levels below the repository root, and the walk's time budget. */
const NESTED_DEPTH = 2;
const NESTED_BUDGET_MS = 40;

/**
 * Shown while the repository has no facts and no notes. Without it, a fresh repository says nothing about memory at
 * all: the only sign are the tool descriptions, and a first fact is exactly what such a session should write.
 */
export const EMPTY_SECTION =
    "This repository has no project memory yet. Save what you learn here with memory_append, or a longer piece of knowledge with memory_note. Child repositories below keep their own banks.";

/** What one section used: the characters its body took, and the items it showed of the items it had. */
export interface SectionUse {
    chars: number;
    shown: number;
    total: number;
}

/** The per-section budgets, each with its current use. */
export interface SectionUsage {
    facts: SectionUse;
    notes: SectionUse;
    nested: SectionUse;
}

/** The budgets of an empty store, for a read that could not happen. */
export const EMPTY_USAGE: SectionUsage = {
    facts: { chars: 0, shown: 0, total: 0 },
    notes: { chars: 0, shown: 0, total: 0 },
    nested: { chars: 0, shown: 0, total: 0 },
};

/** Everything one render needs, read once. */
export interface SnapshotView {
    /** The section text this store would render right now, every budget applied. */
    text: string;
    /** The characters and the items each section used. */
    usage: SectionUsage;
    state: SnapshotState;
    nested: NestedScan;
    /** Note files that could not be read; they are skipped, not fatal. */
    problems: NoteProblem[];
}

const ledger = new SnapshotLedger({ maxChars: DELTA_CAP, maxSessions: 64 });
/** Text frozen per conversation, and the repository it was frozen for. */
const frozen = new Map<string, { text: string; root: string }>();
/** The change block the next request of a conversation must carry. */
const pending = new Map<string, string>();
/** Banks announced per conversation, so the same bank is never announced twice. */
const announced = new Map<string, Map<string, string>>();

const emptyScan = (): NestedScan => ({ stores: [], visited: 0, truncated: false, ms: 0 });

/** Read the catalogue and the banks below the repository root; never throws. */
export async function readView(store: StorePaths): Promise<SnapshotView> {
    const root = dirname(dirname(store.dir));
    const [safe, nested] = await Promise.all([
        readSafeCatalogue(store),
        discoverNestedStores(root, {
            dirName: ".agents",
            depth: NESTED_DEPTH,
            budgetMs: NESTED_BUDGET_MS,
        }).catch(emptyScan),
    ]);
    const section = composeSection(safe.catalogue, nested);
    return {
        text: section.text,
        usage: section.usage,
        state: stateFromCatalogue(safe.catalogue, nested),
        nested,
        problems: safe.problems,
    };
}

/**
 * The section: a fixed header, then the facts, the note titles, and the child banks, each with its own budget.
 *
 * The header is outside every budget, so a full store can never push the trust framing out. A section over its budget
 * drops whole entries and ends with one line naming how many it left out: no entry is ever cut in half.
 */
export function composeSection(catalogue: Catalogue, nested: NestedScan): { text: string; usage: SectionUsage } {
    const facts = selectFacts(catalogue);
    const notes = selectNotes(catalogue);
    const nestedText = formatNested(nearestFirst(nested));
    const usage: SectionUsage = {
        facts: { chars: facts.chars, shown: facts.shown, total: facts.total },
        notes: { chars: notes.chars, shown: notes.shown, total: notes.total },
        nested: { chars: nestedText.length, shown: nestedShown(nestedText), total: nested.stores.length },
    };
    const parts = [
        facts.text === "" ? "" : `## Facts\n\n${facts.text}`,
        notes.text === "" ? "" : `## Note titles\n\n${notes.text}`,
        nestedText,
    ].filter((part) => part !== "");

    return { text: parts.length === 0 ? "" : [HEADER, ...parts].join("\n\n"), usage };
}

/** A section body from whole blocks, then one line that says how many blocks did not fit. */
function fitBlocks(
    blocks: readonly string[],
    max: number,
    maxCount: number,
    tail: (omitted: number) => string,
    separator = "\n\n",
): { text: string; chars: number; shown: number; total: number } {
    const render = (kept: number): string => {
        const omitted = blocks.length - kept;
        return [blocks.slice(0, kept).join(separator), omitted > 0 ? tail(omitted) : ""]
            .filter((part) => part !== "")
            .join(separator);
    };
    let shown = 0;

    for (let candidate = 1; candidate <= Math.min(blocks.length, maxCount); candidate++) {
        if (render(candidate).length <= max) shown = candidate;
        else break;
    }

    if (shown === 0 && blocks.length > 0) {
        const only = tail(blocks.length);
        const fits = only.length <= max;
        return { text: fits ? only : "", chars: fits ? only.length : 0, shown: 0, total: blocks.length };
    }

    const text = render(shown);
    return { text, chars: text.length, shown, total: blocks.length };
}

/**
 * The facts: the pinned ones first in file order, then the rest newest first (`MEMORY.md` is append-only, so the last
 * entry is the newest). A tight budget drops from the tail, so a pinned fact keeps its slot.
 */
function selectFacts(catalogue: Catalogue): { text: string; chars: number; shown: number; total: number } {
    // A note's title has its own section; a `#note` line in MEMORY.md is not a second fact.
    const refs = new Set(catalogue.notes.map((note) => note.rel));
    const own = catalogue.facts.filter((entry: MemoryEntry) => {
        const ref = noteReference(entry);
        return ref === null || !refs.has(ref);
    });
    const pinned = own.filter(isPinned);
    const others = own.filter((entry) => !isPinned(entry)).reverse();
    const ordered = [...pinned, ...others];
    const blocks = ordered.map((entry) => `${entry.meta ? `${entry.meta}\n` : ""}${entry.line}`);

    return fitBlocks(blocks, FACTS_CAP, FACTS_MAX, (omitted) => {
        // `blocks` holds the pinned facts first, so the kept prefix takes them before any other fact.
        const kept = ordered.length - omitted;
        const missingPinned = Math.max(0, pinned.length - kept);
        const missingOthers = omitted - missingPinned;

        if (missingPinned === 0) {
            return `[${String(missingOthers)} older fact${missingOthers === 1 ? "" : "s"} not shown: memory_read({query})]`;
        }

        const parts = [
            `${String(missingPinned)} pinned`,
            ...(missingOthers === 0 ? [] : [`${String(missingOthers)} other`]),
        ].join(" and ");

        return `[${parts} fact${omitted === 1 ? "" : "s"} not shown: memory_read({query})]`;
    });
}

/** The note titles, newest first. The body stays on disk: only its title, path and id are here. */
function selectNotes(catalogue: Catalogue): { text: string; chars: number; shown: number; total: number } {
    // Notes written in the same minute share a timestamp; the path breaks the tie, so the order is stable.
    const newest = [...catalogue.notes].sort((a: NoteRecord, b: NoteRecord) =>
        b.metadata.modified.localeCompare(a.metadata.modified) ||
        b.metadata.created.localeCompare(a.metadata.created) ||
        b.rel.localeCompare(a.rel));
    const blocks = newest.map((note: NoteRecord) => `- [${note.metadata.id}] [[${note.rel}]] ${note.metadata.description}`);

    return fitBlocks(blocks, NOTES_CAP, NOTES_MAX, (omitted) =>
        `[${String(omitted)} older note${omitted === 1 ? "" : "s"} not shown: memory_read({query})]`, "\n");
}

/** The shallowest banks first: a child of this repository is nearer than a grandchild. */
function nearestFirst(scan: NestedScan): NestedScan {
    const depth = (rel: string): number => rel.split("/").length;
    const stores = [...scan.stores].sort((a: NestedStore, b: NestedStore) =>
        depth(a.rel) - depth(b.rel) || a.rel.localeCompare(b.rel));

    return { ...scan, stores };
}

/**
 * List the nearest banks inside the nested budget. The omission line counts every bank the section left out,
 * including the ones beyond `NESTED_MAX` that the formatter never got to see.
 */
function formatNested(scan: NestedScan): string {
    const total = scan.stores.length;
    if (total === 0) return "";

    const stores = scan.stores.slice(0, NESTED_MAX);
    const header = "## Nested workspace memory\n" + NESTED_SECTION_HEADER + (scan.truncated ? " [scan incomplete]" : "");
    const lines = stores.map((store) => `- ${store.rel} — ${describeCounts(store.facts, store.notes)}`);
    const more = (omitted: number) => `- +${String(omitted)} more (memory_status)`;
    const render = (kept: number): string => {
        const omitted = total - kept;
        const tail = omitted > 0 ? `\n${more(omitted)}` : "";
        return `${header}\n${lines.slice(0, kept).join("\n")}${tail}`;
    };
    let kept = 0;

    for (let candidate = 1; candidate <= lines.length; candidate++) {
        if (render(candidate).length <= NESTED_CAP) kept = candidate;
        else break;
    }
    if (kept === 0) {
        const only = `${header}\n${more(total)}`;
        return only.length <= NESTED_CAP ? only : "";
    }
    return render(kept);
}

/** Banks core's formatter listed, which it only shows as `- <rel> — <counts>` lines. */
function nestedShown(text: string): number {
    return text.split("\n").filter((line) => line.startsWith("- ") && !line.startsWith("- +")).length;
}

/** Strip the section's own tags from a value the host shows, so bytes can be compared. */
function withoutTags(shown: string | undefined): string {
    if (shown === undefined) return "";
    const match = /^\s*<project_memory>\n([\s\S]*)\n<\/project_memory>\s*$/.exec(shown);
    return (match?.[1] ?? shown).trim();
}

/**
 * The section text for one request.
 *
 * The first render of a conversation freezes what the host will keep; every later render returns the same bytes and
 * stores the change block for the request hook. `shown` carries the bytes of an earlier render, which is how a resumed
 * or restarted session keeps its section without a cache miss.
 */
export function renderSection(
    conversationId: string,
    root: string,
    view: SnapshotView,
    shown: string | undefined,
): string | undefined {
    const current = frozen.get(conversationId);

    if (current !== undefined && current.root !== root) {
        // The session moved to another repository: its frozen bytes belong to a store it no longer works in.
        forgetConversation(conversationId);
    }

    const entry = frozen.get(conversationId);
    if (entry === undefined) {
        const inherited = withoutTags(shown);
        if (inherited !== "") {
            // Resume or restart: keep the bytes already in the transcript, and take the live state as the baseline.
            frozen.set(conversationId, { text: inherited, root });
            ledger.freeze(conversationId, view.state);
            pending.delete(conversationId);
            return inherited;
        }
        if (view.text === "") {
            // Freeze the cue like any other section: the first fact then arrives as a reminder instead of moving the
            // head after the conversation has already started.
            frozen.set(conversationId, { text: EMPTY_SECTION, root });
            ledger.freeze(conversationId, view.state);
            pending.delete(conversationId);
            return EMPTY_SECTION;
        }
        frozen.set(conversationId, { text: view.text, root });
        ledger.freeze(conversationId, view.state);
        pending.delete(conversationId);
        return view.text;
    }

    const reminder = ledger.delta(conversationId, view.state);
    if (reminder === "") pending.delete(conversationId);
    else pending.set(conversationId, reminder);
    return entry.text;
}

/** The change block this request must carry, or "" when there is none. */
export function reminderFor(conversationId: string): string {
    return pending.get(conversationId) ?? "";
}

/**
 * Announce the bank of a child repository the session just started touching, once per conversation.
 *
 * The section lists nested banks with their counts, and a model does not read a bank it was never told it is inside. The
 * notice names the exact call; it is cheap, and it disappears from the request once the session has read that bank.
 */
export function noteTouched(conversationId: string, banks: readonly NestedStore[], blob: string): void {
    if (banks.length === 0) return;
    const seen = announced.get(conversationId) ?? new Map<string, string>();

    for (const bank of banks) {
        if (seen.has(bank.rel) || seen.size >= 3) continue;
        if (!blob.includes(bank.root) && !blob.includes(`${bank.rel}/`)) continue;
        seen.set(bank.rel, nestedBankReminder(bank.rel, describeCounts(bank.facts, bank.notes)));
    }

    if (seen.size > 0) announced.set(conversationId, seen);
}

/** A bank the session has read no longer needs its notice. */
export function forgetAnnounced(conversationId: string, root: string): void {
    const seen = announced.get(conversationId);
    if (seen === undefined) return;
    for (const rel of [...seen.keys()]) {
        if (root.endsWith(rel)) seen.delete(rel);
    }
    if (seen.size === 0) announced.delete(conversationId);
}

/** The announcements of this conversation, oldest first, as one block. */
export function nestedReminders(conversationId: string): string {
    const seen = announced.get(conversationId);
    return seen === undefined ? "" : [...seen.values()].join("\n\n");
}

/** Drop a conversation's state, for a removed or finished session. */
export function forgetConversation(conversationId: string): void {
    frozen.delete(conversationId);
    pending.delete(conversationId);
    announced.delete(conversationId);
    ledger.forget(conversationId);
}

/** What `memory_status` reports about the current conversation. */
export function frozenChars(conversationId: string): number | null {
    const entry = frozen.get(conversationId);
    return entry === undefined ? null : entry.text.length;
}

/** One line per bank, for `memory_status` and the `/memory` command. */
export function nestedLines(scan: NestedScan): string[] {
    if (scan.stores.length === 0) return [];
    const lines = [
        `Nested banks: ${String(scan.stores.length)} (scanned ${String(scan.visited)} director(ies) in ${String(scan.ms)} ms` +
            `${scan.truncated ? ", incomplete: a limit was reached" : ""})`,
    ];
    for (const bank of scan.stores) {
        lines.push(`  ${bank.rel} — ${describeCounts(bank.facts, bank.notes)}`);
    }
    return lines;
}

export { emptyScan };
