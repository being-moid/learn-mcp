import { can } from "../../domain/entities/membership";
import type { ImportMessage } from "../../domain/imports";
import type { ImportRepository } from "../../domain/ports/persistence/import-repository";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import { parseTenantEnvelope } from "../../domain/tenant";

// The queue consumer for bulk imports (step 12). Messages arrive in batches,
// at least once, possibly long after the import was started, so for EACH
// message, before writing anything:
//
//   1. read the tenant envelope (company, user, request) and refuse a
//      malformed one;
//   2. check the import exists in that company and was started by that user;
//   3. re-check in the database that the user is STILL a member of the
//      company with a role that may record orders (sales:write). If not, the
//      import is marked refused with the reason and nothing more is written:
//      a user removed mid-import stops it at the next batch;
//   4. (step 20) count the batch's rows against the company's plan as it is
//      now: after a cancellation or past the month's limit, the import is
//      marked refused with the reason;
//   5. apply each row exactly once (ImportRepository.applyRow), through the
//      tenant router and row-level security.
//
// Which failures retry: anything that might work next time (the database or
// D1 unreachable) calls retry(), and after max_retries the message goes to
// the dead-letter queue. A row's own problem (unknown customer) is recorded
// as a failed row, and a refusal or a malformed message is acknowledged:
// retrying them would only fail again.

export interface QueueMessage {
  body: unknown;
  ack(): void;
  retry(): void;
}

export interface ImportConsumerDependencies {
  memberships: MembershipReader;
  /** The company's import repository, in whichever database the router picks for it. */
  repositoryFor(organizationId: string): Promise<ImportRepository>;
  log?: (entry: Record<string, unknown>) => void;
  /**
   * The run-time plan check (step 20): counts the batch's rows against the
   * company's plan as it is now. A refusal stops the import like a removal.
   */
  allowRows?(organizationId: string, rows: number): Promise<{ allowed: true } | { allowed: false; reason: string }>;
}

export class ImportConsumer {
  constructor(private readonly deps: ImportConsumerDependencies) {}

  async process(messages: readonly QueueMessage[]): Promise<void> {
    for (const message of messages) {
      try {
        await this.processOne(message.body as Partial<ImportMessage>);
        message.ack();
      } catch (err) {
        if (err instanceof Unprocessable) {
          this.deps.log?.({ importQueue: "dropped", reason: err.message });
          message.ack();
        } else {
          this.deps.log?.({ importQueue: "retry", error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
          message.retry();
        }
      }
    }
  }

  private async processOne(body: Partial<ImportMessage>): Promise<void> {
    let envelope;
    try {
      envelope = parseTenantEnvelope(body?.envelope);
    } catch {
      throw new Unprocessable("no valid tenant envelope");
    }
    if (typeof body.importId !== "string" || !/^imp_[a-z0-9]{8,32}$/.test(body.importId) || !Array.isArray(body.rows)) throw new Unprocessable("not an import message");
    const importId = body.importId;

    const imports = await this.deps.repositoryFor(envelope.orgId);
    const found = await imports.find(importId);
    if (!found || found.userId !== envelope.userId) throw new Unprocessable(`import ${importId} isn't this user's in this company`);
    if (found.status === "refused") return; // stopped earlier: the rest of its batches write nothing

    const membership = await this.deps.memberships.find(envelope.userId, envelope.orgId);
    if (!membership || !can(membership, "sales:write")) {
      const reason = membership
        ? "The user who started this import can no longer record orders (their role changed), so the remaining rows were not imported."
        : "The user who started this import is no longer a member of the company, so the remaining rows were not imported.";
      await imports.markRefused(importId, reason);
      this.deps.log?.({ importQueue: "refused", importId, requestId: envelope.requestId });
      return;
    }

    const plan = (await this.deps.allowRows?.(envelope.orgId, body.rows.length)) ?? { allowed: true };
    if (!plan.allowed) {
      await imports.markRefused(importId, plan.reason);
      this.deps.log?.({ importQueue: "refused", importId, requestId: envelope.requestId, reason: "plan" });
      return;
    }

    await imports.markRunning(importId);
    for (const row of body.rows) await imports.applyRow(importId, row);
  }
}

/** A message that will never succeed: acknowledged, not retried. */
class Unprocessable extends Error {}
