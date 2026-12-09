import type { BackgroundJob, BackgroundJobPayloads, JobPublisher } from "@rakazo/adapter-kit";
import type { ChatAlert } from "@rakazo/contracts";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { readQuietPush } from "./dozo-quiet-push.js";

// The alerts open browsers and the desktop app show keep the account's quiet hours as its pushes
// do (dozo-quiet-push.ts): the server holds them until the hours end, or marks them silent.

function dozoHeldAlertJob(userId: string, alert: ChatAlert, until: Date): BackgroundJob {
  return {
    name: "alert.held",
    payload: { userId, alert },
    availableAt: until,
    // One per chat and kind, as a held push: a later one in the same chat replaces it.
    replaceKey: `alert.held:${userId}:${alert.threadId}:${alert.kind}`,
  };
}

/**
 * The thread events with chat alerts that keep quiet hours. Jobs arrive after the events are
 * built; until they do, or when the hours cannot be read, an alert goes out as it is.
 */
export function dozoQuietChatAlerts(
  prisma: PrismaClient,
  events: ThreadEvents,
  jobs: () => JobPublisher | undefined,
): ThreadEvents {
  const publish = events.publishChatAlert;
  if (!publish) return events;
  return {
    ...events,
    publishChatAlert: async (userId, alert) => {
      const quiet = await bestEffort(
        "read quiet hours for an alert",
        readQuietPush(prisma, userId),
      );
      const held = quiet?.mode === "wait" ? jobs() : undefined;
      if (quiet && held) return held.enqueue(dozoHeldAlertJob(userId, alert, quiet.until));
      await publish(userId, quiet ? { ...alert, silent: true } : alert);
    },
  };
}

/** Shows a held alert when quiet hours end; if they hold again (changed since), it waits again. */
export function dozoHeldAlertHandler(deps: { events: Pick<ThreadEvents, "publishChatAlert"> }) {
  return async ({ userId, alert }: BackgroundJobPayloads["alert.held"]) => {
    await deps.events.publishChatAlert?.(userId, alert);
  };
}
