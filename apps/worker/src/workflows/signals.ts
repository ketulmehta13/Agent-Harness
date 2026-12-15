// Signal and query definitions, shared by the workflow (handlers) and clients (scripts, later the API).
// define* only creates a typed name, so importing this outside a workflow is fine.
import { defineQuery, defineSignal } from "@temporalio/workflow";

/** Add a user message to the conversation; the model sees it before its next step. */
export const messageSignal = defineSignal<[text: string]>("message");

/** Answer the pending approval: true = run the tool, false = don't. Ignored when nothing is pending. */
export const approvalSignal = defineSignal<[approved: boolean]>("approval");

/** Stop the run at the next safe point (before the next model call or tool, or during an approval wait). */
export const stopSignal = defineSignal("stop");

export type PendingApproval = {
  approvalId: string;
  tool: string;
  input: unknown;
  /** Workflow time when the wait started, and how long it lasts before counting as "no". */
  requestedAtMs: number;
  timeoutMs: number;
};

/** What the run is waiting on right now, or null. Lets approve.ts show what you're approving. */
export const pendingApprovalQuery = defineQuery<PendingApproval | null>("pendingApproval");
