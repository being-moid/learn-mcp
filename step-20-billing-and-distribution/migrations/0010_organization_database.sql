-- Step 07: which database each company's business data lives in (TENANCY.md).
--
--   tier      'shared'    the shared Neon database, kept apart by row-level security
--             'dedicated' the company's own Neon database (the enterprise tier)
--   database  the name of the Hyperdrive binding that reaches it
--
-- No row means shared, so every existing and new company starts on the
-- shared tier without a write. It sits in D1 next to the organization because
-- it's needed before any business query: the tenant module reads it with the
-- membership on every request, so moving a company (after copying its data)
-- is one row and takes effect on the next call.
CREATE TABLE "organization_database" (
  "organizationId" TEXT PRIMARY KEY NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
  "tier"           TEXT NOT NULL CHECK ("tier" IN ('shared', 'dedicated')),
  "database"       TEXT NOT NULL,
  "updatedAt"      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- A dedicated company names its own binding; a shared one uses the shared binding.
  CHECK (("tier" = 'shared') = ("database" = 'HYPERDRIVE'))
);
