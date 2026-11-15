#!/usr/bin/env bash
# Install the published npm release as the Pi Pocket drop-in.
#
# Pi Pocket loads a drop-in as one file in the drop-in folder, and has no npm installer: the published
# `dist/pip-remember.js` *is* the installed file. This script fetches that file from the registry, checks the hash that
# npm publishes for the tarball, and installs it only when the bytes differ, so Pi Pocket does not load the module
# again for nothing.
#
# Usage: bash scripts/install-from-npm.sh [version]   (default: latest)
#        PIP_DROPIN_DIR=/some/folder bash scripts/install-from-npm.sh 0.5.1
set -euo pipefail

NAME="pip-remember"
VERSION="${1:-latest}"
DEST="${PIP_DROPIN_DIR:-/data/extensions}"
TARGET="$DEST/$NAME.ts"
PROVENANCE="$DEST/_$NAME-npm.json"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }

echo "resolving $NAME@$VERSION"
meta="$(curl -fsS "https://registry.npmjs.org/$NAME/$VERSION")"

# Read the three fields this needs, without a JSON tool.
eval "$(
    printf '%s' "$meta" | node -e '
        let raw = "";
        process.stdin.on("data", (chunk) => (raw += chunk)).on("end", () => {
            const meta = JSON.parse(raw);
            const quoted = (value) => JSON.stringify(String(value));
            console.log(`resolved=${quoted(meta.version)}`);
            console.log(`tarball=${quoted(meta.dist.tarball)}`);
            console.log(`integrity=${quoted(meta.dist.integrity)}`);
        });
    '
)"

echo "downloading $tarball"
curl -fsS -o "$work/package.tgz" "$tarball"

# npm's integrity covers the tarball: refuse anything the registry did not publish.
node -e '
    const { createHash } = require("node:crypto");
    const { readFileSync } = require("node:fs");
    const [, expected, file] = process.argv;
    const actual = "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
    if (actual !== expected) {
        console.error(`integrity mismatch:\n  registry ${expected}\n  download ${actual}`);
        process.exit(1);
    }
' "$integrity" "$work/package.tgz"

tar -xzf "$work/package.tgz" -C "$work" "package/dist/$NAME.js"

sha="$(node -e 'const {createHash}=require("node:crypto");const {readFileSync}=require("node:fs");process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"))' "$work/package/dist/$NAME.js")"

if [ -f "$TARGET" ] && [ "$(node -e 'const {createHash}=require("node:crypto");const {readFileSync}=require("node:fs");process.stdout.write(createHash("sha256").update(readFileSync(process.argv[1])).digest("hex"))' "$TARGET")" = "$sha" ]; then
    echo "already installed: $TARGET is npm $NAME@$resolved (sha256 $sha)"
else
    mkdir -p "$DEST"
    install -m 0644 "$work/package/dist/$NAME.js" "$TARGET"
    echo "installed npm $NAME@$resolved -> $TARGET"
fi

node -e '
    const { writeFileSync, mkdirSync } = require("node:fs");
    const { dirname } = require("node:path");
    const [file, name, version, tarball, integrity, sha] = process.argv.slice(1);
    const record = { name, version, tarball, integrity, installedFile: `dist/${name}.js`, sha256: sha, source: "npm registry" };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(record, null, 4) + "\n");
' "$PROVENANCE" "$NAME" "$resolved" "$tarball" "$integrity" "$sha"

echo "source record: $PROVENANCE"
echo "The drop-in is one file; Pi Pocket loads it when it is on, and again after a save."
