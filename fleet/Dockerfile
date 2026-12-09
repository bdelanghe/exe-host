# The fleet page host (svc:fleet): server.ts plus the vendored renderer and schema (vendor/, from bdelanghe/home; see vendor.sh). No dependencies to
# install: bun only. Same pinned bun image as chitin and tatami.
FROM oven/bun@sha256:87416c977a612a204eb54ab9f3927023c2a3c971f4f345a01da08ea6262ae30e
WORKDIR /app
COPY server.ts ./
COPY vendor/render.ts vendor/schema-check.ts vendor/fleet-tree.schema.json ./vendor/
CMD ["bun", "server.ts"]
