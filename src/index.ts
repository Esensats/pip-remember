/**
 * pip-remember: a Pi Pocket drop-in. It gives a session 5 tools and 1 prompt section for the memory of the repository
 * it works in.
 *
 * Scope: the project store only. The global store `~/.pi/agent/memory` belongs to the built-in `memory` extension and
 * its owner approval. This module never reads or writes it, and it never writes a pending queue: a session's note is
 * kept at once, with no review.
 *
 * The extension, its tools, and its section are plain objects. The bundle imports only the 2 `@seangle` packages at
 * runtime, so it does not need Pi Pocket's `node_modules` beside it.
 */
import type { Context } from "@earendil-works/chord";
import type {
    Extension,
    PromptSection,
    ToolExecutionApi,
    ToolExecutionResult,
    ToolRegistration,
} from "@earendil-works/pi-durable";
import { readCatalogue, type StorePaths } from "@seangle/remember-core";
import { addNote, appendFact, forget, search, sectionText, status } from "./actions.ts";
import { storeFor, withStore } from "./store.ts";

/** The extension API level this module needs: Pi Pocket 0.27.0 loads level 2. */
export const pocketApi = 2;

const NOTE_DESCRIPTION = `Keep a Markdown note in this repository's memory store, under .agents/memory in the working tree. Use it for knowledge that will matter in later sessions here. It is kept at once, with no review. Do not store secrets.`;

const APPEND_DESCRIPTION = `Append 1 fact, 300 characters at most, to this repository's MEMORY.md, under .agents/memory in the working tree. It is kept at once, with no review. Do not store secrets.`;

const SEARCH_DESCRIPTION = `Search this repository's memory: its facts and the bodies of its notes. Read-only.`;

const FORGET_DESCRIPTION = `Remove 1 entry or note from this repository's memory by its 8-character id. A recovery record is written. Do not use it for the global memory.`;

const STATUS_DESCRIPTION = `Show this repository's memory store: the path, counts, the size of MEMORY.md, and the prompt cap. Read-only.`;

type NoteArgs = { title: string; body: string };
type AppendArgs = { text: string };
type SearchArgs = { query: string };
type ForgetArgs = { id: string };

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

async function storeOf(api: ToolExecutionApi, context: Context): Promise<StorePaths> {
    const cwd = (await api.agent(context)).cwd;

    if (cwd === undefined) {
        throw new Error("This session has no working folder, so its project memory cannot be found.");
    }

    return storeFor(cwd);
}

const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });

const note: ToolRegistration = {
    name: "memory_note",
    description: NOTE_DESCRIPTION,
    parameters: parameters(
        {
            title: { type: "string", description: "A short title, 1 to 200 characters." },
            body: { type: "string", description: "The note, in Markdown." },
        },
        ["title", "body"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { title, body } = args as NoteArgs;

        try {
            const result = await addNote(await storeOf(api, context), title, body);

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
        { text: { type: "string", description: "One fact, 300 characters at most." } },
        ["text"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { text: entry } = args as AppendArgs;

        try {
            const result = await appendFact(await storeOf(api, context), entry);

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
        { query: { type: "string", description: "Words to look for in facts and note bodies." } },
        ["query"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { query } = args as SearchArgs;

        try {
            return text(await search(await storeOf(api, context), query));
        } catch (error) {
            return failure(error);
        }
    },
};

const remove: ToolRegistration = {
    name: "memory_forget",
    description: FORGET_DESCRIPTION,
    parameters: parameters(
        { id: { type: "string", description: "The 8-character id of an entry or a note." } },
        ["id"],
    ),
    replay: "safe",
    execute: async (args, api, context) => {
        const { id } = args as ForgetArgs;

        try {
            return text(await forget(await storeOf(api, context), id));
        } catch (error) {
            return failure(error);
        }
    },
};

const show: ToolRegistration = {
    name: "memory_status",
    description: STATUS_DESCRIPTION,
    parameters: parameters({}, []),
    replay: "safe",
    execute: async (_args, api, context) => {
        try {
            return text(await status(await storeOf(api, context)));
        } catch (error) {
            return failure(error);
        }
    },
};

const projectMemory: PromptSection = {
    key: "project_memory",
    render: async (input) => {
        const cwd = input.agent.cwd;

        if (cwd === undefined) {
            return undefined;
        }

        const store = await storeFor(cwd);

        return withStore(store.dir, async () => {
            try {
                return sectionText(await readCatalogue(store));
            } catch {
                // A store that cannot be read leaves the section out; `memory_status` says why.
                return undefined;
            }
        });
    },
};

/** Build the extension. Pi Pocket calls this once for each load. */
export default function create(): Extension {
    return {
        name: "pip-remember",
        tools: [note, append, find, remove, show],
        sections: [projectMemory],
    };
}
