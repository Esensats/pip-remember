/**
 * Read and write the store even when one note file is malformed.
 *
 * Core validates every note while it reads the catalogue, so one hand-edited or foreign note currently makes every
 * tool throw. These fallbacks skip the unreadable files, report them to `memory_status`, and keep normal stores on
 * core's own code path.
 */
import { randomUUID } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import {
    findDuplicates,
    minuteStamp,
    noteEntry,
    noteReference,
    parseEntries,
    parseMemoId,
    readMemo,
    readMemoryText,
    readNoteHeader,
    resolveNotePath,
    searchStores,
    serializeEntries,
    serializeNote,
    slugifyTitle,
    updateMemo,
    forgetEntries,
    restoreEntry,
    entryId,
    type AppendResult,
    type Catalogue,
    type ForgetResult,
    type MemoId,
    type MemoLookup,
    type MemoryStat,
    type NoteMetadata,
    type NoteRecord,
    type NoteResult,
    type RestoreResult,
    type SearchHit,
    type SnapshotState,
    type StorePaths,
    type UpdateResult,
} from "@seangle/remember-core";
import { ensureStore } from "./store.ts";

export interface NoteProblem {
    rel: string;
    message: string;
}

export function isInvalidNoteError(error: unknown): boolean {
    return error instanceof Error &&
        (error.name === "InvalidNoteError" || /^Invalid note frontmatter:/.test(error.message));
}

/** Walk the notes directory like core does, but keep going after a malformed frontmatter. */
export async function scanNotes(
    store: StorePaths,
): Promise<{ notes: NoteRecord[]; problems: NoteProblem[] }> {
    const notes: NoteRecord[] = [];
    const problems: NoteProblem[] = [];

    if (!existsSync(store.notesDir)) return { notes, problems };

    let notesReal: string;
    try {
        if (lstatSync(store.notesDir).isSymbolicLink()) return { notes, problems };
        notesReal = realpathSync(store.notesDir);
        if (!notesReal.startsWith(realpathSync(store.dir) + sep)) return { notes, problems };
    } catch {
        return { notes, problems };
    }

    const stores = { local: store, global: store };

    async function walk(directory: string): Promise<void> {
        for (const child of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
            a.name.localeCompare(b.name))) {
            const path = join(directory, child.name);
            if (child.isDirectory()) {
                await walk(path);
                continue;
            }
            if (!child.isFile() || !child.name.endsWith(".md")) continue;

            const rel = relative(store.dir, path).split(sep).join("/");
            const resolved = resolveNotePath(stores, rel, [store.scope]);
            if (resolved.status === "error" || !resolved.absPath.startsWith(notesReal + sep)) continue;

            try {
                const metadata = await readNoteHeader(resolved.absPath);
                if (metadata) {
                    notes.push({ entry: noteEntry(rel, metadata), rel, path: resolved.absPath, metadata });
                }
            } catch (error) {
                problems.push({
                    rel,
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        }
    }

    try {
        await walk(store.notesDir);
    } catch {
        // An unreadable notes folder behaves as an empty one; the memory index still works.
    }

    return { notes, problems };
}

/** The catalogue core builds from the facts and the valid notes, plus the notes it could not read. */
export async function readSafeCatalogue(
    store: StorePaths,
): Promise<{ catalogue: Catalogue; problems: NoteProblem[] }> {
    const factsText = await readMemoryText(store);
    const facts = parseEntries(factsText);
    const { notes, problems } = await scanNotes(store);
    const refs = new Set(facts.map(noteReference).filter((rel): rel is string => rel !== null));
    const derived = notes.filter((note) => !refs.has(note.rel));
    const text = serializeEntries(derived.map((note) => ({
        ...note.entry,
        meta: `<!-- ${note.metadata.created} [${note.metadata.id}] modified ${note.metadata.modified} -->`,
    })));
    const catalogue: Catalogue = {
        text: factsText + (factsText && text && !factsText.endsWith("\n") ? "\n" : "") + text,
        facts,
        notes,
    };

    return { catalogue, problems };
}

async function replaceFileAtomic(path: string, text: string): Promise<void> {
    const target = await realpath(path);
    const mode = (await stat(target)).mode & 0o7777;
    const temporary = `${target}.${randomUUID()}.tmp`;

    try {
        await writeFile(temporary, text, { flag: "wx", mode });
        await chmod(temporary, mode);
        await rename(temporary, target);
    } finally {
        await rm(temporary, { force: true });
    }
}

async function withMirror<T>(
    store: StorePaths,
    options: { copyMemory: boolean; recoveryId?: string },
    work: (mirror: StorePaths) => Promise<T>,
): Promise<T> {
    const scan = await scanNotes(store);
    const dir = await mkdtemp(join(tmpdir(), "pip-remember-clean-"));
    const mirror: StorePaths = {
        scope: store.scope,
        dir,
        memoryFile: options.copyMemory ? join(dir, "MEMORY.md") : store.memoryFile,
        recoveryDir: join(dir, "recovery"),
        notesDir: join(dir, "notes"),
    };

    try {
        await mkdir(mirror.notesDir, { recursive: true });
        for (const note of scan.notes) {
            const destination = join(dir, note.rel);
            await mkdir(dirname(destination), { recursive: true });
            await copyFile(note.path, destination);
        }
        if (options.copyMemory && existsSync(store.memoryFile)) {
            await copyFile(store.memoryFile, mirror.memoryFile);
        }
        if (options.recoveryId !== undefined) {
            const record = join(store.recoveryDir, `${options.recoveryId}.json`);
            if (existsSync(record)) {
                await mkdir(mirror.recoveryDir, { recursive: true });
                await copyFile(record, join(mirror.recoveryDir, `${options.recoveryId}.json`));
            }
        }
        return await work(mirror);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function publishRecoveryRecord(store: StorePaths, recoveryDir: string, recoveryId: string): Promise<void> {
    const source = join(recoveryDir, `${recoveryId}.json`);
    const text = await readFile(source, "utf8");
    await mkdir(store.recoveryDir, { recursive: true, mode: 0o700 });
    const target = join(store.recoveryDir, `${recoveryId}.json`);
    await writeFile(target, text, { flag: "wx", mode: 0o600 });
    await chmod(target, 0o600).catch(() => {});
    const ignore = join(store.recoveryDir, ".gitignore");
    if (!existsSync(ignore)) {
        await writeFile(ignore, "*\n", { flag: "wx", mode: 0o600 }).catch(() => {});
    }
}

async function syncMemoryIfChanged(store: StorePaths, mirror: StorePaths): Promise<void> {
    const before = existsSync(store.memoryFile) ? await readFile(store.memoryFile, "utf8") : undefined;
    const after = existsSync(mirror.memoryFile) ? await readFile(mirror.memoryFile, "utf8") : "";

    if (before === undefined) {
        if (after !== "") await writeFile(store.memoryFile, after, { flag: "wx" });
        return;
    }
    if (before !== after) await replaceFileAtomic(store.memoryFile, after);
}

async function syncNoteFromMirror(store: StorePaths, mirror: StorePaths, rel: string): Promise<void> {
    const text = await readFile(join(mirror.dir, rel), "utf8");
    const destination = join(store.dir, rel);
    if (existsSync(destination)) {
        await replaceFileAtomic(destination, text);
        return;
    }
    await mkdir(dirname(destination), { recursive: true });
    const mode = (await stat(join(mirror.dir, rel))).mode & 0o777;
    await writeFile(destination, text, { flag: "wx", mode });
    await chmod(destination, mode).catch(() => {});
}

/** Read one memo by id from the clean view of the store. */
export async function readMemoSafe(store: StorePaths, input: string): Promise<MemoLookup> {
    return withMirror(store, { copyMemory: true }, (mirror) =>
        readMemo({ local: mirror, global: mirror }, input, ["local"]));
}

/** Search facts and valid note bodies from the clean view of the store. */
export async function searchSafe(store: StorePaths, query: string, limit: number): Promise<SearchHit[]> {
    return withMirror(store, { copyMemory: true }, (mirror) =>
        searchStores({ local: mirror, global: mirror }, query, ["local"], limit));
}

/** Core's `writeNote`, with malformed notes skipped instead of aborting the write. */
export async function writeNoteSafe(store: StorePaths, title: string, content: string): Promise<NoteResult> {
    const { catalogue } = await readSafeCatalogue(store);
    const existingEntries = parseEntries(catalogue.text);
    const duplicates = findDuplicates(existingEntries, `#note [[notes/new.md]] ${title.trim()}`);

    if (duplicates.length > 0) {
        const existing = duplicates[0];
        return {
            duplicate: true,
            existing: duplicates,
            indexLine: existing.line,
            noteRel: noteReference(existing) ?? undefined,
            id: entryId(existing) ?? undefined,
        };
    }

    await mkdir(store.notesDir, { recursive: true, mode: 0o700 });
    const stamp = minuteStamp();
    const base = `${stamp.slice(0, 10)}-${slugifyTitle(title)}`;
    const ids = new Set(existingEntries.map(entryId));
    let id: MemoId;

    do {
        id = parseMemoId(randomUUID().slice(0, 8))!;
    } while (ids.has(id));

    const metadata: NoteMetadata = { description: title.trim(), id, created: stamp, modified: stamp };
    const body = serializeNote(metadata, `${content.trim()}\n`);

    for (let suffix = 1; ; suffix++) {
        const rel = `notes/${base}${suffix === 1 ? "" : `-${String(suffix)}`}.md`;
        const absolute = join(store.dir, rel);

        try {
            await writeFile(absolute, body, { flag: "wx", mode: 0o600 });
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
            throw error;
        }
        await chmod(absolute, 0o600).catch(() => {});

        return {
            indexLine: noteEntry(rel, metadata).line,
            notePath: absolute,
            noteRel: rel,
            duplicate: false,
            id,
        };
    }
}

/** Core's `appendEntry`, with malformed notes skipped instead of aborting the append. */
export async function appendEntrySafe(store: StorePaths, content: string): Promise<AppendResult> {
    const { catalogue } = await readSafeCatalogue(store);
    const existing = parseEntries(catalogue.text);
    const duplicates = findDuplicates(existing, content);

    if (duplicates.length > 0) return { duplicate: true, line: "", existing: duplicates };

    const line = content.replace(/\s+/g, " ").trim();
    if (line.length === 0) return { duplicate: false, line: "" };

    const stamp = minuteStamp();
    const id = parseMemoId(randomUUID().slice(0, 8))!;
    const meta = `<!-- ${stamp} [${id}] -->`;
    await writeFile(store.memoryFile, `\n${meta}\n${line}\n`, { encoding: "utf8", flag: "a" });

    return { duplicate: false, line, id };
}

/** Core's `forgetEntries`, run on a clean copy and published back to the real store. */
export async function forgetEntriesSafe(store: StorePaths, query: string): Promise<ForgetResult> {
    const scan = await scanNotes(store);
    const q = query.toLowerCase();
    const matchedNotes = new Set(scan.notes
        .filter((note) => note.entry.line.toLowerCase().includes(q) ||
            (note.entry.meta ?? "").toLowerCase().includes(q))
        .map((note) => note.rel));

    return withMirror(store, { copyMemory: true }, async (mirror) => {
        const result = await forgetEntries(mirror, query);

        if (result.recoveryId !== null) {
            await publishRecoveryRecord(store, mirror.recoveryDir, result.recoveryId);
            await syncMemoryIfChanged(store, mirror);
            for (const rel of matchedNotes) {
                await rm(join(store.dir, rel), { force: true });
            }
        }

        return result;
    });
}

/** Core's `updateMemo`, run on a clean copy and published back to the real store. */
export async function updateMemoSafe(
    store: StorePaths,
    id: string,
    content: string,
): Promise<UpdateResult> {
    return withMirror(store, { copyMemory: true }, async (mirror) => {
        const result = await updateMemo(mirror, id, content);

        if (result.status === "updated") {
            await publishRecoveryRecord(store, mirror.recoveryDir, result.recoveryId);
            const noteRel = noteReference(result.entry);
            if (noteRel === null) await syncMemoryIfChanged(store, mirror);
            else await syncNoteFromMirror(store, mirror, noteRel);
        }

        return result;
    });
}

/** Core's `restoreEntry`, run on a clean copy and published back to the real store. */
export async function restoreEntrySafe(
    store: StorePaths,
    recoveryId: string,
): Promise<RestoreResult | null> {
    const recordPath = join(store.recoveryDir, `${recoveryId}.json`);
    if (!existsSync(recordPath)) return null;

    const record = JSON.parse(await readFile(recordPath, "utf8")) as {
        kind?: string;
        noteRel?: string;
        notes?: { rel?: string }[];
    };

    return withMirror(store, { copyMemory: true, recoveryId }, async (mirror) => {
        const result = await restoreEntry(
            { local: mirror, global: mirror },
            recoveryId,
            undefined,
            ["local"],
            undefined,
            async () => ensureStore(store),
        );

        if (result?.status === "restored") {
            if (record.kind === "update") {
                if (typeof record.noteRel === "string") {
                    await syncNoteFromMirror(store, mirror, record.noteRel);
                } else {
                    await syncMemoryIfChanged(store, mirror);
                }
            } else {
                const rels = new Set<string>();
                for (const note of record.notes ?? []) {
                    if (typeof note.rel === "string") rels.add(note.rel);
                }
                for (const entry of result.entries) {
                    const rel = noteReference(entry);
                    if (rel !== null) rels.add(rel);
                }
                for (const rel of rels) await syncNoteFromMirror(store, mirror, rel);
                await syncMemoryIfChanged(store, mirror);
            }
            await rm(recordPath, { force: true });
        }

        return result;
    });
}

/** Stats computed from the catalogue view, so a malformed note counts as a problem instead of an error. */
export async function statFromView(
    store: StorePaths,
    view: { state: SnapshotState; problems: NoteProblem[] },
): Promise<MemoryStat> {
    const text = await readMemoryText(store);
    let recoveryCount = 0;

    try {
        if (existsSync(store.recoveryDir)) {
            recoveryCount = (await readdir(store.recoveryDir)).filter((file) => file.endsWith(".json")).length;
        }
    } catch {
        recoveryCount = 0;
    }

    const notesCount = view.state.notes.length;

    return {
        scope: store.scope,
        path: store.memoryFile,
        exists: existsSync(store.memoryFile) || notesCount > 0 || view.problems.length > 0,
        bytes: Buffer.byteLength(text, "utf8"),
        entries: view.state.facts.length,
        recoveryCount,
        notesCount,
    };
}
