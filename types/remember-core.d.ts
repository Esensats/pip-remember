/**
 * Types for `@seangle/remember-core` 0.1.1. The published package ships JavaScript only (`exports` has no `types`), so
 * this file declares the part `pip-remember` uses. Mirrors `packages/core/src/*.ts` of agents-remember 0.1.1.
 */
declare module "@seangle/remember-core" {
    export type Scope = "global" | "local";
    export type MemoId = string & { readonly __memoId: unique symbol };

    export function parseMemoId(input: string): MemoId | null;
    export function entryId(entry: MemoryEntry): MemoId | null;
    export function noteReference(entry: MemoryEntry): string | null;

    export interface StorePaths {
        scope: Scope;
        dir: string;
        memoryFile: string;
        recoveryDir: string;
        notesDir: string;
    }

    export interface MemoryEntry {
        meta?: string;
        line: string;
    }

    export function resolveStores(
        cwd: string,
        globalDir: string,
        configDirName: string,
    ): Record<Scope, StorePaths>;
    export function parseEntries(text: string): MemoryEntry[];
    export function serializeEntries(entries: MemoryEntry[]): string;
    export function readMemoryText(store: StorePaths): Promise<string>;

    export interface NoteMetadata {
        description: string;
        id: MemoId;
        created: string;
        modified: string;
    }

    export interface NoteRecord {
        entry: MemoryEntry;
        rel: string;
        path: string;
        metadata: NoteMetadata;
    }

    export function noteEntry(rel: string, metadata: NoteMetadata): MemoryEntry;
    export function readNotes(store: StorePaths): Promise<NoteRecord[]>;
    export function readCatalogue(store: StorePaths): Promise<string>;

    export interface AppendResult {
        duplicate: boolean;
        line: string;
        existing?: MemoryEntry[];
        id?: MemoId;
    }

    export function appendEntry(store: StorePaths, content: string): Promise<AppendResult>;

    export interface ForgetResult {
        removed: MemoryEntry[];
        recoveryId: string | null;
    }

    type MutationQueue = <T>(path: string, operation: () => Promise<T>) => Promise<T>;

    export function forgetEntries(
        store: StorePaths,
        query: string,
        queue?: MutationQueue,
    ): Promise<ForgetResult>;

    export interface MemoryStat {
        scope: Scope;
        path: string;
        exists: boolean;
        bytes: number;
        entries: number;
        recoveryCount: number;
        notesCount: number;
    }

    export function statMemory(store: StorePaths): Promise<MemoryStat>;

    export interface NoteResult {
        indexLine: string;
        notePath?: string;
        noteRel?: string;
        duplicate: boolean;
        existing?: MemoryEntry[];
        id?: MemoId;
    }

    export function writeNote(
        store: StorePaths,
        title: string,
        content: string,
        slug?: string,
    ): Promise<NoteResult>;

    export interface SearchHit {
        scope: Scope;
        file: string;
        line: string;
        meta?: string;
        id?: MemoId;
        score: number;
        matchLines: number;
    }

    export function searchStores(
        stores: Record<Scope, StorePaths>,
        query: string,
        scopes: Scope[],
        limit?: number,
    ): Promise<SearchHit[]>;

    export function middleTruncate(text: string, maxChars: number): string;

    export function ensureStoreVersion(
        store: StorePaths,
        options?: { create?: boolean },
    ): Promise<void>;

    export type InitializationResult =
        | { status: "initialized" | "existing" }
        | { status: "error"; message: string };

    export function initializeMemory(store: StorePaths): Promise<InitializationResult>;
}
