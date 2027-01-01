import type { UserDeviceGateway } from "@rakazo/adapters";
import {
  browserChoice,
  connectedBrowser,
  setBrowserChoice,
  signInOnDevice,
} from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import { disabledBuiltinToolSet } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { dozoSignInSite } from "@rakazo/core/egress";
import type { HeldLease } from "@rakazo/db";
import { IsolationError, LeaseHeldError, spaceIsShared, withLease } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { RouterDeps } from "./router.js";
import type { RouterContext } from "./routes/context.js";

type Session = {
  actor: Actor;
  sessionId?: string;
  browserSessionCookie?: string;
  signal?: AbortSignal;
  stillAuthorized?: () => Promise<boolean>;
};

type Bot = Awaited<ReturnType<RouterContext["repos"]["getBot"]>>;

function hasBrowserGateway(devices: RouterDeps["userDevices"]): devices is UserDeviceGateway {
  return Boolean(devices?.connected && devices.list && devices.request);
}

function ownsChat(session: Session, bot: Bot) {
  const { actor } = session;
  return Boolean(
    session.sessionId &&
      session.browserSessionCookie &&
      bot.thread &&
      actor.userId === bot.userId &&
      actor.spaceId === bot.spaceId,
  );
}

async function personalChat(deps: RouterDeps, bot: Bot) {
  const off = disabledBuiltinToolSet(bot.disabledBuiltinTools);
  if (off.has("user_computer_shell") || off.has("browser_sign_in")) return false;
  return bot.conversationMode === "private"
    ? bot.thread?.memberUserId === bot.userId
    : !(await spaceIsShared(deps.prisma, bot.spaceId));
}

/** Paired computers are only visible to their owner. A previous choice remains removable offline. */
export async function pairedBrowserOptions(deps: RouterDeps, session: Session, bot: Bot) {
  if (!ownsChat(session, bot) || !bot.thread) return {};
  const { userId, id: botId } = bot;
  const selected = await browserChoice(deps.prisma, { botId, threadId: bot.thread.id, userId });
  const gateway = deps.userDevices;
  const possible = hasBrowserGateway(gateway) && (await personalChat(deps, bot));
  if (!selected && !possible) return {};
  const paired = hasBrowserGateway(gateway)
    ? ((await bestEffort("list computers for site sign-in", gateway.list(userId))) ?? [])
    : [];
  const devices: { deviceId: string; name: string }[] = [];
  if (possible) {
    const online = await Promise.all(
      paired
        .filter((entry) => entry.connected)
        .map((entry) =>
          bestEffort("check a paired browser", connectedBrowser(gateway, userId, entry.deviceId)),
        ),
    );
    for (const device of online) {
      if (device) devices.push({ deviceId: device.deviceId, name: device.name });
    }
  }
  if (!selected && !devices.length) return {};
  return {
    paired: {
      devices,
      selected: selected
        ? {
            name: paired.find((entry) => entry.deviceId === selected.deviceId)?.name ?? "",
            connected:
              selected.allowed && devices.some((entry) => entry.deviceId === selected.deviceId),
          }
        : null,
    },
  };
}

async function changingBrowser<T>(
  deps: RouterDeps,
  session: Session,
  botId: string,
  work: (lease: HeldLease) => Promise<T>,
) {
  try {
    return await withLease(
      deps.prisma,
      `dozo:paired-browser:${botId}`,
      {
        ttlMs: 60_000,
        signal: session.signal,
      },
      work,
    );
  } catch (error) {
    if (error instanceof LeaseHeldError) throw new ClientError("CONFLICT", "Computer is busy");
    throw error;
  }
}

export function pairedBrowserRoutes({ deps, authed, repos }: RouterContext) {
  async function owner(session: Session, botId: string) {
    const bot = await repos.getBot(session.actor, botId);
    if (!ownsChat(session, bot) || !bot.thread) throw new IsolationError();
    const key = { botId, threadId: bot.thread.id, userId: bot.userId, spaceId: bot.spaceId };
    return { bot, key };
  }

  return {
    signInOnDevice: authed.dozoSiteSessions.signInOnDevice.handler(async ({ context, input }) => {
      const { botId, deviceId, site } = input;
      const { bot, key } = await owner(context, botId);
      if (dozoSignInSite(site) !== site) throw new ClientError("BAD_REQUEST", "Enter an HTTPS URL");
      if (!(await personalChat(deps, bot))) throw new IsolationError();
      const devices = deps.userDevices;
      if (!hasBrowserGateway(devices) || !(await devices.pairedSince(key.userId, deviceId)))
        throw new IsolationError();
      const available = async () => {
        if (!(await connectedBrowser(devices, key.userId, deviceId)))
          throw new ClientError("CONFLICT", "Your computer is not connected");
      };
      return changingBrowser(deps, context, botId, async (lease) => {
        await available();
        if (!(await context.stillAuthorized?.())) throw new IsolationError();
        const signedIn = await signInOnDevice(
          devices,
          deps.prisma,
          {
            userId: key.userId,
            botId,
            deviceId,
            site,
            botName: bot.name,
          },
          lease.signal,
        );
        if (!signedIn) return { signedIn: false };
        // No browser permission is implied by Done. The normal tools still ask in this chat.
        if (!(await context.stillAuthorized?.())) throw new IsolationError();
        await available();
        await setBrowserChoice(deps.prisma, key, deviceId, lease);
        return { signedIn: true };
      });
    }),
    restoreDefault: authed.dozoSiteSessions.restoreDefault.handler(async ({ context, input }) => {
      const { key } = await owner(context, input.botId);
      await changingBrowser(deps, context, input.botId, (lease) =>
        setBrowserChoice(deps.prisma, key, null, lease),
      );
      return { ok: true as const };
    }),
  };
}
