import { ClientError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import type { UserDeviceGateway } from "./computers/host/user-device-protocol.js";
import { deviceOffers } from "./dozo-device-capabilities.js";
import { forgetConsents } from "./dozo-user-browser-gate.js";
import { lastDeviceValue } from "./runs/tools/run-tools-user-computer.js";

export async function connectedBrowser(
  devices: Pick<UserDeviceGateway, "connected">,
  userId: string,
  deviceId: string,
) {
  const device = await devices.connected(userId, deviceId);
  return device?.deviceId === deviceId && deviceOffers(device).browser ? device : null;
}

/** An owner-initiated sign-in uses the same isolated browser and native prompt as browser_sign_in. */
export async function signInOnDevice(
  devices: Pick<UserDeviceGateway, "request">,
  prisma: PrismaClient,
  input: { userId: string; deviceId: string; botId: string; botName: string; site: string },
  signal: AbortSignal,
) {
  const { userId, botId, deviceId, botName, site } = input;
  signal.throwIfAborted();
  // A new sign-in can change accounts. Fresh permission is needed even for the same site.
  await forgetConsents(prisma, botId, deviceId);
  try {
    for (const step of [
      { method: "pageBrowserCleared", botId, forgotten: true },
      { method: "provision", botId },
    ] as const) {
      signal.throwIfAborted();
      await lastDeviceValue(devices.request(userId, step, signal, deviceId));
    }
    signal.throwIfAborted();
    const answer = await lastDeviceValue(
      devices.request<{ signedIn?: unknown }>(
        userId,
        { method: "pageBrowserSignIn", botId, botName, site },
        signal,
        deviceId,
      ),
    );
    signal.throwIfAborted();
    return answer?.signedIn === true;
  } catch {
    signal.throwIfAborted();
    // Replies come from the device. Keep any private details in a failure off the wire.
    throw new ClientError("CONFLICT", "Could not sign in");
  }
}
