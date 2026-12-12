import assert from "node:assert/strict";
import { test } from "node:test";
import create, { pocketApi } from "../dist/pip-remember.js";

test("the built bundle returns 9 tools and 1 section", () => {
    const host = {};
    const web = {};
    const extension = create(host, web);
    const tools = (extension.tools ?? []).map((tool) => tool.name);
    const sections = (extension.sections ?? []).map((each) => each.key);

    assert.equal(pocketApi, 2);
    assert.equal(extension.name, "pip-remember");
    assert.deepEqual(tools, [
        "memory_note",
        "memory_append",
        "memory_pin",
        "memory_search",
        "memory_read",
        "memory_update",
        "memory_forget",
        "memory_restore",
        "memory_status",
    ]);
    assert.deepEqual(sections, ["project_memory"]);
    console.log(`smoke: ${tools.length} tools, ${sections.length} section: ${tools.join(", ")}`);
});
