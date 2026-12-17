/**
 * Types for `@seangle/remember-core` 0.2.0. The published package ships JavaScript only (`exports` has no `types`), so
 * this file declares the part `pip-remember` uses. Mirrors `packages/core/src/*.ts` of agents-remember 0.2.0.
 */
declare module "@seangle/remember-core" {
    export type Scope = "global" | "local";
    export type MemoId = string & { readonly __memoId: unique symbol };

    export function parseMemoId(input: string): MemoId | null;
    export function entryId(entry: MemoryEntry): MemoId | null;
    export function isPinned(entry: MemoryEntry): boolean;
    export function withPin(meta: string | undefined, on: boolean): string | undefined;
    export function noteReference(entry: MemoryEntry): string | null;
    export function findDuplicates(existing: MemoryEntry[], candidate: string): MemoryEntry[];
    export function minuteStamp(date?: Date): string;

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
    export function slugifyTitle(title: string): string;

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
    export function readNoteHeader(path: string): Promise<NoteMetadata | null>;
    export function serializeNote(metadata: NoteMetadata, body: string): string;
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

    export type MemoLookup =
        | {
              status: "found";
              store: StorePaths;
              entry: MemoryEntry;
              text: string;
              start: number;
              end: number;
              noteRel?: string;
              notePath?: string;
              noteText?: string;
          }
        | { status: "error"; message: string };

    export function readMemo(
        stores: Record<Scope, StorePaths>,
        input: string,
        scopes?: Scope[],
    ): Promise<MemoLookup>;

    export type NoteResolution =
        | { status: "found"; store: StorePaths; absPath: string; rel: string }
        | { status: "error"; message: string };

    export function resolveNotePath(
        stores: Record<Scope, StorePaths>,
        input: string,
        scopes?: Scope[],
    ): NoteResolution;

    export type UpdateResult =
        | { status: "updated"; entry: MemoryEntry; recoveryId: string }
        | { status: "unchanged"; entry: MemoryEntry }
        | { status: "error"; message: string };

    export function updateMemo(
        store: StorePaths,
        id: string,
        content: string,
        queue?: MutationQueue,
    ): Promise<UpdateResult>;

    export type RestoreResult =
        | { status: "restored"; scope: Scope; entries: MemoryEntry[] }
        | { status: "error"; message: string };

    export function restoreEntry(
        stores: Record<Scope, StorePaths>,
        recoveryId: string,
        queue?: MutationQueue,
        scopes?: Scope[],
        validateStore?: (store: StorePaths) => string | null,
        prepareStore?: (store: StorePaths) => Promise<void>,
    ): Promise<RestoreResult | null>;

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

    export function readCatalogueWithEntries(store: StorePaths): Promise<Catalogue>;

    export interface Catalogue {
        text: string;
        facts: MemoryEntry[];
        notes: NoteRecord[];
    }

    export interface NestedScanOptions {
        dirName: string;
        depth?: number;
        maxDirectories?: number;
        maxStores?: number;
        budgetMs?: number;
        maxMemoryBytes?: number;
        cacheTtlMs?: number;
        skip?: readonly string[];
        signal?: AbortSignal;
        now?: () => number;
    }

    export interface NestedStore {
        root: string;
        rel: string;
        memoryFile: string;
        facts: number;
        notes: number;
        bytes: number;
    }

    export interface NestedScan {
        stores: NestedStore[];
        visited: number;
        truncated: boolean;
        ms: number;
    }

    export const NESTED_SECTION_HEADER: string;
    export function discoverNestedStores(root: string, options: NestedScanOptions): Promise<NestedScan>;
    export function invalidateNestedScan(root?: string): void;
    export function formatNestedStores(scan: NestedScan, options: { maxChars: number; maxStores?: number }): string;
    export function describeCounts(facts: number, notes: number): string;
    export function nestedBankReminder(rel: string, counts: string): string;

    export interface StateNote {
        id: string;
        rel: string;
        description: string;
        created: string;
        modified: string;
    }

    export interface SnapshotState {
        facts: MemoryEntry[];
        notes: StateNote[];
        nested: { rel: string; facts: number; notes: number }[];
    }

    export function stateFromCatalogue(
        catalogue: Catalogue,
        nested?: NestedScan | NestedStore[],
    ): SnapshotState;
    export function captureState(store: StorePaths, nested?: NestedScan | NestedStore[]): Promise<SnapshotState>;

    export class SnapshotLedger {
        constructor(options?: { maxSessions?: number; maxChars?: number });
        get(session: string): SnapshotState | null;
        has(session: string): boolean;
        text(session: string): string | null;
        freeze(session: string, state: SnapshotState, text?: string, globalText?: string): SnapshotState;
        forget(session: string): void;
        delta(session: string, current: SnapshotState, options?: { globalText?: string }): string;
        readonly size: number;
    }

    export function ensureStoreVersion(
        store: StorePaths,
        options?: { create?: boolean },
    ): Promise<void>;

    export type InitializationResult =
        | { status: "initialized" | "existing" }
        | { status: "error"; message: string };

    export function initializeMemory(store: StorePaths): Promise<InitializationResult>;
}
