/**
 * Bundle the drop-in into 1 file. Pi Pocket's packages and the 2 `@seangle` packages stay external: the drop-in's
 * `node_modules` resolves them at load time.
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
    external: [
        "@earendil-works/pi-ai",
        "@earendil-works/pi-durable",
        "@seangle/remember-core",
        "@seangle/remember-migrators",
    ],
    banner: {
        js: "// pip-remember: a Pi Pocket drop-in, bundled from src/ by scripts/build.mjs. Do not edit here.\n",
    },
    legalComments: "none",
    logLevel: "info",
});
