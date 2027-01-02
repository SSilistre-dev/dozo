import { createHash } from "node:crypto";
import type { PrismaClient } from "@rakazo/db";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountDozoInvitePreview, readInvitePreview } from "./dozo-invite-preview.js";

const TOKEN = "a".repeat(43);
const NOW = new Date("2026-12-26T12:00:00Z");

type Invite = {
  acceptedAt: Date | null;
  expiresAt: Date;
  createdBy: { name: string };
  space: { name: string; deletingAt: Date | null };
};

const open: Invite = {
  acceptedAt: null,
  expiresAt: new Date("2027-01-02T12:00:00Z"),
  createdBy: { name: "Ayşe" },
  space: { name: "Personal", deletingAt: null },
};

function db(invite: Invite | null) {
  const hashes: string[] = [];
  const prisma = {
    spaceInvite: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        hashes.push(where.tokenHash);
        return where.tokenHash === createHash("sha256").update(TOKEN).digest("hex") ? invite : null;
      },
    },
  } as unknown as PrismaClient;
  return { prisma, hashes };
}

describe("readInvitePreview", () => {
  it("names the Space and who invited, for an open link", async () => {
    expect(await readInvitePreview(db(open).prisma, TOKEN, NOW)).toEqual({
      spaceName: "Personal",
      inviterName: "Ayşe",
    });
  });

  it.each([
    ["used", { ...open, acceptedAt: NOW }],
    ["expired", { ...open, expiresAt: NOW }],
    ["to a Space being deleted", { ...open, space: { ...open.space, deletingAt: NOW } }],
    ["unknown", null],
  ])("shows nothing for a link that is %s", async (_, invite) => {
    expect(await readInvitePreview(db(invite).prisma, TOKEN, NOW)).toBeNull();
  });

  it("looks nothing up for a token of the wrong shape", async () => {
    const { prisma, hashes } = db(open);
    expect(await readInvitePreview(prisma, "short", NOW)).toBeNull();
    expect(hashes).toEqual([]);
  });
});

describe("the signed-out route", () => {
  // The route reads the clock itself: on the real one the invite above expires.
  beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  function app(invite: Invite | null) {
    const hono = new Hono();
    mountDozoInvitePreview(hono, db(invite).prisma, () => "203.0.113.7");
    return hono;
  }

  it("answers an open link with its names and keeps them out of caches", async () => {
    const response = await app(open).request(`/api/v1/dozo/invite-preview/${TOKEN}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ spaceName: "Personal", inviterName: "Ayşe" });
  });

  it("gives every link that opens nothing the same 404", async () => {
    const used = await app({ ...open, acceptedAt: NOW }).request(
      `/api/v1/dozo/invite-preview/${TOKEN}`,
    );
    const unknown = await app(open).request(`/api/v1/dozo/invite-preview/${"b".repeat(43)}`);
    expect(used.status).toBe(404);
    expect(await used.json()).toEqual(await unknown.json());
  });

  it("limits how often one address may ask", async () => {
    const hono = app(open);
    const statuses: number[] = [];
    for (let i = 0; i < 121; i++)
      statuses.push((await hono.request(`/api/v1/dozo/invite-preview/${TOKEN}`)).status);
    expect(statuses.at(-2)).toBe(200);
    expect(statuses.at(-1)).toBe(429);
  });
});
