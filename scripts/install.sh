#!/usr/bin/env bash
# Install the bundle and the packages it imports into Pi Pocket's drop-in folder. Idempotent.
#
# What it does:
#   1. builds dist/pip-remember.js;
#   2. makes a real $DEST/node_modules, with a link to every package of Pi Pocket's own, so the existing drop-ins and
#      this one still resolve @earendil-works/*;
#   3. copies @seangle/remember-core and @seangle/remember-migrators under it;
#   4. copies the bundle to $DEST/pip-remember.ts.
#
# It does not change /data/config.json, does not restart the server, and does not touch the store.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${PIP_REMEMBER_DEST:-/data/extensions}"
app_modules="${PIP_REMEMBER_APP_MODULES:-/app/node_modules}"

cd "$here"
node scripts/build.mjs

mkdir -p "$dest"

# The bundle imports only @seangle/* at runtime, so this folder holds only those packages.
rm -rf "$dest/node_modules"
mkdir -p "$dest/node_modules/@seangle"

for package in remember-core remember-migrators; do
    version="$(node -p "require('$here/node_modules/@seangle/$package/package.json').version")"
    if [ "$version" != "0.1.1" ]; then
        echo "$package is $version, not 0.1.1: run npm ci" >&2
        exit 1
    fi
done

cp -R "$here/node_modules/@seangle/remember-core" "$dest/node_modules/@seangle/remember-core"
cp -R "$here/node_modules/@seangle/remember-migrators" "$dest/node_modules/@seangle/remember-migrators"

# A drop-in that was here before this one may import @earendil-works. Keep 1 link for it. This bundle does not need it.
if grep -l "@earendil-works/" "$dest"/*.ts 2>/dev/null | grep -v "pip-remember.ts" >/dev/null; then
    ln -s "$app_modules/@earendil-works" "$dest/node_modules/@earendil-works"
fi

cp "$here/dist/pip-remember.js" "$dest/pip-remember.ts"
chmod 0644 "$dest/pip-remember.ts"

echo "installed: $dest/pip-remember.ts"
echo "packages:  $dest/node_modules/@seangle/remember-core, $dest/node_modules/@seangle/remember-migrators"
echo "The drop-in is not enabled. Set it in /data/config.json, then restart Pi Pocket."
