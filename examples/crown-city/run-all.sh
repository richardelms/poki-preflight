#!/bin/sh
# Checks the four Crown City releases that went through Poki QA, two at a time.
# Usage: run-all.sh <folder holding the release ZIPs>
set -u
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
zips=${1:?"give the folder that holds crown-city-poki-1.0.x-*.zip"}
out="$root/.poki-preflight/crown-city"
mkdir -p "$out"
check() {
  zip=$(ls "$zips"/crown-city-poki-"$1"-single-player-*.zip | grep -v candidate | head -1)
  (cd "$root" && ./node_modules/.bin/tsx src/cli.ts check "$zip" --config "$here/poki-preflight.json" --out "$out/$1" --quiet > /dev/null)
  echo "$1 done (exit $?)"
}
check 1.0.4 & check 1.0.5 & wait
check 1.0.6 & check 1.0.7 & wait
