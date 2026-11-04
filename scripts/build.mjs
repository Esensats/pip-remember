/**
 * Bundle the drop-in and both `@seangle` packages into 1 file. Only Node's own modules stay external: the drop-in
 * needs no `node_modules` beside it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });

// The leading `/** ... */` comment of the entry is the module's description in the Extensions panel and in the Share
// sheet. esbuild drops ordinary comments, so it goes back as the banner.
const source = await readFile("src/index.ts", "utf8");
const header = /^\s*(\/\*\*[\s\S]*?\*\/)/.exec(source)?.[1];

if (header === undefined) {
    throw new Error("src/index.ts must start with a /** ... */ comment");
}

await build({
    entryPoints: ["src/index.ts"],
    outfile: "dist/pip-remember.js",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    external: ["node:*"],
    banner: {
        js: `${header}\n// pip-remember: bundled from src/ by scripts/build.mjs. Do not edit here.\n`,
    },
    legalComments: "none",
    logLevel: "info",
});

// Turn the Node imports into `process.getBuiltinModule` calls, so the file has no `import` statement at all. Pi Pocket
// loads a drop-in from its own resolver, which does not look beside the file for a package; Node's own modules are
// always there.
const file = "dist/pip-remember.js";
let code = await readFile(file, "utf8");

code = code.replace(/^import \{([^}]*)\} from "(node:[^"]+)";$/gm, (_all, names, specifier) => {
    const names2 = names
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name !== "")
        .map((name) => name.replace(/\s+as\s+/, ": "));

    return `const { ${names2.join(", ")} } = process.getBuiltinModule("${specifier}");`;
});

if (/^import /m.test(code)) {
    throw new Error("the bundle still has an import statement");
}

await writeFile(file, code);
