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
import { CompanyService } from "./application/services/company-service";
import { InventoryService, type PurchaseOrderRuns } from "./application/services/inventory-service";
import { PoDraftService } from "./application/services/po-draft-service";
import type { PurchaseOrderDependencies } from "./application/services/purchase-order-job";
import type { RateDecision, RateKind } from "./domain/drafts";
import type { ConfirmationSealer } from "./domain/confirmations";
import type { Membership } from "./domain/entities/membership";
import type { AuthProvider } from "./domain/ports/auth/auth-provider";
import type { EmailSender } from "./domain/ports/notifications/email-sender";
import type { InventoryRepository } from "./domain/ports/persistence/inventory-repository";
import type { SettingsRepository } from "./domain/ports/persistence/settings-repository";
import type { TenantContext } from "./domain/tenant";
import { readAuthSecret, type AuthSecretBindings } from "./infrastructure/auth/auth-secret";
import type { AuthLifecycle } from "./infrastructure/auth/better-auth";
import { BetterAuthPasswordHasher } from "./infrastructure/auth/better-auth-password-hasher";
import { BetterAuthProvider, type BetterAuthProviderBindings } from "./infrastructure/auth/better-auth-provider";
import { HmacConfirmationSealer } from "./infrastructure/auth/hmac-confirmation-sealer";
import { HmacInvitationLinkTokens } from "./infrastructure/auth/hmac-invitation-link-tokens";
import { KvSettingsCache } from "./infrastructure/cache/kv-settings-cache";
import { LogEmailSender } from "./infrastructure/email/log-email-sender";
import { RecordingEmailSender } from "./infrastructure/email/recording-email-sender";
import { ResendEmailSender } from "./infrastructure/email/resend-email-sender";
import { HubEventBus } from "./infrastructure/notifications/event-bus";
import { inSpan } from "./infrastructure/observability/telemetry";
import { D1InvitationRepository, D1InvitationStatusReader } from "./infrastructure/persistence/d1/d1-invitation-repository";
import { D1InvitationSignUpRepository } from "./infrastructure/persistence/d1/d1-invitation-sign-up-repository";
import { D1MembershipReader } from "./infrastructure/persistence/d1/d1-membership-reader";
import { D1OutboxStore } from "./infrastructure/persistence/d1/d1-outbox-store";
import { D1RoleRepository } from "./infrastructure/persistence/d1/d1-role-repository";
import { D1TenantPlacementReader } from "./infrastructure/persistence/d1/d1-tenant-placement-reader";
import { D1TenantRepository } from "./infrastructure/persistence/d1/d1-tenant-repository";
import { MemoryInventoryRepository } from "./infrastructure/persistence/memory/memory-inventory-repository";
import { MemorySettingsRepository } from "./infrastructure/persistence/memory/memory-settings-repository";
import { SqlInventoryRepository } from "./infrastructure/persistence/neon/sql-inventory-repository";
import { SqlSettingsRepository } from "./infrastructure/persistence/neon/sql-settings-repository";
import { HyperdriveTenantDatabase, type TenantDatabase } from "./infrastructure/persistence/neon/tenant-database";
import { userStateFor } from "./infrastructure/state/state";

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
 * The outbox relay and its consumer: invitation emails. (The sales server
 * also projected auth data into Neon read models; Stockroom Inventory reads
 * memberships from D1 directly, so it has no projector.)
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
  ];
  // A Worker run may make at most 50 subrequests (each D1 call and each Neon
  // fetch counts one), shared with the request it runs after. Every event a
  // consumer handles costs about two (handling it, then saving its position;
  // skipped events are saved together in one write), so 10 handled events per
  // consumer per run keeps a backlog from hitting the limit; the relay runs
  // after each change (and every minute where a Cron Trigger is allowed).
  return new OutboxRelay(new D1OutboxStore(env.AUTH_DB), consumers, { batchSize: 10 });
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
 * The inventory database: Stockroom Inventory's own Neon project, as
 * stockroom_app (no BYPASSRLS), every call inside forTenant. The free plan's
 * Hyperdrive configs are all used by the earlier steps, so the Worker
 * connects with pg directly; NEON_APP_URL (a Wrangler secret, set by
 * db/connect.ts and never printed) is the role's connection string. With a
 * Hyperdrive config, pass its binding here instead: nothing else changes.
 */
function inventoryDatabase(): TenantDatabase {
  const url = (env as unknown as { NEON_APP_URL?: string }).NEON_APP_URL;
  if (!url) throw new Error("NEON_APP_URL isn't set: run db/connect.ts for this environment.");
  return new HyperdriveTenantDatabase({ connectionString: url });
}

function selectInventoryRepository(orgId: string): InventoryRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemoryInventoryRepository(orgId);
  return new SqlInventoryRepository(inventoryDatabase(), orgId);
}

/** The company's settings, in the inventory database. */
function selectSettingsRepository(tenant: TenantContext): SettingsRepository {
  const bindings = env as unknown as { DATABASE_FOR_TESTS?: string };
  if (bindings.DATABASE_FOR_TESTS === "memory") return new MemorySettingsRepository(tenant.orgId);
  return new SqlSettingsRepository(inventoryDatabase(), tenant.orgId);
}

/** The purchase-order Workflow: one run per order, named by the company and the order number. */
function selectPurchaseOrderRuns(orgId: string): PurchaseOrderRuns {
  const id = (poNumber: string) => `${orgId}-${poNumber}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
  return {
    start: (params) =>
      inSpan("workflow create purchase-order", { "workflow.instance_id": id(params.poNumber) }, async () => void (await env.PURCHASE_ORDER.create({ id: id(params.poNumber), params }))),
    notify: (poNumber, event, actorId) =>
      inSpan(`workflow ${event} purchase-order`, { "workflow.instance_id": id(poNumber) }, async () => {
        const run = await env.PURCHASE_ORDER.get(id(poNumber));
        // One event type for every decision, so a waiting step sees whichever comes.
        await run.sendEvent({ type: "decision", payload: { event, actorId } });
      }),
  };
}

/** What the purchase-order Workflow's steps need: the company's inventory and D1 memberships. */
export function selectPurchaseOrderDependencies(): PurchaseOrderDependencies {
  return { repositoryFor: (orgId) => selectInventoryRepository(orgId), memberships: new D1MembershipReader(env.AUTH_DB) };
}

/** Confirmations are sealed with a key derived from the auth secret (Secrets Store; the test value in Vitest). */
function selectConfirmationSealer(): ConfirmationSealer {
  return new HmacConfirmationSealer(() => readAuthSecret(env as unknown as AuthSecretBindings));
}

/** Everything the presentation layer (tools, resources) may use, for one caller. */
export interface Services {
  /** Who is calling and what their role allows, as checked on this request. */
  caller: Membership;
  /** The request's tenant context (company, user, role), resolved once. */
  tenant: TenantContext;
  /** Products, stock, suppliers and purchase orders, for the caller's company only. */
  inventory: InventoryService;
  /** The caller's purchase-order draft, in their own UserState Durable Object (extra 1). */
  poDraft: PoDraftService;
  roles: RolesService;
  members: MembersService;
  /** The caller's companies and their company's settings. */
  company: CompanyService;
  /** The caller's rate limits (same object): counts one call of that kind, or refuses it. */
  takeRateToken: (kind: RateKind) => Promise<RateDecision>;
  /** Seals and checks confirmations for destructive tools (step 16). */
  confirmations: ConfirmationSealer;
}

/**
 * Builds one request's services for the caller's tenant context. Runs once
 * per request (from the MCP handler's factory), so nothing request-shaped
 * lives in module scope, and every repository comes back already scoped to
 * the caller's company.
 */
export function buildServices(tenant: TenantContext): Services {
  const membership = tenant.membership;
  // The caller's own object, named from the verified company and user.
  const userState = userStateFor(env.USER_STATE, tenant);
  const inventory = new InventoryService(selectInventoryRepository(tenant.orgId), selectPurchaseOrderRuns(tenant.orgId), tenant);
  return {
    caller: membership,
    tenant,
    inventory,
    poDraft: new PoDraftService(userState, inventory, membership),
    takeRateToken: (kind) => userState.takeRateToken(kind),
    confirmations: selectConfirmationSealer(),
    roles: new RolesService(new D1RoleRepository(env.AUTH_DB, membership.organizationId), membership),
    company: new CompanyService(
      { memberships: new D1MembershipReader(env.AUTH_DB), settings: selectSettingsRepository(tenant), cache: new KvSettingsCache(env.TENANT_CACHE, tenant) },
      membership,
    ),
    members: new MembersService(
      { memberships: new D1MembershipReader(env.AUTH_DB), invitations: new D1InvitationRepository(env.AUTH_DB, membership.organizationId) },
      membership,
    ),
  };
}
