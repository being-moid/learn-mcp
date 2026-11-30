import { env } from "cloudflare:workers";
import type { ServerEventBus } from "@modelcontextprotocol/server";
import { AccessService } from "./application/services/access-service";
import { AccountEmails } from "./application/services/account-emails";
import { InvitationEmailConsumer } from "./application/services/invitation-email-consumer";
import { InvitationSignUpService } from "./application/services/invitation-sign-up-service";
import { OutboxRelay } from "./application/services/outbox-relay";
import { MembersService } from "./application/services/members-service";
import { OnboardingService } from "./application/services/onboarding-service";
import { OrganizationChoiceService } from "./application/services/organization-choice-service";
import { RolesService, seedDefaultRoles } from "./application/services/roles-service";
import { SalesService } from "./application/services/sales-service";
import { CompanyService } from "./application/services/company-service";
import { PolicyService } from "./application/services/policy-service";
import { SkillService } from "./application/services/skill-service";
import { DraftService } from "./application/services/draft-service";
import { ImportConsumer } from "./application/services/import-consumer";
import { ImportService } from "./application/services/import-service";
import { ReportService, type ReportRuns } from "./application/services/report-service";
import { EventConsumer } from "./application/services/event-consumer";
import { EventService } from "./application/services/event-service";
import type { EventMessage } from "./domain/events";
import type { CreatedOrder } from "./domain/sales";
import type { EventRepository } from "./domain/ports/persistence/event-repository";
import type { WebhookStore } from "./domain/ports/state/webhook-store";
import { tenantEnvelope, tenantObjectName } from "./domain/tenant";
import { MemoryEventRepository } from "./infrastructure/persistence/memory/memory-event-repository";
import { SqlEventRepository } from "./infrastructure/persistence/neon/sql-event-repository";
import type { SalesReportDependencies } from "./application/services/sales-report-job";
import type { ReportRepository } from "./domain/ports/persistence/report-repository";
import { MemoryReportRepository } from "./infrastructure/persistence/memory/memory-report-repository";
import { SqlReportRepository } from "./infrastructure/persistence/neon/sql-report-repository";
import type { ImportRepository } from "./domain/ports/persistence/import-repository";
import type { ImportQueue } from "./domain/ports/queues/import-queue";
import { MemoryImportRepository } from "./infrastructure/persistence/memory/memory-import-repository";
import { SqlImportRepository } from "./infrastructure/persistence/neon/sql-import-repository";
import type { RateDecision, RateKind } from "./domain/drafts";
import type { ConfirmationSealer } from "./domain/confirmations";
import { HmacConfirmationSealer } from "./infrastructure/auth/hmac-confirmation-sealer";
import { userStateFor } from "./infrastructure/state/state";
import type { PlaybookRepository } from "./domain/ports/persistence/playbook-repository";
import { MemoryPlaybookRepository } from "./infrastructure/persistence/memory/memory-playbook-repository";
import { SqlPlaybookRepository } from "./infrastructure/persistence/neon/sql-playbook-repository";
import { SHARED_SKILLS } from "./presentation/mcp/skills/catalog";
import type { Embedder } from "./domain/retrieval";
import type { PolicyRepository } from "./domain/ports/persistence/policy-repository";
import { TestEmbedder } from "./infrastructure/ai/test-embedder";
import { WorkersAiEmbedder } from "./infrastructure/ai/workers-ai-embedder";
import { MemoryPolicyRepository } from "./infrastructure/persistence/memory/memory-policy-repository";
import { SqlPolicyRepository } from "./infrastructure/persistence/neon/sql-policy-repository";
import type { SettingsRepository } from "./domain/ports/persistence/settings-repository";
import { KvSettingsCache } from "./infrastructure/cache/kv-settings-cache";
import { MemorySettingsRepository } from "./infrastructure/persistence/memory/memory-settings-repository";
import { SqlSettingsRepository } from "./infrastructure/persistence/neon/sql-settings-repository";
import type { Membership } from "./domain/entities/membership";
import type { AuthProvider } from "./domain/ports/auth/auth-provider";
import type { EmailSender } from "./domain/ports/notifications/email-sender";
import type { BusinessDatabaseStatusReader } from "./domain/ports/persistence/business-database-status";
import { readAuthSecret, type AuthSecretBindings } from "./infrastructure/auth/auth-secret";
import type { AuthLifecycle } from "./infrastructure/auth/better-auth";
import { BetterAuthPasswordHasher } from "./infrastructure/auth/better-auth-password-hasher";
import { BetterAuthProvider, type BetterAuthProviderBindings } from "./infrastructure/auth/better-auth-provider";
import { HmacInvitationLinkTokens } from "./infrastructure/auth/hmac-invitation-link-tokens";
import { LogEmailSender } from "./infrastructure/email/log-email-sender";
import { RecordingEmailSender } from "./infrastructure/email/recording-email-sender";
import { ResendEmailSender } from "./infrastructure/email/resend-email-sender";
import { HubEventBus } from "./infrastructure/notifications/event-bus";
import { D1InvitationRepository, D1InvitationStatusReader } from "./infrastructure/persistence/d1/d1-invitation-repository";
import { D1InvitationSignUpRepository } from "./infrastructure/persistence/d1/d1-invitation-sign-up-repository";
import { D1OutboxStore } from "./infrastructure/persistence/d1/d1-outbox-store";
import { D1MembershipReader } from "./infrastructure/persistence/d1/d1-membership-reader";
import { D1RoleRepository } from "./infrastructure/persistence/d1/d1-role-repository";
import { D1TenantRepository } from "./infrastructure/persistence/d1/d1-tenant-repository";
import type { SalesRepository } from "./domain/ports/persistence/sales-repository";
import { FixedDatabaseStatusReader } from "./infrastructure/persistence/memory/fixed-database-status";
import { FixedSalesRepository } from "./infrastructure/persistence/memory/fixed-sales-repository";
import { projectorTransaction } from "./infrastructure/persistence/neon/projector-transaction";
import { routeTenant, type TenantBindings } from "./infrastructure/persistence/neon/tenant-router";
import { D1TenantPlacementReader } from "./infrastructure/persistence/d1/d1-tenant-placement-reader";
import type { TenantContext } from "./domain/tenant";
import { NeonReadModelConsumer, type TransactionFn } from "./infrastructure/readmodel/neon-readmodel-consumer";
import { SqlSalesRepository } from "./infrastructure/persistence/neon/sql-sales-repository";
import { NeonDatabaseStatusReader } from "./infrastructure/persistence/neon/neon-database-status";
import { flat, inSpan, logEvent } from "./infrastructure/observability/telemetry";
import { BillingService, companyMayUse, reportsWithinPlan, UPGRADE_LINK_ACTION, type BillingDependencies } from "./application/services/billing-service";
import { isPlanId } from "./domain/billing";
import { GuardrailError } from "./domain/errors";
import { tenantContext } from "./domain/tenant";
import { BillingWebhookService } from "./application/services/billing-webhook-service";
import type { BillingRepository, BillingWebhookStore, PaymentProvider, UsageMeter } from "./domain/ports/billing/billing";
import { companyObjectName } from "./domain/tenant";
import { KvPlanCache } from "./infrastructure/cache/kv-plan-cache";
import { FakePayments, StripePayments } from "./infrastructure/payments/stripe-payments";
import { MemoryBillingRepository, MemoryBillingWebhookStore } from "./infrastructure/persistence/memory/memory-billing";
import { SqlBillingRepository, SqlBillingWebhookStore } from "./infrastructure/persistence/neon/sql-billing-repository";
import { HyperdriveTenantDatabase } from "./infrastructure/persistence/neon/tenant-database";

// The composition root: the only place that chooses concrete implementations
// for the ports and wires them into services. Everything else depends on the
// interfaces in domain/ports.
//
// To switch authentication or the database for the whole codebase, change the
// class returned below. Nothing else changes.

/** Which authentication implementation the Worker uses. */
export function selectAuthProvider(): AuthProvider {
  // `env` is cast because the test-only secret binding (AUTH_SECRET_FOR_TESTS)
  // exists only in the Vitest config, not in the generated Env type.
  return new BetterAuthProvider(env as unknown as BetterAuthProviderBindings, authLifecycle()); // was: new AnonymousAuthProvider()
}

/**
 * What happens at moments in a user's life (sign-up, new session,
 * connecting), wired to OnboardingService. Better Auth's hooks call this.
 */
function authLifecycle(): AuthLifecycle {
  const memberships = new D1MembershipReader(env.AUTH_DB);
  const tenants = new D1TenantRepository(env.AUTH_DB);
  const choice = new OrganizationChoiceService(memberships);
  const emails = new AccountEmails(selectEmailSender());
  return {
    sendVerificationEmail: (input) => emails.sendVerification(input),
    onboard: async (user, identity) => {
      await new OnboardingService(identity, memberships, tenants).onboard(user);
    },
    onOrganizationCreated: (organizationId) => seedDefaultRoles(new D1RoleRepository(env.AUTH_DB, organizationId)),
    defaultOrganizationFor: (userId) => choice.defaultOrganizationFor(userId),
    mustChooseOrganization: (userId) => choice.mustChoose(userId),
  };
}

/**
 * Which email sender the Worker uses: Resend, with its API key from the
 * Secrets Store. Tests set EMAIL_SENDER_FOR_TESTS (in vitest.config.ts only)
 * and get a recorder instead, so they never send real email.
 */
export function selectEmailSender(): EmailSender {
  const bindings = env as unknown as { EMAIL_SENDER_FOR_TESTS?: string; EMAIL_DELIVERY?: string };
  if (bindings.EMAIL_SENDER_FOR_TESTS === "record") return new RecordingEmailSender();
  // Staging (wrangler.jsonc env.staging) logs instead of sending.
  if (bindings.EMAIL_DELIVERY === "log") return new LogEmailSender();
  return new ResendEmailSender(() => env.RESEND_API_KEY.get(), {
    invitation: env.EMAIL_FROM_INVITATIONS,
    notification: env.EMAIL_FROM_NOTIFICATIONS,
  });
}

/**
 * The outbox relay and its consumers. Each receives events from its own
 * starting point onward: invitation emails from now, the Neon read models
 * from the beginning (the whole history).
 */
export function selectOutboxRelay(): OutboxRelay {
  const consumers = [
    new InvitationEmailConsumer({
      memberships: new D1MembershipReader(env.AUTH_DB),
      invitations: new D1InvitationStatusReader(env.AUTH_DB),
      emails: new AccountEmails(selectEmailSender()),
      tokens: selectInvitationLinkTokens(),
      publicUrl: env.PUBLIC_URL,
    }),
    new NeonReadModelConsumer(selectReadModelTransaction()),
  ];
  // A Worker run may make at most 50 subrequests (each D1 call and each Neon
  // fetch counts one), shared with the request it runs after. Every event a
  // consumer handles costs about two (handling it, then saving its position;
  // skipped events are saved together in one write), so 10 handled events per
  // consumer per run keeps a backlog from hitting the limit; the relay runs
  // after each change (and every minute where a Cron Trigger is allowed).
  return new OutboxRelay(new D1OutboxStore(env.AUTH_DB), consumers, { batchSize: 10 });
}

/**
 * How read-model changes reach Neon. Tests (DATABASE_FOR_TESTS) can't reach
 * a database, so they apply nothing; the projection is tested on its own,
 * and against a real Neon branch by `npm run test:db`.
 */
function selectReadModelTransaction(): TransactionFn {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return async () => {};
  return projectorTransaction(env.HYPERDRIVE_PROJECTOR);
}

/** The secret in invitation links, keyed by the auth secret (Secrets Store; test override in Vitest). */
function selectInvitationLinkTokens(): HmacInvitationLinkTokens {
  return new HmacInvitationLinkTokens(() => readAuthSecret(env as unknown as AuthSecretBindings));
}

/** Joining from an invitation link by choosing a password (the /accept-invitation page). */
export function selectInvitationSignUpService(): InvitationSignUpService {
  return new InvitationSignUpService({
    invitations: new D1InvitationSignUpRepository(env.AUTH_DB),
    tokens: selectInvitationLinkTokens(),
    passwords: new BetterAuthPasswordHasher(),
    memberships: new D1MembershipReader(env.AUTH_DB),
  });
}

/** Decides, on every request, whether an authenticated caller is still a member. */
export function selectAccessService(): AccessService {
  return new AccessService(new D1MembershipReader(env.AUTH_DB), new D1TenantPlacementReader(env.AUTH_DB));
}

/**
 * Which event bus carries change notifications to listening clients. It is
 * created once, with the module-level MCP handler.
 */
export function selectEventBus(): ServerEventBus {
  return new HubEventBus(); // the NotificationHub Durable Object
}

/**
 * The business database: Neon Postgres (D1 stays for auth only). Tests set
 * DATABASE_FOR_TESTS (in vitest.config.ts only) and get a fixed stand-in,
 * because the Workers-runtime tests can't reach a real database.
 */
function selectBusinessDatabaseStatus(tenant: TenantContext): BusinessDatabaseStatusReader {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new FixedDatabaseStatusReader(tenant.tier);
  return new NeonDatabaseStatusReader(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId, tenant.tier);
}

/** The sales data, for one company only: the caller's, in whichever database the router picks for it. */
function selectSalesRepository(tenant: TenantContext): SalesRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new FixedSalesRepository(tenant.orgId);
  // Through Hyperdrive as stockroom_app, every call inside forTenant.
  return new SqlSalesRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** The company's settings, in its own database (as the router picks it). */
function selectSettingsRepository(tenant: TenantContext): SettingsRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemorySettingsRepository(tenant.orgId);
  return new SqlSettingsRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/**
 * The embedding model: bge-m3 through the AI binding. Tests set
 * EMBEDDER_FOR_TESTS (vitest.config.ts only) and get the deterministic test
 * embedder, so they need no network.
 */
export function selectEmbedder(): Embedder {
  const bindings = env as unknown as { EMBEDDER_FOR_TESTS?: string };
  if (bindings.EMBEDDER_FOR_TESTS === "test") return new TestEmbedder();
  return new WorkersAiEmbedder(env.AI);
}

/** The company's policy passages and product embeddings, in its own database. */
function selectPolicyRepository(tenant: TenantContext): PolicyRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryPolicyRepository(tenant.orgId);
  return new SqlPolicyRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** The company's playbook settings, in its own database. */
function selectPlaybookRepository(tenant: TenantContext): PlaybookRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryPlaybookRepository(tenant.orgId);
  return new SqlPlaybookRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** A company's imports, in its own database (the router picks shared or dedicated). */
function selectImportRepository(tenant: Pick<TenantContext, "orgId" | "tier" | "database">): ImportRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryImportRepository(tenant.orgId);
  return new SqlImportRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** The order-imports queue, as the tools send to it. */
function selectImportQueue(): ImportQueue {
  return {
    sendBatch: (messages) =>
      inSpan("queue send order-imports", { "messaging.system": "cloudflare-queues", "messaging.batch.message_count": messages.length }, async () => void (await env.ORDER_IMPORTS.sendBatch(messages.map((body) => ({ body }))))),
  };
}

/**
 * The queue consumer (the Worker's queue() handler). It runs with no request
 * behind it, so it finds each message's company from the message's tenant
 * envelope, its database from organization_database, and re-checks the user's
 * membership in D1 before every batch.
 */
export function selectImportConsumer(): ImportConsumer {
  const placements = new D1TenantPlacementReader(env.AUTH_DB);
  return new ImportConsumer({
    memberships: new D1MembershipReader(env.AUTH_DB),
    repositoryFor: async (orgId) => selectImportRepository({ orgId, ...(await placements.placementOf(orgId)) }),
    log: (entry) => logEvent("warn", "import_queue", flat(entry)),
    allowRows: (orgId, rows) => companyMayUse(orgId, "import_rows", rows, billingDependencies(orgId)),
  });
}

/** A company's reports, in its own database. */
function selectReportRepository(tenant: Pick<TenantContext, "orgId" | "tier" | "database">): ReportRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryReportRepository(tenant.orgId);
  return new SqlReportRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** The sales-report Workflow, as the tools use it. The run's ID is the report's ID. */
function selectReportRuns(): ReportRuns {
  return {
    // One custom span per Workflow call (step 17); the run's own steps show
    // in the Workflow's page in the dashboard, under the same instance ID.
    start: (params) => workflowSpan("create", params.reportId, async () => void (await env.SALES_REPORT.create({ id: params.reportId, params }))),
    status: (id) =>
      workflowSpan("status", id, async () => {
        const s = await (await env.SALES_REPORT.get(id)).status();
        return { status: s.status, error: s.error?.message };
      }),
    approve: (id, approverId) => workflowSpan("approve", id, async () => (await env.SALES_REPORT.get(id)).sendEvent({ type: "approval", payload: { approverId } })),
    confirm: (id, answer) => workflowSpan("confirm", id, async () => (await env.SALES_REPORT.get(id)).sendEvent({ type: "confirmation", payload: answer })),
    terminate: (id) => workflowSpan("terminate", id, async () => (await env.SALES_REPORT.get(id)).terminate()),
  };
}

function workflowSpan<T>(operation: string, instanceId: string, work: () => Promise<T>): Promise<T> {
  return inSpan(`workflow ${operation} sales-report`, { "workflow.name": "sales-report", "workflow.instance_id": instanceId }, work);
}

/** What the Workflow's steps need: the company's database (from organization_database) and D1 memberships. */
export function selectReportDependencies(): SalesReportDependencies {
  const placements = new D1TenantPlacementReader(env.AUTH_DB);
  return {
    repositoryFor: async (orgId) => selectReportRepository({ orgId, ...(await placements.placementOf(orgId)) }),
    memberships: new D1MembershipReader(env.AUTH_DB),
    planAllowsReport: (orgId) => reportsWithinPlan(orgId, billingDependencies(orgId)),
  };
}

/** A company's event log and subscriber index, in its own database. */
function selectEventRepository(tenant: Pick<TenantContext, "orgId" | "tier" | "database">): EventRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryEventRepository(tenant.orgId);
  return new SqlEventRepository(routeTenant(tenant, env as unknown as TenantBindings), tenant.orgId);
}

/** A user's webhook subscriptions: their UserState object in that company (named by tenantObjectName). */
function webhooksFor(orgId: string, userId: string): WebhookStore {
  return env.USER_STATE.get(env.USER_STATE.idFromName(tenantObjectName({ orgId, userId }))) as unknown as WebhookStore;
}

/** Publishes order.created to the events queue, wrapped in the tenant envelope, so create_order never waits on delivery. */
function orderCreatedPublisher(tenant: TenantContext): (order: CreatedOrder) => Promise<void> {
  return async (order) => {
    const message: EventMessage = {
      envelope: tenantEnvelope(tenant),
      // The order is the upstream fact: one order, one event ID, wherever it's seen.
      eventId: `evt_${tenant.orgId}_${order.orderNumber}`,
      name: "order.created",
      data: { orderNumber: order.orderNumber, customer: order.customer, total: order.total, orderDate: order.orderDate },
      occurredAt: new Date().toISOString(),
    };
    await inSpan("queue send events", { "messaging.system": "cloudflare-queues", "stockroom.org": tenant.orgId, "stockroom.event": message.name }, () => env.EVENTS.send(message));
  };
}

/** The events queue consumer: log, then deliver to the company's webhook subscribers. */
export function selectEventConsumer(): EventConsumer {
  const placements = new D1TenantPlacementReader(env.AUTH_DB);
  return new EventConsumer({
    repositoryFor: async (orgId) => selectEventRepository({ orgId, ...(await placements.placementOf(orgId)) }),
    memberships: new D1MembershipReader(env.AUTH_DB),
    webhooksFor,
    log: (entry) => logEvent("warn", "events_queue", flat(entry)),
  });
}

/** Confirmations are sealed with a key derived from the auth secret (Secrets Store; the test value in Vitest). */
function selectConfirmationSealer(): ConfirmationSealer {
  return new HmacConfirmationSealer(() => readAuthSecret(env as unknown as AuthSecretBindings));
}

/** Everything the presentation layer (tools, resources, prompts) may use, for one caller. */
export interface Services {
  /** Who is calling and what their role allows, as checked on this request. */
  caller: Membership;
  /** The request's tenant context (company, user, role, tier), resolved once. */
  tenant: TenantContext;
  /** The business database's status (Neon). */
  businessDatabase: BusinessDatabaseStatusReader;
  /** The caller's company's sales and orders (Neon). */
  sales: SalesService;
  roles: RolesService;
  members: MembersService;
  /** The caller's companies and their company's settings. */
  company: CompanyService;
  /** Search by meaning over the company's policies and products. */
  policies: PolicyService;
  /** The skills served to this caller: shared ones and their company's playbook. */
  skills: SkillService;
  /** The caller's draft order, in their own UserState Durable Object. */
  drafts: DraftService;
  /** Bulk imports the caller starts and checks (step 12). */
  imports: ImportService;
  /** Sales reports built by the Workflow (step 13). */
  reports: ReportService;
  /** Events for the caller's company (step 15). */
  events: EventService;
  /** The caller's rate limits (same object): counts one call of that kind, or refuses it. */
  takeRateToken: (kind: RateKind) => Promise<RateDecision>;
  /** Seals and checks confirmations for destructive tools (step 16). */
  confirmations: ConfirmationSealer;
  /** The company's plan, usage and upgrades (step 20). */
  billing: BillingService;
}

// ---- Billing (step 20) ----

/** A company's billing records: always the shared database (billing is Stockroom's own record of its customers). */
function selectBillingRepository(orgId: string): BillingRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryBillingRepository(orgId);
  return new SqlBillingRepository(new HyperdriveTenantDatabase(env.HYPERDRIVE), orgId);
}

/** The company's usage meter: its own Durable Object, named org:<orgId> from the verified company. */
function companyMeterFor(orgId: string): UsageMeter {
  return env.COMPANY_METER.get(env.COMPANY_METER.idFromName(companyObjectName({ orgId }))) as unknown as UsageMeter;
}

/** Stripe (test mode) once STRIPE_SECRET_KEY is set as a Wrangler secret; tests use a fake. */
function selectPayments(): PaymentProvider {
  const bindings = env as unknown as { PAYMENTS_FOR_TESTS?: string; STRIPE_SECRET_KEY?: string };
  if (bindings.PAYMENTS_FOR_TESTS === "fake") return new FakePayments();
  return new StripePayments(bindings.STRIPE_SECRET_KEY);
}

function billingDependencies(orgId: string): BillingDependencies {
  return {
    repository: selectBillingRepository(orgId),
    meter: companyMeterFor(orgId),
    payments: selectPayments(),
    cache: new KvPlanCache(env.TENANT_CACHE),
    publicUrl: env.PUBLIC_URL,
    links: selectConfirmationSealer(),
  };
}

/**
 * Opens an upgrade link (/billing/checkout?t=...) in the browser: the sealed
 * token names the company, the person and the plan; the person must STILL be
 * an Owner or Admin of that company (asked of D1 now); then a Checkout
 * session is created and recorded for that company, and the browser goes to
 * Stripe. Nothing in the link can pick another company.
 */
export async function openUpgradeLink(token: string, requestId: string): Promise<{ ok: true; url: string } | { ok: false; status: number; message: string }> {
  const opened = await selectConfirmationSealer().open(token);
  if (!opened.ok) return { ok: false, status: 400, message: opened.reason.replace("confirmation", "upgrade link") };
  const { o: orgId, u: userId, t: action, h: planId } = opened.payload;
  if (action !== UPGRADE_LINK_ACTION || !isPlanId(planId)) return { ok: false, status: 400, message: "That isn't an upgrade link this server gave." };
  const membership = await new D1MembershipReader(env.AUTH_DB).find(userId, orgId);
  if (!membership) return { ok: false, status: 403, message: "You're no longer a member of that company, so the link can't be used." };
  const tenant = tenantContext(membership, await new D1TenantPlacementReader(env.AUTH_DB).placementOf(orgId), requestId);
  try {
    const session = await new BillingService(billingDependencies(orgId), tenant).startCheckout(planId);
    return { ok: true, url: session.url };
  } catch (err) {
    if (err instanceof GuardrailError) return { ok: false, status: 409, message: err.message };
    throw err;
  }
}

/** The Stripe webhook: the service identity (stockroom_projector) may only call the two billing functions. */
export function selectBillingWebhookService(): BillingWebhookService {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string; STRIPE_WEBHOOK_SECRET?: string };
  const store: BillingWebhookStore = bindings.DATABASE_FOR_TESTS === "memory" ? new MemoryBillingWebhookStore() : new SqlBillingWebhookStore(env.HYPERDRIVE_PROJECTOR);
  const cache = new KvPlanCache(env.TENANT_CACHE);
  return new BillingWebhookService({
    store,
    secret: bindings.STRIPE_WEBHOOK_SECRET,
    clearPlanCache: (orgId) => cache.clear(orgId),
    log: (entry) => logEvent(entry.stripeWebhook === "rejected" ? "warn" : "info", "stripe_webhook", entry),
  });
}

/**
 * Builds one request's services for the caller's tenant context. Runs once per request (from
 * the MCP handler's factory), so nothing request-shaped lives in module scope,
 * and every repository comes back already scoped to the caller's company.
 */
export function buildServices(tenant: TenantContext): Services {
  const membership = tenant.membership;
  // The caller's own object, named from the verified company and user.
  const userState = userStateFor(env.USER_STATE, tenant);
  const sales = new SalesService(selectSalesRepository(tenant), membership, undefined, orderCreatedPublisher(tenant));
  return {
    caller: membership,
    tenant,
    businessDatabase: selectBusinessDatabaseStatus(tenant),
    // Built for the caller's organization only: it can't reach another's sales.
    sales,
    drafts: new DraftService(userState, sales, membership),
    imports: new ImportService(selectImportRepository(tenant), selectImportQueue(), tenant),
    reports: new ReportService(selectReportRepository(tenant), selectReportRuns(), tenant),
    events: new EventService(selectEventRepository(tenant), webhooksFor(tenant.orgId, tenant.userId), membership),
    takeRateToken: (kind) => userState.takeRateToken(kind),
    // The company's plan and usage (step 20), checked on every tool call.
    billing: new BillingService(billingDependencies(tenant.orgId), tenant),
    confirmations: selectConfirmationSealer(),
    // Built for the caller's organization only: it can't reach another's roles.
    roles: new RolesService(new D1RoleRepository(env.AUTH_DB, membership.organizationId), membership),
    // Built for the caller's company only; settings cached under org:<orgId>:settings.
    company: new CompanyService(
      { memberships: new D1MembershipReader(env.AUTH_DB), settings: selectSettingsRepository(tenant), cache: new KvSettingsCache(env.TENANT_CACHE, tenant) },
      membership,
    ),
    // Built for the caller's company only: searches can't reach another's passages.
    policies: new PolicyService(selectPolicyRepository(tenant), selectEmbedder(), membership),
    // Built for the caller's company only: the playbook is always theirs.
    skills: new SkillService(
      { playbooks: selectPlaybookRepository(tenant), memberships: new D1MembershipReader(env.AUTH_DB), shared: SHARED_SKILLS },
      membership,
    ),
    members: new MembersService(
      {
        memberships: new D1MembershipReader(env.AUTH_DB),
        // Built for the caller's organization only.
        invitations: new D1InvitationRepository(env.AUTH_DB, membership.organizationId),
      },
      membership,
    ),
  };
}
