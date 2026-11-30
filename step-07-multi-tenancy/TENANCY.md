# Tenancy decision record (step 07)

Stockroom serves many companies (tenants) from one deployment: lots of small
distributors on a shared plan, and one large retailer that wants its own
database. This records how their data is kept apart, why, and how it's proved.

## The three isolation models

| | Shared schema + RLS (pool) | Schema per tenant (bridge) | Database or Neon project per tenant (silo) |
| --- | --- | --- | --- |
| **Isolation** | One set of tables; every row carries `org_id`; Postgres policies filter by the company set per transaction. A bug in a policy or a role with BYPASSRLS crosses the line. | Separate tables per company in one database; a wrong `search_path` crosses it. Roles and the database are still shared. | Nothing shared but the code: a query can't reach another company's database without its credentials. |
| **Cost** | Lowest: one database, one compute, one Hyperdrive config. A new company is a row. | Low money, but thousands of schemas strain the catalog, backups and tooling. | Highest per company: a database (and on Neon, possibly a project and compute) each, plus a Hyperdrive config each. |
| **Migrations** | Once. | Once per schema; a failure halfway leaves companies on different versions. | Once per database; needs a runner that walks every tenant database and reports which are behind. |
| **Noisy neighbours** | One busy company slows everyone; handled with per-company limits. | Same database, same problem. | Contained: its own compute (as its own Neon project) or at least its own database. |
| **Backups and restore** | Whole database only; restoring one company means pulling its rows out of a copy. | Per schema is possible but awkward. | Per company, cleanly; Neon branches give point-in-time copies. |
| **Compliance and data residency** | Hard to promise "your data is in its own place". | Partly. | Easy to promise, audit and delete; can live in another region as its own project. |
| **Closing a company** | Delete its rows (every table, children first). | Drop the schema. | Drop the database. |

## Decision

- **Shared tier (default): shared schema with row-level security.** Most
  companies are small, cost must stay near zero per company, and step 06
  already forces RLS on every business table with a least-privilege role and
  one `forTenant` helper. The application's own `org_id` filters stay as the
  first guard.
- **Enterprise tier: a dedicated Neon database.** For the retailer that pays
  for it or must comply: its own database (`stockroom_enterprise` on the
  step-07 branch), reached through its own Hyperdrive config, with the same
  numbered migrations. RLS stays on there too, so the same code and the same
  `forTenant` run unchanged; isolation no longer depends on it.
- **Not chosen: schema per tenant.** It has the migration pain of silos
  without their isolation or compliance story.
- On a paid Neon plan the enterprise database would become its own Neon
  project (own compute and region). For this bootcamp a separate database
  shows the routing and migration problems at no extra cost.

## Where the tier lives

D1 table `organization_database` (auth data, next to the organization):
`organization_id`, `tier` (`shared` or `dedicated`) and `database` (the name
of the Hyperdrive binding). No row means shared. It's read with the
membership on every request, so moving a company is one row (after its data
is copied) and takes effect on the next call.

## Every place the server touches company data, and how it gets the tenant

The tenant context `{ orgId, userId, role, tier }` is resolved once per request
from the verified token plus the membership table (which re-checks membership
and the current role), then handed to everything below. No tool, resource or
prompt takes a company or user ID as input.

| Place | Tenant from | How it's scoped |
| --- | --- | --- |
| Sales tools (`describe_schema`, `answer_business_question`, `compare_designs`) | tenant context | repository built for `orgId`, router picks the database, `forTenant` sets RLS |
| Order tools (`list_orders`, `get_sales_summary`, `create_order`) | tenant context | same |
| `database_status` | tenant context | runs on the company's own database (shared or dedicated) |
| Company tools (`list_my_companies`, `get_company_settings`, `update_company_settings`) | tenant context | settings row under RLS in the company's database; cached in KV under `org:<orgId>:settings` |
| Member and role tools (`list_company_members`, `invite_member`, `remove_member`, roles) | tenant context | D1 repositories built for `orgId`; permission checked on the current role |
| Workers KV (settings cache) | tenant context | every key built by `tenantKey(ctx, ...)`, which starts `org:<orgId>:` |
| Durable Object (`NotificationHub`) | verified principal | named by `tenantObjectName(ctx)`: `org:<orgId>:user:<userId>` |
| Outbox relay and read models | the event itself (written by D1 triggers) | runs as `stockroom_projector` with no user behind it; read models are copies of auth data, not business rows |
| Background work (queues, Workflows, tasks, events in steps 12 to 15) | `TenantEnvelope { orgId, userId, requestId }` | the handler re-checks membership before acting |
| Logs | tenant context | no rows or Postgres error details in logs (code and constraint only); `orgId` may appear as a field, never row values |
| Resources and prompts | none in this server since step 05 | if added, they get the tenant context like tools |

## Live companies on step 07

| Company | Tier | Database |
| --- | --- | --- |
| Moid's company | shared | `neondb` (with RLS), through `HYPERDRIVE` |
| Kevin's company | dedicated | `stockroom_enterprise`, through `HYPERDRIVE_ENTERPRISE` |

`database_status` reports each caller's tier and `current_database()`, which
is how to confirm where a company's queries went.

## Test results (1 December 2026)

Two halves, so each runs where it can be real:

**`test/tenancy/cross-tenant.test.ts`** (`npm test`, Workers runtime, real
auth and access checks, stand-in business database). Company A shared,
company B dedicated. 10 of 10 pass:

| Attempt | Result |
| --- | --- |
| A tool input that names a company, tenant or user (every tool scanned) | none exists |
| Routing from a request | refused: the tier comes from D1, `database_status` shows shared for A, dedicated for B |
| `orgId` / `organization_id` / `company` arguments naming B | ignored: the answer is A's |
| A changes settings, B reads them (database and KV) | B still has the defaults; KV keys are `org:<A>:settings` and `org:<B>:settings` |
| A member changes settings | refused: needs `settings:manage` |
| A's admin removes or re-roles B's member (by email) | refused: "not a member of your organization" |
| A switches to B (set-active, picker) | refused: no token for B is issued |
| `list_my_companies` | shows only A's companies, and says to reconnect to switch |
| A demoted admin calls an admin tool with the same token | refused on the next call |
| A removed member calls any tool with an unexpired token | HTTP 403 `not_a_member` before any tool runs |

**`test-db/tenancy.db.ts` and `test-db/data-matrix.db.ts`** (`npm run test:db`,
real SQL on Neon's `step-07-dev`, as `stockroom_app` under RLS). 39 of 39
database tests pass, including:

| Attempt | Result |
| --- | --- |
| Both tenant databases on the same migrations | yes (0001 to 0009) |
| Every one of A's tools (shared database) | never returns B's rows |
| B's tools (dedicated database) | see only B |
| A company sent to the wrong database | finds nothing: its rows aren't there |
| A query with no WHERE inside the dedicated database | RLS shows only B (the demo rows there stay hidden) |
| Settings | per company, in each company's own database |
| Guessed order IDs | no tool takes an order ID; create_order with another company's customer or product gets the same "not found" as a made-up one |
| The data matrix (database alone, code alone, positive) | no leak; catches all three planted bugs |

Not covered here: per-company single sign-on (optional prompt 6, not built).
