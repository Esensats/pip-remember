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

# Pi Pocket makes this a link to /app/node_modules. A real folder is needed for @seangle, and it keeps the app's
# packages reachable through links of their own.
if [ -L "$dest/node_modules" ]; then
    rm "$dest/node_modules"
fi
mkdir -p "$dest/node_modules"

for entry in "$app_modules"/*; do
    name="$(basename "$entry")"
    if [ ! -e "$dest/node_modules/$name" ] && [ ! -L "$dest/node_modules/$name" ]; then
        ln -s "$entry" "$dest/node_modules/$name"
    fi
done

for package in remember-core remember-migrators; do
    version="$(node -p "require('$here/node_modules/@seangle/$package/package.json').version")"
    if [ "$version" != "0.1.1" ]; then
        echo "$package is $version, not 0.1.1: run npm ci" >&2
        exit 1
    fi
done

rm -rf "$dest/node_modules/@seangle"
mkdir -p "$dest/node_modules/@seangle"
cp -R "$here/node_modules/@seangle/remember-core" "$dest/node_modules/@seangle/remember-core"
cp -R "$here/node_modules/@seangle/remember-migrators" "$dest/node_modules/@seangle/remember-migrators"

cp "$here/dist/pip-remember.js" "$dest/pip-remember.ts"
chmod 0644 "$dest/pip-remember.ts"

echo "installed: $dest/pip-remember.ts"
echo "packages:  $dest/node_modules/@seangle/remember-core, $dest/node_modules/@seangle/remember-migrators"
echo "The drop-in is not enabled. Set it in /data/config.json, then restart Pi Pocket."
