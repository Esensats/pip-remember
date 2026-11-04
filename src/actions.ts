/**
 * The 5 operations, apart from the tool definitions, so tests can call them with a store they made.
 *
 * Every write runs under the store's lock. A read that can race with a write runs there too.
 */
import { basename, dirname, join } from "node:path";
import {
    appendEntry,
    entryId,
    forgetEntries,
    middleTruncate,
    parseMemoId,
    readCatalogue,
    searchStores,
    statMemory,
    writeNote,
    type StorePaths,
} from "@seangle/remember-core";
import { detectMigrations } from "@seangle/remember-migrators";
import { ensureStore, storeError, withStore } from "./store.ts";

/** One `MEMORY.md` entry: 300 characters at most. */
export const MAX_ENTRY = 300;
/** The system prompt section: 1800 characters at most, the truncation marker included. */
export const INJECT_CAP = 1800;
/** Hits `memory_search` returns. */
export const SEARCH_LIMIT = 10;
/** Room for `...[truncated N chars]...` inside `INJECT_CAP`. */
const MARKER_ROOM = 64;

const HEADER =
    "Project memory, kept from earlier sessions in this repository. Follow it unless someone here says otherwise:";

/** 1 line, no hidden spacing, as `MEMORY.md` stores it. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export interface NoteResultView {
    id: string;
    path: string;
    text: string;
    duplicate: boolean;
}

/** Keep a note in `notes/`, with frontmatter. A title and a body are required. */
export async function addNote(
    store: StorePaths,
    title: string,
    body: string,
): Promise<NoteResultView> {
    const cleanTitle = oneLine(title);

    if (cleanTitle === "") {
        throw new Error("Give the note a title.");
    }

    if (Array.from(cleanTitle).length > 200) {
        throw new Error("A note title is 200 characters at most.");
    }

    if (body.trim() === "") {
        throw new Error("Give the note a body.");
    }

    return withStore(store.dir, async () => {
        await ensureStore(store);

        try {
            const result = await writeNote(store, cleanTitle, body);
            const rel = result.noteRel;
            const path =
                result.notePath ??
                (rel === undefined ? store.notesDir : join(store.dir, rel));
            const id = result.id ?? "";
            const duplicate = result.duplicate;

            return {
                id,
                path,
                duplicate,
                text: duplicate
                    ? `A note with this text already exists: ${rel ?? path} [${id}].`
                    : `Saved the note ${rel ?? path} [${id}].`,
            };
        } catch (error) {
            throw storeError(store, error);
        }
    });
}

export interface AppendResultView {
    id: string;
    text: string;
    duplicate: boolean;
}

/** Append 1 entry to `MEMORY.md`. Core refuses duplicates. */
export async function appendFact(
    store: StorePaths,
    text: string,
): Promise<AppendResultView> {
    const clean = oneLine(text);

    if (clean === "") {
        throw new Error("Give the entry a text.");
    }

    if (clean.length > MAX_ENTRY) {
        throw new Error(
            `An entry is ${String(MAX_ENTRY)} characters at most (this one is ${String(clean.length)}).`,
        );
    }

    return withStore(store.dir, async () => {
        await ensureStore(store);

        try {
            const result = await appendEntry(store, clean);

            if (result.duplicate) {
                const existing = result.existing?.[0];
                const id = existing === undefined ? "" : (entryId(existing) ?? "");

                return {
                    id,
                    duplicate: true,
                    text: `Already in this project's memory: ${existing?.line ?? clean}`,
                };
            }

            return {
                id: result.id ?? "",
                duplicate: false,
                text: `Saved [${result.id ?? "?"}] in ${store.memoryFile}.`,
            };
        } catch (error) {
            throw storeError(store, error);
        }
    });
}

/** Search the project's facts and note bodies. Read-only: an absent store is an empty store. */
export async function search(store: StorePaths, query: string): Promise<string> {
    const clean = oneLine(query);

    if (clean === "") {
        throw new Error("Give the search a query.");
    }

    return withStore(store.dir, async () => {
        const hits = await searchStores({ global: store, local: store }, clean, ["local"], SEARCH_LIMIT);

        if (hits.length === 0) {
            return "No match in this project's memory.";
        }

        return hits
            .map((hit) => `[${hit.id ?? "no id"}] ${hit.file}: ${hit.line}`)
            .join("\n");
    });
}

/** Remove 1 entry or note by id. Core writes the recovery record. */
export async function forget(store: StorePaths, input: string): Promise<string> {
    const id = parseMemoId(oneLine(input).replace(/^\[|\]$/g, ""));

    if (id === null) {
        throw new Error("Give the 8-character id of an entry or a note.");
    }

    return withStore(store.dir, async () => {
        await ensureStore(store);

        try {
            const result = await forgetEntries(store, id);

            if (result.removed.length === 0) {
                return `No entry or note with id ${id}.`;
            }

            return `Forgot ${String(result.removed.length)} item(s); recovery ${result.recoveryId ?? "not written"}.`;
        } catch (error) {
            throw storeError(store, error);
        }
    });
}

/** The counts, the size of `MEMORY.md`, and the injection cap. Read-only. */
export async function status(store: StorePaths): Promise<string> {
    return withStore(store.dir, async () => {
        const stat = await statMemory(store);
        const catalogue = (await readCatalogue(store)).trim();
        const injected = cap(sectionText(catalogue) ?? "");
        const legacy = await detectMigrations(legacySource(store), store.dir).catch(() => []);

        return [
            `Store: ${store.dir}`,
            `Exists: ${stat.exists}`,
            `Entries: ${String(stat.entries)}`,
            `Notes: ${String(stat.notesCount)}`,
            `Recovery records: ${String(stat.recoveryCount)}`,
            `MEMORY.md: ${String(stat.bytes)} bytes`,
            `Injection cap: ${String(INJECT_CAP)} characters`,
            `Injected now: ${String(injected.length)} characters`,
            ...(legacy[0] === undefined
                ? []
                : [`Legacy pi-remember store: ${legacy[0].source} (not imported)`]),
        ].join("\n");
    });
}

/** The legacy Pi adapter's store next to the workspace: `<workspace>/.pi/memory`. */
export function legacySource(store: StorePaths): string {
    const base = dirname(dirname(store.dir));
    const workspace = basename(base) === ".git" ? dirname(base) : base;

    return join(workspace, ".pi", "memory");
}

/** The section's text, or undefined when the store has nothing. The cap is applied here. */
export function sectionText(catalogue: string): string | undefined {
    const text = catalogue.trim();

    if (text === "") {
        return undefined;
    }

    return cap(`${HEADER}\n\n${text}`);
}

/** Cap `text` at `max`, using core's middle truncation. The marker is inside the cap. */
export function cap(text: string, max = INJECT_CAP): string {
    if (text.length <= max) {
        return text;
    }

    const cut = middleTruncate(text, Math.max(1, max - MARKER_ROOM));

    return cut.length <= max ? cut : cut.slice(0, max);
}
