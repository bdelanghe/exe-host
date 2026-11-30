# The emp-hub page host (svc:emp-hub): server.ts and render.ts plus the vendored schema and checker (vendor/, from bdelanghe/home; see vendor.sh). No
# dependencies to install: bun only. Same pinned bun image as chitin and fleet.
FROM oven/bun@sha256:87416c977a612a204eb54ab9f3927023c2a3c971f4f345a01da08ea6262ae30e
WORKDIR /app
COPY server.ts render.ts ./
COPY vendor/schema-check.ts vendor/emp-hub.schema.json ./vendor/
CMD ["bun", "server.ts"]
