/**
 * The project store, and the lock that serialises its writes.
 *
 * The store lives at `<root>/.agents/memory`, in the working tree. The root is the repository's working-tree root: the
 * parent of the git common dir when that dir is named `.git`. A worktree's common dir is the main repository's `.git`, so
 * every worktree uses the same store. A folder outside git uses `<cwd>/.agents/memory`.
 *
 * The global store is out of scope: the built-in `memory` extension and its owner approval are the only writer there.
 */
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import {
    ensureStoreVersion,
    initializeMemory,
    resolveStores,
    type StorePaths,
} from "@seangle/remember-core";

const run = promisify(execFile);
/** The folder under the base that holds `memory/`. */
export const CONFIG_DIR = ".agents";

/** The project store of the folder `cwd`, or of the repository that holds it. Resolution writes nothing. */
export async function storeFor(cwd: string): Promise<StorePaths> {
    const folder = await realpath(cwd).catch(() => resolve(cwd));
    const common = await commonDir(folder);
    const root = common === undefined ? folder : repoRoot(common);
    // `global` is unused: this adapter serves the project scope only.
    return resolveStores(root, join(root, CONFIG_DIR, "global-unused"), CONFIG_DIR).local;
}

/** The working-tree root of a git common dir: its parent when it is named `.git`. */
export function repoRoot(common: string): string {
    return basename(common) === ".git" ? dirname(common) : common;
}

/** The repository's shared git folder (`/repo/.git`), or undefined outside a repository. */
async function commonDir(folder: string): Promise<string | undefined> {
    const absolute = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);

    if (absolute !== undefined) {
        return realpath(absolute).catch(() => resolve(folder, absolute));
    }

    // An older git has no --path-format: the answer may be relative to the folder.
    const plain = await git(folder, ["rev-parse", "--git-common-dir"]);

    if (plain === undefined || plain === "") {
        return undefined;
    }

    return realpath(resolve(folder, plain)).catch(() => resolve(folder, plain));
}

async function git(folder: string, args: string[]): Promise<string | undefined> {
    try {
        const { stdout } = await run("git", ["-C", folder, ...args], { timeout: 10_000 });
        const text = stdout.trim();

        return text === "" ? undefined : text;
    } catch {
        return undefined;
    }
}

/**
 * Run `write` after every earlier call for the same store, and before every later one. The server is 1 process and many
 * sessions share it: a promise chain per store path is enough to keep a read-modify-write whole.
 */
const locks = new Map<string, Promise<unknown>>();

export function withStore<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const previous = locks.get(dir) ?? Promise.resolve();
    const next = previous.then(work, work);

    locks.set(
        dir,
        next.then(
            () => undefined,
            () => undefined,
        ),
    );

    return next;
}

/** Make the store ready for a write: the marker, then `MEMORY.md`. Throws a clear error. */
export async function ensureStore(store: StorePaths): Promise<void> {
    try {
        await ensureStoreVersion(store, { create: true });
    } catch (error) {
        throw storeError(store, error);
    }

    const init = await initializeMemory(store);

    if (init.status === "error") {
        throw storeError(store, init.message);
    }
}

/** Name the store and the reason when a write cannot happen, so the model can tell the person. */
export function storeError(store: StorePaths, error: unknown): Error {
    const text = error instanceof Error ? error.message : String(error);

    if (/EACCES|EPERM|EROFS|permission denied/i.test(text)) {
        return new Error(
            `The project memory store at ${store.dir} is not writable: permission denied.`,
        );
    }

    if (/StoreMigrationRequiredError|no remember\.json/i.test(text)) {
        return new Error(
            `The project memory store at ${store.dir} has content but no remember.json: migrate it before use.`,
        );
    }

    return new Error(`The project memory store at ${store.dir}: ${text}`);
}
