#!/bin/sh
# Re-vendor the fleet page's shared code from a checkout of bdelanghe/home (private, so the image build cannot fetch it): render.ts (the SAME
# renderer phobos-page uses for the fleet view), schema-check.ts and fleet-tree.schema.json (the payload's spec), and the golden tree from the
# projector's own output. Records the source commit and each file's git blob sha in vendor/VENDORED, which test/vendored.test.ts checks.
# usage: sh fleet/vendor.sh /path/to/home-checkout
set -eu
src=${1:?usage: vendor.sh <home checkout>}; here=$(cd "$(dirname "$0")" && pwd)
cp "$src/programs/phobos-page/render.ts" "$src/programs/phobos-page/schema-check.ts" "$src/programs/phobos-page/fleet-tree.schema.json" "$here/vendor/"
cp "$src/tests/fixtures/phobos-page/fleet-tree.golden.jsonld" "$here/test/"
{
  echo "home $(git -C "$src" rev-parse HEAD)"
  for f in render.ts schema-check.ts fleet-tree.schema.json; do echo "vendor/$f $(git hash-object "$here/vendor/$f")"; done
  echo "test/fleet-tree.golden.jsonld $(git hash-object "$here/test/fleet-tree.golden.jsonld")"
} > "$here/vendor/VENDORED"
