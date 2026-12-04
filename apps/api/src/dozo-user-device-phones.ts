import type { UserDevices } from "@rakazo/adapters";
import { isPhonePlatform, PHONE_PLATFORMS } from "@rakazo/adapters";
import { PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { recordSecurityEvent } from "@rakazo/db";

/**
 * An account has one phone, and its phone is not one of its computers (dozo-user-device-gateway.ts),
 * so it takes no place under the computers' limit. Both are read and written in the pairing's own
 * transaction (user-devices.ts), under its lock. A phone is told by its platform: upstream files a
 * device under a kind of its own, an Android phone under the phones' and an iPhone, or a phone
 * paired before devices had a kind, under the computers'.
 */
type Devices = Pick<PrismaClient, "userDevice">;
type Phone = { id: string; kind: string };

/** The account's phones still paired, each with the kind upstream filed it under. */
export async function pairedPhones(db: Devices, userId: string): Promise<Phone[]> {
  return db.userDevice.findMany({
    where: { userId, revokedAt: null, platform: { in: [...PHONE_PLATFORMS] } },
    select: { id: true, kind: true },
  });
}

/**
 * Whether this pairing counts against the computers' limit: a phone's never does. `active` is
 * upstream's count of the account's devices of the computers' kind, so the phones filed under that
 * kind are taken out of it.
 */
export function overComputerLimit(
  platform: string,
  active: number,
  phones: readonly Phone[],
  limit: number,
): boolean {
  if (isPhonePlatform(platform)) return false;
  const counted = phones.filter((phone) => phone.kind === PAIRED_DEVICE_KIND.computer).length;
  return active - counted >= limit;
}

/**
 * When a phone is pairing, ends the phones paired before it, in the pairing's transaction, so a
 * pairing that fails ends none. Returns the ones it ended, for `disconnectPhones` after commit.
 */
export async function replacePhones(
  db: Devices,
  userId: string,
  platform: string,
  phones: readonly Phone[],
): Promise<string[]> {
  if (!isPhonePlatform(platform) || !phones.length) return [];
  const ids = phones.map((phone) => phone.id);
  await db.userDevice.updateMany({
    where: { id: { in: ids }, userId, revokedAt: null },
    data: { revokedAt: new Date(), revokedBy: "owner" },
  });
  return ids;
}

/** After the pairing committed: records each phone it ended and closes its socket. */
export async function disconnectPhones(
  devices: UserDevices,
  userId: string,
  phones: readonly string[],
) {
  for (const deviceId of phones) {
    await recordSecurityEvent({
      type: "device.revoked",
      userId,
      metadata: { deviceId, by: "owner" },
    });
    await devices.disconnect(deviceId);
  }
}
