import type {
  AdapterContext,
  BackgroundJob,
  BackgroundJobPayloads,
  JobPublisher,
  NotificationMessage,
} from "@rakazo/adapter-kit";
import type { DozoQuietNotifications, DozoQuietRange } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { dozoWaitingApprovals, runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { dozoInQuietHours, dozoQuietHoursEnd } from "../dozo-quiet-hours-clock.js";
import { readDozoQuietState } from "../dozo-quiet-hours-store.js";
import { dozoDevicesFor } from "./dozo-notify-levels.js";
import type { ExpoPushDelivery, ExpoPushOptions } from "./expo-push.js";
import { ExpoPushProvider } from "./expo-push.js";
import type { PushRecord, PushTokenStore } from "./push-token-store.js";

// Pushes inside the account's quiet hours: they wait for the end, or arrive without sound, as the
// account chose in its quiet hours (dozo-quiet-hours.ts).

/** What a push to an account does now: nothing special outside its quiet hours. */
export function dozoQuietPush(
  quiet: { ranges: readonly DozoQuietRange[]; notifications: DozoQuietNotifications },
  timeZone: string,
  now: Date,
): { mode: DozoQuietNotifications; until: Date } | null {
  if (!quiet.ranges.length || !dozoInQuietHours(quiet.ranges, now, timeZone)) return null;
  return { mode: quiet.notifications, until: dozoQuietHoursEnd(quiet.ranges, now, timeZone) };
}

export async function readQuietPush(prisma: PrismaClient, userId: string) {
  const [quiet, user] = await Promise.all([
    readDozoQuietState(prisma, userId),
    prisma.user.findUnique({ where: { id: userId }, select: { timezone: true } }),
  ]);
  return dozoQuietPush(quiet, user?.timezone ?? "UTC", new Date());
}

/**
 * A push held until quiet hours end. One per chat and kind: a later one in the same chat replaces
 * it, as the phone itself would show only the newest. The badge is left out, since it is stale by
 * then.
 */
function dozoHeldPushJob(push: BackgroundJobPayloads["push.held"], until: Date): BackgroundJob {
  return {
    name: "push.held",
    payload: push,
    availableAt: until,
    replaceKey: `push.held:${push.userId}:${push.message.threadId}:${push.message.kind}`,
  };
}

/**
 * Expo push that keeps the account's quiet hours and each phone's own level. A failed read of the
 * hours sends as if there were none, as a routine runs when its hold cannot be read.
 */
export class DozoExpoPushProvider extends ExpoPushProvider {
  private readonly quietNow: (
    userId: string,
  ) => Promise<{ mode: DozoQuietNotifications; until: Date } | null>;
  private readonly heldJobs?: JobPublisher;
  private readonly prisma: PrismaClient;

  constructor(prisma: PrismaClient, tokens: PushTokenStore, options: ExpoPushOptions = {}) {
    const quietNow = async (userId: string) =>
      (await bestEffort("read quiet hours for a push", readQuietPush(prisma, userId))) ?? null;
    super(tokens, {
      ...options,
      notificationSounds: async (userId) =>
        !(await quietNow(userId)) && (await options.notificationSounds?.(userId)) === true,
    });
    this.quietNow = quietNow;
    this.prisma = prisma;
    this.heldJobs = options.jobs;
  }

  override async deliver(
    message: NotificationMessage,
    context: AdapterContext,
  ): Promise<ExpoPushDelivery> {
    const quiet = this.heldJobs ? await this.quietNow(context.userId) : null;
    if (!this.heldJobs || quiet?.mode !== "wait")
      return super.deliver(await this.withApprovals(message, context), context);
    if (!(await this.hasPushRecipient(context.userId))) return "undeliverable";
    // A job is JSON: the desktop broadcast's promise and the already-read check cannot wait in one.
    const {
      badge: _badge,
      alertPublishedAt: _alertPublishedAt,
      skipPhonePush: _skipPhonePush,
      ...held
    } = message;
    await this.heldJobs.enqueue(
      dozoHeldPushJob(
        { userId: context.userId, spaceId: context.spaceId, message: held },
        quiet.until,
      ),
    );
    return "delivered";
  }

  /**
   * A push with the unread badge also carries the approval cards waiting for its person, so the
   * phone's widget is right without opening the app (expoPushData, brand.json). Without a count
   * the push goes as it is.
   */
  private async withApprovals(
    message: NotificationMessage,
    context: AdapterContext,
  ): Promise<NotificationMessage> {
    if (message.badge === undefined) return message;
    const waiting = await bestEffort(
      "count approval cards for a push",
      dozoWaitingApprovals(this.prisma, context),
    );
    if (!waiting) return message;
    const counted: NotificationMessage & { dozoApprovals: number } = {
      ...message,
      dozoApprovals: waiting.count,
    };
    return counted;
  }

  protected override async registrationsFor(
    message: NotificationMessage,
    userId: string,
  ): Promise<PushRecord[]> {
    return dozoDevicesFor(
      this.prisma,
      userId,
      message.kind,
      await super.registrationsFor(message, userId),
    );
  }
}

/** Sends a held push when quiet hours end; if they still hold (changed since), it waits again. */
export function dozoHeldPushHandler(deps: { notifications?: ExpoPushProvider }) {
  return async (push: BackgroundJobPayloads["push.held"]) => {
    await runAsSystem("send a push held for quiet hours", async () => {
      await deps.notifications?.deliver(push.message, {
        operationId: "notify",
        traceId: push.message.botId,
        spaceId: push.spaceId,
        userId: push.userId,
        botId: push.message.botId,
        signal: new AbortController().signal,
      });
    });
  };
}
