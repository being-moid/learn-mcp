import type { ImportMessage } from "../../imports";

/** Where import batches go to be processed later (a Cloudflare Queue in the Worker). */
export interface ImportQueue {
  sendBatch(messages: ImportMessage[]): Promise<void>;
}
