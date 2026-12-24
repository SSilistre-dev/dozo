/** The owner's connected phone for a run, and which phone tools a run is offered. */

import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import type { UserDeviceGateway } from "./computers/host/user-device-protocol.js";
import type { DeviceCapability } from "./dozo-device-capabilities.js";
import { PHONE_TOOL_NAMES } from "./dozo-phone.tool-definition.js";
import { PHONE_TOOLS } from "./dozo-phone-tools.js";
import type { DozoMarkDb } from "./dozo-token-marks.js";
import { dozoBotTokenTainted } from "./dozo-token-run.js";
import type { ConnectedPhone } from "./dozo-user-device-gateway.js";
import type { RunContext } from "./runs/assembly/run-context.js";

type PhoneDevices = UserDeviceGateway & {
  connectedPhone(userId: string, capability: DeviceCapability): Promise<ConnectedPhone | null>;
};
export type PhoneRoute = ConnectedPhone & { owner: string; devices: PhoneDevices };

export function phoneDevices(devices: UserDeviceGateway | undefined): PhoneDevices | undefined {
  return devices && "connectedPhone" in devices ? (devices as PhoneDevices) : undefined;
}

type ReadBy = {
  spaceId: string;
  groupId?: string | null;
  externalConversationId?: string | null;
  helperBotId?: string | null;
};

/**
 * Whether nobody but the owner can read this thread, where what the phone answers would stay: not
 * a group, a messaging-channel or a helper's thread, in a Space with no other member. A Space's
 * members read every chat of its bots (extra chats included), so a thread is private only there.
 */
export async function onlyOwnerReads(
  prisma: Pick<PrismaClient, "spaceMember">,
  thread: ReadBy,
  owner: string,
): Promise<boolean> {
  if (thread.groupId || thread.externalConversationId || thread.helperBotId) return false;
  const other = await runAsSystem("find another member of a Space", () =>
    prisma.spaceMember.findFirst({
      where: { spaceId: thread.spaceId, userId: { not: owner } },
      select: { id: true },
    }),
  );
  return !other;
}

/** The owner's connected phone with this capability on, for this run; undefined when none. */
export async function phoneRoute(
  ctx: RunContext,
  capability: DeviceCapability,
): Promise<PhoneRoute | undefined> {
  const owner = ctx.source.userComputerOwner;
  const devices = phoneDevices(ctx.deps.userDevices);
  if (!owner || !devices) return undefined;
  if (!(await onlyOwnerReads(ctx.deps.prisma, ctx.thread, owner))) return undefined;
  const phone = await bestEffort(
    "find the user's phone",
    devices.connectedPhone(owner, capability),
  );
  return phone ? { ...phone, owner, devices } : undefined;
}

/**
 * At run assembly: each phone tool leaves the run's turned-off tools (where every run puts it,
 * dozo-no-computer.ts) only when the owner's phone is connected with that capability on, the bot
 * itself did not turn it off, no token's message reached the run, and only the owner reads its
 * thread.
 */
export async function offerPhoneTools(
  deps: { prisma: DozoMarkDb & Pick<PrismaClient, "spaceMember">; userDevices?: UserDeviceGateway },
  run: { botId: string; threadId: string },
  thread: ReadBy,
  owner: string,
  disabled: Set<string>,
  botDisabled: readonly string[] | null | undefined,
): Promise<void> {
  const gateway = phoneDevices(deps.userDevices);
  const kept = PHONE_TOOL_NAMES.filter((name) => !botDisabled?.includes(name));
  if (!gateway || !kept.length) return;
  if (!(await onlyOwnerReads(deps.prisma, thread, owner))) return;
  const reached = await Promise.all(
    kept.map((name) =>
      bestEffort(
        "find the user's phone",
        gateway.connectedPhone(owner, PHONE_TOOLS[name]!.capability),
      ),
    ),
  );
  const offered = kept.filter((_, index) => reached[index]);
  if (offered.length && !(await dozoBotTokenTainted(deps.prisma, run)))
    for (const name of offered) disabled.delete(name);
}

/** The phone tools `offerPhoneTools` offers, read alongside the paired computers. */
export async function phoneToolsOffered(
  deps: Parameters<typeof offerPhoneTools>[0],
  run: { botId: string; threadId: string },
  thread: ReadBy,
  owner: string,
  botDisabled: readonly string[] | null | undefined,
): Promise<string[]> {
  const off = new Set<string>(PHONE_TOOL_NAMES);
  await offerPhoneTools(deps, run, thread, owner, off, botDisabled);
  return PHONE_TOOL_NAMES.filter((name) => !off.has(name));
}
