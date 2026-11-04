/**
 * Bundle the drop-in into 1 file. Only the 2 `@seangle` packages stay external: the drop-in's `node_modules` resolves
 * them at load time. Pi Pocket's own packages are type-only imports, so the bundle does not need them.
 */
import { mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });

await build({
    entryPoints: ["src/index.ts"],
    outfile: "dist/pip-remember.js",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    external: ["@seangle/remember-core", "@seangle/remember-migrators"],
    banner: {
        js: "// pip-remember: a Pi Pocket drop-in, bundled from src/ by scripts/build.mjs. Do not edit here.\n",
    },
    legalComments: "none",
    logLevel: "info",
});
