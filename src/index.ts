/**
 * Project memory for sessions: 8 tools and the `project_memory` section, in the repository's working tree.
 * The built-in `memory` extension and PiP stay on `pocket.memory`.
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Context } from "@earendil-works/chord";
import type {
    Extension,
    PromptSection,
    ToolExecutionApi,
    ToolExecutionResult,
    ToolRegistration,
} from "@earendil-works/pi-durable";
import { GenerationTask, hook } from "@earendil-works/pi-durable";
import type { StorePaths } from "@seangle/remember-core";
import { addNote, appendFact, forget, restore, revise, search, status, view } from "./actions.ts";
import { SECTION_KEY, readView, reminderFor, renderSection } from "./snapshot.ts";
import { storeFor, withStore } from "./store.ts";

/** The extension API level this module needs: Pi Pocket 0.27.0 loads level 2. */
export const pocketApi = 2;

const NOTE_DESCRIPTION = `Keep a Markdown note in this repository's memory store, under .agents/memory in the working tree. Use it for knowledge that will matter in later sessions here. Give root to keep it in another workspace's store instead, such as one of the nested banks listed above; that store is created if it does not exist yet. It is kept at once, with no review. Do not store secrets.`;

const APPEND_DESCRIPTION = `Append 1 fact, 300 characters at most, to this repository's MEMORY.md, under .agents/memory in the working tree. Give root to append to another workspace's store instead, such as one of the nested banks listed above. It is kept at once, with no review. Do not store secrets.`;

const SEARCH_DESCRIPTION = `Search this repository's memory: its facts and the bodies of its notes. Give root to search another workspace, such as one of the nested banks listed above. Read-only.`;

const FORGET_DESCRIPTION = `Remove 1 entry or note from this repository's memory by its 8-character id. Give root for another workspace's store. A recovery record is written. Do not use it for the global memory.`;

const STATUS_DESCRIPTION = `Show this repository's memory store: the path, counts, the size of MEMORY.md, the prompt cap, and the child workspaces that keep a bank of their own. Give root to inspect another workspace. Read-only.`;

const READ_DESCRIPTION = `Read this repository's memory. Give id for one memo together with its note body, path for one note file (for example notes/2026-11-01-run.md), query to filter facts and note titles, or nothing for the whole catalogue. Give root to read another workspace, such as one of the nested banks listed above. Read-only.`;

const UPDATE_DESCRIPTION = `Replace the content of 1 memo, by its 8-character id. For a note, give the Markdown body without the frontmatter; the id, path, title, and creation date stay, and the last-modified date changes. For a fact, give the replacement line, 300 characters at most. Give root for another workspace's store. Returns a recovery id.`;

const RESTORE_DESCRIPTION = `Undo 1 forget or update with the recovery id that memory_forget or memory_update returned, and give the same root that change used. It refuses to overwrite a later edit and keeps the recovery record when it cannot restore.`;

type NoteArgs = { title: string; body: string; root?: string };
type AppendArgs = { text: string; root?: string };
type SearchArgs = { query: string; root?: string };
type ForgetArgs = { id: string; root?: string };
type ReadToolArgs = { id?: string; path?: string; query?: string; root?: string };
type UpdateArgs = { id: string; content: string; root?: string };
type RestoreArgs = { recoveryId: string; root?: string };

/** A JSON schema for a tool's arguments, as `ToolRegistration` expects it. */
function parameters(
    properties: Record<string, unknown>,
    required: string[],
): ToolRegistration["parameters"] {
    return {
        type: "object",
        properties,
        required,
        additionalProperties: false,
    } as ToolRegistration["parameters"];
}

function failure(error: unknown): ToolExecutionResult {
    const text = error instanceof Error ? error.message : String(error);

    return { output: [{ type: "text", text }], isError: true };
}

/** `~` and `~/x`, as the shell writes them. */
function expandHome(input: string): string {
    if (input === "~") return homedir();
    if (input.startsWith("~/")) return join(homedir(), input.slice(2));
    return input;
}

/**
 * The store of this session's repository, or of `root` when one is given.
 *
 * `root` is for reading another workspace, including a child workspace of this one: the same resolution a session
 * started there would use, so a subfolder lands on its repository's store. Reads only; the write tools always use the
 * session's own store.
 */
async function storeOf(api: ToolExecutionApi, context: Context, root?: string): Promise<StorePaths> {
    const cwd = (await api.agent(context)).cwd;

    if (cwd === undefined) {
        throw new Error("This session has no working folder, so its project memory cannot be found.");
    }

    if (root === undefined || root.trim() === "") {
        return storeFor(cwd);
    }

    const target = resolve(cwd, expandHome(root.trim()));
    let info;

    try {
        info = await stat(target);
    } catch {
        throw new Error(`Root not found: ${target}`);
    }

    if (!info.isDirectory()) {
        throw new Error(`Root is not a directory: ${target}`);
    }

    return storeFor(target);
}

/** `root`: another workspace's store instead of this one. */
const ROOT_PARAMETER = {
    type: "string",
    description: "Use another workspace instead of this one: a directory, absolute, relative to this session, or ~/path. Its repository's store is used, the same store a session started there would read and write.",
} as const;

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

const note: ToolRegistration = {
    name: "memory_note",
    description: NOTE_DESCRIPTION,
    parameters: parameters(
        {
            title: { type: "string", description: "A short title, 1 to 200 characters." },
            body: { type: "string", description: "The note, in Markdown." },
            root: ROOT_PARAMETER,
        },
        ["title", "body"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { title, body, root } = args as NoteArgs;

        try {
            const result = await addNote(await storeOf(api, context, root), title, body);

            return {
                output: [{ type: "text", text: result.text }],
                details: { id: result.id, path: result.path, duplicate: result.duplicate },
            };
        } catch (error) {
            return failure(error);
        }
    },
};

const append: ToolRegistration = {
    name: "memory_append",
    description: APPEND_DESCRIPTION,
    parameters: parameters(
        {
            text: { type: "string", description: "One fact, 300 characters at most." },
            root: ROOT_PARAMETER,
        },
        ["text"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { text: entry, root } = args as AppendArgs;

        try {
            const result = await appendFact(await storeOf(api, context, root), entry);

            return {
                output: [{ type: "text", text: result.text }],
                details: { id: result.id, duplicate: result.duplicate },
            };
        } catch (error) {
            return failure(error);
        }
    },
};

const find: ToolRegistration = {
    name: "memory_search",
    description: SEARCH_DESCRIPTION,
    parameters: parameters(
        {
            query: { type: "string", description: "Words to look for in facts and note bodies." },
            root: ROOT_PARAMETER,
        },
        ["query"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { query, root } = args as SearchArgs;

        try {
            return text(await search(await storeOf(api, context, root), query));
        } catch (error) {
            return failure(error);
        }
    },
};

const remove: ToolRegistration = {
    name: "memory_forget",
    description: FORGET_DESCRIPTION,
    parameters: parameters(
        {
            id: { type: "string", description: "The 8-character id of an entry or a note." },
            root: ROOT_PARAMETER,
        },
        ["id"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { id, root } = args as ForgetArgs;

        try {
            return text(await forget(await storeOf(api, context, root), id));
        } catch (error) {
            return failure(error);
        }
    },
};

const show: ToolRegistration = {
    name: "memory_status",
    description: STATUS_DESCRIPTION,
    parameters: parameters({ root: ROOT_PARAMETER }, []),
    replay: "safe",
    execute: async (args, api, context) => {
        try {
            return text(await status(await storeOf(api, context, (args as { root?: string }).root)));
        } catch (error) {
            return failure(error);
        }
    },
};

/**
 * The section is rendered once per conversation and then held byte-identical, because the system prompt is the first
 * bytes of every request: re-rendering after a write would throw away the provider's cached prefix. A later change is
 * a `<system_reminder>` at the end of the request, appended by the `beforeRequest` hook below.
 */
const read: ToolRegistration = {
    name: "memory_read",
    description: READ_DESCRIPTION,
    parameters: parameters(
        {
            id: { type: "string", description: "The 8-character id of an entry or a note; returns its note body too." },
            path: { type: "string", description: "A note path inside the store, for example notes/2026-11-01-run.md." },
            query: { type: "string", description: "Words to look for in facts and note titles." },
            root: ROOT_PARAMETER,
        },
        [],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        try {
            const { root, ...rest } = args as ReadToolArgs;

            return text(await view(await storeOf(api, context, root), rest));
        } catch (error) {
            return failure(error);
        }
    },
};

const update: ToolRegistration = {
    name: "memory_update",
    description: UPDATE_DESCRIPTION,
    parameters: parameters(
        {
            id: { type: "string", description: "The 8-character id of the entry or note to replace." },
            content: { type: "string", description: "The replacement fact line, or the full Markdown body of a note without frontmatter." },
            root: ROOT_PARAMETER,
        },
        ["id", "content"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { id, content, root } = args as UpdateArgs;

        try {
            return text(await revise(await storeOf(api, context, root), id, content));
        } catch (error) {
            return failure(error);
        }
    },
};

const undo: ToolRegistration = {
    name: "memory_restore",
    description: RESTORE_DESCRIPTION,
    parameters: parameters(
        {
            recoveryId: { type: "string", description: "The 8-character recovery id from memory_forget or memory_update." },
            root: ROOT_PARAMETER,
        },
        ["recoveryId"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { recoveryId, root } = args as RestoreArgs;

        try {
            return text(await restore(await storeOf(api, context, root), recoveryId));
        } catch (error) {
            return failure(error);
        }
    },
};

const projectMemory: PromptSection = {
    key: SECTION_KEY,
    render: async (input) => {
        const cwd = input.agent.cwd;

        if (cwd === undefined) {
            return undefined;
        }

        const store = await storeFor(cwd);

        return withStore(store.dir, async () => {
            try {
                const view = await readView(store);
                return renderSection(String(input.conversationId), store.dir, view, input.shown[SECTION_KEY]);
            } catch {
                // A store that cannot be read leaves the section out; `memory_status` says why.
                return undefined;
            }
        });
    },
};

/** The change block of this request only: nothing is stored, so nothing is sent twice. */
const rememberChanges = hook(GenerationTask, {
    beforeRequest: async (request, api) => {
        const reminder = reminderFor(String(api.conversationId));

        if (reminder === "") {
            return undefined;
        }

        return {
            messages: [
                ...request.messages,
                { role: "user", content: reminder, timestamp: Date.now() },
            ],
        };
    },
});

/** Build the extension. Pi Pocket calls this once for each load. */
export default function create(): Extension {
    return {
        name: "pip-remember",
        tools: [note, append, find, read, update, remove, undo, show],
        sections: [projectMemory],
        hooks: [rememberChanges],
    };
}
