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
    SnapshotLedger,
    describeCounts,
    discoverNestedStores,
    formatNestedStores,
    nestedBankReminder,
    readCatalogueWithEntries,
    stateFromCatalogue,
    type NestedScan,
    type NestedStore,
    type SnapshotState,
    type StorePaths,
} from "@seangle/remember-core";
import { HEADER, INJECT_CAP, cap } from "./actions.ts";

/** The prompt section this module writes. */
export const SECTION_KEY = "project_memory";
/** Room for the nested-bank block, inside the section's own cap. */
export const NESTED_CAP = 500;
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

/** Everything one render needs, read once. */
export interface SnapshotView {
    /** The section text this store would render right now, cap applied. */
    text: string;
    state: SnapshotState;
    nested: NestedScan;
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
    const [catalogue, nested] = await Promise.all([
        readCatalogueWithEntries(store),
        discoverNestedStores(root, {
            dirName: ".agents",
            depth: NESTED_DEPTH,
            budgetMs: NESTED_BUDGET_MS,
        }).catch(emptyScan),
    ]);
    return {
        text: composeSection(catalogue.text, formatNestedStores(nested, { maxChars: NESTED_CAP })),
        state: stateFromCatalogue(catalogue, nested),
        nested,
    };
}

/** The header, the catalogue, then the nested block; one cap covers all of it. */
export function composeSection(catalogue: string, nestedText: string): string {
    const body = catalogue.trim();
    if (body === "") return nestedText === "" ? "" : cap(nestedText);
    const room = nestedText === "" ? INJECT_CAP : Math.max(1, INJECT_CAP - nestedText.length - 2);
    const main = cap(`${HEADER}\n\n${body}`, room);
    return nestedText === "" ? main : cap(`${main}\n\n${nestedText}`);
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
