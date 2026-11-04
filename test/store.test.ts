import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addNote } from "../src/actions.ts";
import { storeFor } from "../src/store.ts";

async function tempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "pip-remember-"));
}

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-C", cwd, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
    });
}

function initRepo(cwd: string): void {
    git(cwd, "init", "-q");
    git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "init");
}

test("a repository uses <root>/.agents/memory, in the working tree", async () => {
    const parent = await tempDir();
    const repo = join(parent, "repo");
    await mkdir(repo);
    initRepo(repo);

    const store = await storeFor(repo);

    assert.equal(store.dir, join(await realpath(repo), ".agents", "memory"));
    assert.equal(store.dir.endsWith(join("repo", ".agents", "memory")), true);
    assert.equal(store.dir.includes("/.git/"), false);
    await rm(parent, { recursive: true, force: true });
});

test("a subfolder uses the store of its repository", async () => {
    const repo = await tempDir();
    const nested = join(repo, "src", "deep");
    await mkdir(nested, { recursive: true });
    initRepo(repo);

    const root = await storeFor(repo);
    const inside = await storeFor(nested);

    assert.equal(inside.dir, root.dir);
    await rm(repo, { recursive: true, force: true });
});

test("a worktree shares the working-tree store of its repository", async () => {
    const repo = await tempDir();
    initRepo(repo);
    const worktree = `${repo}-wt`;
    git(repo, "worktree", "add", "-q", worktree, "-b", "wt");

    const root = await storeFor(repo);
    const shared = await storeFor(worktree);

    assert.equal(shared.dir, root.dir);
    assert.equal(shared.dir.includes("/.git/"), false);
    await rm(repo, { recursive: true, force: true });
    await rm(worktree, { recursive: true, force: true });
});

test("a folder outside git uses its own .agents/memory", async () => {
    const folder = await tempDir();
    const store = await storeFor(folder);

    assert.equal(store.dir, join(await realpath(folder), ".agents", "memory"));
    await rm(folder, { recursive: true, force: true });
});

test("a note makes .agents/ show as untracked in git status", async () => {
    const parent = await tempDir();
    const repo = join(parent, "repo");
    await mkdir(repo);
    git(repo, "init", "-q");

    try {
        const store = await storeFor(repo);
        await addNote(store, "In the tree", "A note in the working tree.");

        const status = git(repo, "status", "--porcelain");
        assert.match(status, /^\?\? \.agents\//m);
    } finally {
        await rm(parent, { recursive: true, force: true });
    }
});
