import type { TransactionalEmailProvider } from "@rakazo/adapter-kit";
import { DozoJobQueue } from "@rakazo/adapters";
import type { PrismaClient } from "@rakazo/db";
import { createPool } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { createBillingLifecycle } from "./dozo-billing-lifecycle.js";
import { sqlMailStore } from "./dozo-billing-mails.js";
import { emailErrorLogger } from "./email/email.js";
import type { AppEnv } from "./env.js";

/**
 * Billing's transactional mails for a server that has billing and a way to send them. With
 * `queued`, their job runner gets a pool of its own (one listening connection, one job at a time),
 * so it never waits on the app's.
 */
export function dozoBillingMails(
  {
    env,
    prisma,
    email,
    queued,
  }: {
    env: Pick<AppEnv, "databaseUrl" | "webOrigin">;
    prisma: PrismaClient;
    email: TransactionalEmailProvider;
    queued: boolean;
  },
  { openPool = createPool, Queue = DozoJobQueue } = {},
) {
  const pool = queued
    ? openPool(env.databaseUrl, { poolMax: 2, applicationName: "dozo-jobs" })
    : undefined;
  const lifecycle = createBillingLifecycle({
    store: sqlMailStore(prisma, { jobs: queued }),
    email,
    billingUrl: new URL("/app?settings=billing", env.webOrigin).href,
    queue: pool ? (tasks, crontab) => new Queue(pool, tasks, { crontab }) : undefined,
    onError: emailErrorLogger("billing email failed"),
  });
  return {
    ...lifecycle,
    /** Finishes the running job, then closes the pool. */
    async stop(): Promise<void> {
      await lifecycle.stop();
      await bestEffort("close billing job pool", pool?.end());
    },
  };
}
