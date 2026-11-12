#!/usr/bin/env bash
# Install the one-file bundle into Pi Pocket's drop-in folder. Idempotent.
#
# The bundle contains the adapter and both @seangle packages. Only Node's own modules stay external, so no
# node_modules is created beside the drop-in.
#
# It does not change /data/config.json, does not restart the server, and does not touch the store.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${PIP_REMEMBER_DEST:-/data/extensions}"

cd "$here"

# Until @seangle/remember-core 0.2.0 is on npm, package.json links the local checkout through `file:`. The version
# floor below is what the code needs; raise it when the dependency moves back to a registry range.
for package in remember-core remember-migrators; do
    version="$(node -p "require('$here/node_modules/@seangle/$package/package.json').version")"
    if [ "$(printf '%s\n0.2.0\n' "$version" | sort -V | head -1)" != "0.2.0" ]; then
        echo "$package is $version, older than 0.2.0: run npm install" >&2
        exit 1
    fi
done

node scripts/build.mjs

mkdir -p "$dest"
cp "$here/dist/pip-remember.js" "$dest/pip-remember.ts"
chmod 0644 "$dest/pip-remember.ts"

echo "installed: $dest/pip-remember.ts"
echo "1 file, no node_modules. The drop-in is not enabled."
