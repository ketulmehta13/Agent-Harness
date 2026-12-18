// Signal and query definitions, shared by the workflow (handlers) and clients (scripts, later the API).
// define* only creates a typed name, so importing this outside a workflow is fine.
import { defineQuery, defineSignal } from "@temporalio/workflow";

export type UserMessage = {
  text: string;
  /**
   * The idempotency key of the request that sent it. signalWithStart delivers the task twice on a
   * fresh start (as the start argument and as this signal); the workflow drops the copy whose key
   * equals its own request's key, so the model sees the task once.
   */
  key?: string;
};

/** Add a user message to the conversation; the model sees it before its next step. */
export const messageSignal = defineSignal<[msg: UserMessage]>("message");

/** Answer the pending approval: true = run the tool, false = don't. Ignored when nothing is pending. */
export const approvalSignal = defineSignal<[approved: boolean]>("approval");

/** Stop the run at the next safe point (before the next model call or tool, or during an approval wait). */
export const stopSignal = defineSignal("stop");

/**
 * The user takes over the live desktop: the agent stops at the next safe point (before its next model
 * call or tool) and waits. handBackSignal lets it continue; it also continues on its own after 30 minutes.
 */
export const takeOverSignal = defineSignal("takeOver");
export const handBackSignal = defineSignal("handBack");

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
