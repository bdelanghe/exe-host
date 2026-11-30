#!/bin/sh
# Re-vendor the emp-hub page's shared files from a checkout of bdelanghe/home (private, so the image build cannot fetch it): emp-hub.schema.json (the
# payload's spec), schema-check.ts (its checker) and the golden payload (the collector's own output on git-built fixtures). Records the source commit and
# each file's git blob sha in vendor/VENDORED, which test/server.test.ts checks. The renderer (render.ts) is this service's own: nothing else renders the payload.
# usage: sh emp-hub/vendor.sh /path/to/home-checkout
set -eu
src=${1:?usage: vendor.sh <home checkout>}; here=$(cd "$(dirname "$0")" && pwd)
cp "$src/programs/emp-hub/emp-hub.schema.json" "$src/programs/emp-hub/schema-check.ts" "$here/vendor/"
cp "$src/tests/fixtures/emp-hub/golden.json" "$here/test/golden.json"
{
  echo "home $(git -C "$src" rev-parse HEAD)"
  for f in emp-hub.schema.json schema-check.ts; do echo "vendor/$f $(git hash-object "$here/vendor/$f")"; done
  echo "test/golden.json $(git hash-object "$here/test/golden.json")"
} > "$here/vendor/VENDORED"
