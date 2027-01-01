// The billing lifecycle's timings, task names and the shapes it is wired with.
import type { TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { DAY_MS, MINUTE_MS } from "@rakazo/core";
import type { BillingMailStore, MailDetails, MailKind, Notice } from "./dozo-billing-mails.js";

export { DAY_MS, MINUTE_MS };

/** How long before a plan ends without renewing its owners are told. */
export const PLAN_ENDING_NOTICE_DAYS = 3;
export const PLAN_ENDING_TASK = "dozo.plan-ending";
export const BILLING_MAIL_TASK = "dozo.billing-mail";
/** Graphile's crontab reads a task name of letters, digits, `_`, `:`, `/` and `-` only. */
export const BILLING_SWEEP_TASK = "dozo:billing-sweep";
/** The safety net: once an hour, Graphile runs it once across every API process. */
export const BILLING_SWEEP_CRONTAB = `17 * * * * ${BILLING_SWEEP_TASK}`;
/** A send that has not finished by then is given up on; well inside a claim. */
export const MAIL_SEND_DEADLINE_MS = MINUTE_MS;
/** A claim older than this belongs to a process that died. */
export const MAIL_CLAIM_MS = 5 * MINUTE_MS;
/** The backup job fires once a claim the sending process left behind can be taken over. */
export const MAIL_BACKUP_MS = MAIL_CLAIM_MS + MINUTE_MS;
/**
 * A pending mail is given up on after this long: one with no backup job left by the sweep, and one
 * a late backup job reaches (the queue was down) by that job, unsent. The backup's own retries are
 * over within a few hours, so this cuts none short.
 */
export const MAIL_ABANDONED_MS = DAY_MS;
/** One sweep looks at most this many organizations for a missing reminder; the next, the rest. */
export const GAPS_PER_SWEEP = 500;
/** Settled mails are kept this long, then deleted. */
export const MAIL_RETENTION_MS = 90 * DAY_MS;

/** The reminder's job: the end it was queued for, which must still be the end when it runs. */
export type PlanEndingJob = { organizationId: string; endsAt: string };

/** Runs the lifecycle's tasks on the durable queue until stopped. */
type LifecycleRunner = { stop(): Promise<void> };

export interface BillingLifecycleDeps {
  store: BillingMailStore;
  email: TransactionalEmailProvider;
  /** Billing in the web app, where every mail's button lands. */
  billingUrl: string;
  /** Starts the runner for `tasks` and the `crontab` lines; absent where there is no job queue. */
  queue?: (
    tasks: Record<string, (payload: unknown) => Promise<void>>,
    crontab: string,
  ) => LifecycleRunner;
  onError: (error: unknown) => void;
  now?: () => Date;
  /** Test seam for `MAIL_SEND_DEADLINE_MS`. */
  sendDeadlineMs?: number;
}

/** A mail to record, and what the notice remembers once at least one owner gets it. */
export type NewMail = {
  kind: MailKind;
  occasion: string;
  details: MailDetails;
  told?: Partial<Notice>;
};
