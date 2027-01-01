import type { DozoInvitePreview } from "@rakazo/contracts";
import { DOZO_INVITE_PREVIEW_API_PREFIX, looksLikeDozoShareToken } from "@rakazo/contracts";
import { MINUTE_MS } from "@rakazo/core";
import { hashToken } from "@rakazo/core/node/opaque-token";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { Context, Hono } from "hono";
import { throttleKey, windowCounter } from "./http/window-counter.js";

const READS_PER_IP_PER_MINUTE = 120;
const HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
};

/**
 * The Space an open invite link leads to and who sent it, for the holder of the link: the
 * signed-in invite page's own heading, nothing more. A used, expired or unknown link, or one to a
 * Space being deleted, reads as nothing.
 */
export async function readInvitePreview(
  prisma: Pick<PrismaClient, "spaceInvite">,
  token: string,
  now = new Date(),
): Promise<DozoInvitePreview | null> {
  if (!looksLikeDozoShareToken(token)) return null;
  const invite = await runAsSystem("an invite link's Space, for its holder", () =>
    prisma.spaceInvite.findUnique({
      where: { tokenHash: hashToken(token) },
      select: {
        acceptedAt: true,
        expiresAt: true,
        createdBy: { select: { name: true } },
        space: { select: { name: true, deletingAt: true } },
      },
    }),
  );
  if (!invite || invite.acceptedAt || invite.expiresAt <= now || invite.space.deletingAt)
    return null;
  return { spaceName: invite.space.name, inviterName: invite.createdBy.name };
}

/** Signed out, rate-limited as shared pages are; every link that opens nothing gets the same 404. */
export function mountDozoInvitePreview(
  app: Hono,
  prisma: PrismaClient,
  clientIp: (c: Context) => string | undefined,
) {
  const reads = windowCounter(MINUTE_MS);
  app.get(`${DOZO_INVITE_PREVIEW_API_PREFIX}:token`, async (c) => {
    if (reads(throttleKey(clientIp(c))) > READS_PER_IP_PER_MINUTE) {
      return c.json({ error: "Too many requests" }, 429, { ...HEADERS, "retry-after": "60" });
    }
    const preview = await readInvitePreview(prisma, c.req.param("token"));
    if (!preview) return c.json({ error: "Not found" }, 404, HEADERS);
    return c.json(preview, 200, HEADERS);
  });
}
