/**
 * Project memory for sessions: 9 tools and the `project_memory` section, in the repository's working tree.
 * The built-in `memory` extension and PiP stay on `pocket.memory`.
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Context } from "@earendil-works/chord";
import type {
    Extension,
    PromptSection,
    ToolExecutionApi,
    ToolExecutionResult,
    ToolRegistration,
} from "@earendil-works/pi-durable";
import { AgentDoc, GenerationTask, ToolTask, hook } from "@earendil-works/pi-durable";
import { discoverNestedStores, type StorePaths } from "@seangle/remember-core";
import { addNote, appendFact, forget, pinFact, restore, revise, search, status, view } from "./actions.ts";
import {
    SECTION_KEY,
    forgetAnnounced,
    nestedReminders,
    noteTouched,
    readView,
    reminderFor,
    renderSection,
} from "./snapshot.ts";
import { CONFIG_DIR, storeFor, withStore } from "./store.ts";

/** The extension API level this module needs: Pi Pocket 0.27.0 loads level 2. */
export const pocketApi = 2;

const NOTE_DESCRIPTION = `Save knowledge that needs more than one line as a note in this repository's project memory. Only its title and path enter the prompt; the body is read on demand. Use it for a decision with its reason, a runbook, or a design note. Kept at once, with no review. Do not store secrets.`;

const APPEND_DESCRIPTION = `Save 1 durable fact, 300 characters at most, in this repository's project memory. Call it when you finish learning something reusable: a command that works, a convention, a decision with its reason, or a quirk that cost you a detour. Kept at once, with no review. Do not store session state or secrets.`;

const SEARCH_DESCRIPTION = `Search this repository's project memory: its facts and the full text of its notes. Run it before you derive the same knowledge again. Read-only.`;

const FORGET_DESCRIPTION = `Remove 1 entry or note by its 8-character id. A recovery record is written, so memory_restore can undo it.`;

const PIN_DESCRIPTION = `Pin or unpin 1 fact by its 8-character id. A pinned fact comes first in the project memory section, so a tight budget cannot drop it; unpin the fact again to release it. The pin is one token in the fact's comment: its timestamp, id and text stay. Repeating the call changes nothing.`;

const STATUS_DESCRIPTION = `Show the project memory store: path, counts, size, the budget and current use of each section, the pinned facts, and the child workspaces that keep a bank of their own. Read-only.`;

const READ_DESCRIPTION = `Read this repository's project memory: with id 1 memo and its note body, with path 1 note file (for example notes/2026-11-01-run.md), with query the matching facts and note titles, with nothing the whole catalogue. Read-only.`;

const UPDATE_DESCRIPTION = `Replace the content of 1 memo by its 8-character id. For a note, give the Markdown body without the frontmatter; the id, path, title and creation date stay, and the last-modified date changes. For a fact, give the replacement line, 300 characters at most. Returns a recovery id.`;

const RESTORE_DESCRIPTION = `Undo 1 forget or update with the recovery id that memory_forget or memory_update returned. It refuses to overwrite a later edit and keeps the recovery record when it cannot restore.`;

type NoteArgs = { title: string; body: string; root?: string };
type AppendArgs = { text: string; root?: string };
type PinArgs = { id: string; on?: boolean; root?: string };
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
    description: "Another workspace instead of this one: absolute, relative to this session, or ~/. The store of its repository is used, and a write creates it. A nested bank path is valid.",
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

const pin: ToolRegistration = {
    name: "memory_pin",
    description: PIN_DESCRIPTION,
    parameters: parameters(
        {
            id: { type: "string", description: "The 8-character id of the fact to pin or unpin." },
            on: { type: "boolean", description: "true pins the fact (the default); false unpins it." },
            root: ROOT_PARAMETER,
        },
        ["id"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { id, on, root } = args as PinArgs;

        try {
            return text(await pinFact(await storeOf(api, context, root), id, on ?? true));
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
        const conversation = String(api.conversationId);
        // Announcements ride with the change block: both belong at the end of the request, never in the section.
        const reminder = [nestedReminders(conversation), reminderFor(conversation)]
            .filter((part) => part !== "")
            .join("\n\n");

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

/** The repository root of each folder this process has seen, so a tool hook spawns no `git` twice. */
const roots = new Map<string, string>();

async function rootOf(cwd: string): Promise<string> {
    const cached = roots.get(cwd);

    if (cached !== undefined) {
        return cached;
    }

    const root = dirname(dirname((await storeFor(cwd)).dir));
    roots.set(cwd, root);

    return root;
}

/** Argument fields that can name a file or a directory a tool is about to touch. */
const PATH_FIELDS = ["path", "file_path", "filePath", "command", "pattern", "folder", "root"];

/**
 * Tell the model about the bank of a child repository it just started touching, once per conversation.
 *
 * A hook that throws blocks the tool call, so every step here is guarded: the notice is advice, never a gate.
 */
const announceNestedBanks = hook(ToolTask, {
    beforeTool: async (call, api, context) => {
        try {
            const args = call.arguments as Record<string, unknown>;
            const values = PATH_FIELDS.map((field) => args[field]).filter(
                (value): value is string => typeof value === "string",
            );

            if (values.length === 0) {
                return undefined;
            }

            const conversation = String(api.conversationId);
            const cwd = (await api.snapshot(AgentDoc, api.conversationId, context))?.cwd ?? process.cwd();
            const root = await rootOf(cwd);
            const name = call.name;
            const readRoot = name.startsWith("memory_") && typeof args.root === "string" ? args.root : "";

            if (readRoot !== "") {
                forgetAnnounced(conversation, readRoot.trim());
            }

            const scan = await discoverNestedStores(root, { dirName: CONFIG_DIR, depth: 2, budgetMs: 40 });
            noteTouched(conversation, scan.stores, values.join("\n"));
        } catch {
            // Advisory only: never block a tool call on it.
        }

        return undefined;
    },
});

/** Build the extension. Pi Pocket calls this once for each load. */
export default function create(): Extension {
    return {
        name: "pip-remember",
        tools: [note, append, pin, find, read, update, remove, undo, show],
        sections: [projectMemory],
        hooks: [rememberChanges, announceNestedBanks],
    };
}
