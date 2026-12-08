import type { ArtifactStore } from "@rakazo/adapter-kit";
import type { Actor } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createOwnedArtifact, createOwnedArtifactStream, storeInboundAttachment } from "./artifacts.js";

const actor: Actor = {
  userId: "user-1",
  spaceId: "space-1",
  email: "owner@example.com",
  isDeploymentOwner: false,
};
const reachedStorage = new Error("reached storage");
const calendar =
  "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Hotel\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const html = "<!doctype html><script>alert(document.cookie)</script>";
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
const base64 = (text: string | Uint8Array) => Buffer.from(text).toString("base64");

function setup() {
  const put = vi.fn().mockRejectedValue(reachedStorage);
  const deps = {
    prisma: {
      artifact: { findFirst: vi.fn(async () => null) },
      bot: { findFirst: vi.fn(async () => null) },
    } as unknown as PrismaClient,
    artifacts: { put } as unknown as ArtifactStore,
  };
  return { put, deps };
}

describe("a person's calendar upload", () => {
  it("is stored as text/calendar, named .ics", async () => {
    const { put, deps } = setup();
    await expect(
      createOwnedArtifact(deps, actor, {
        botId: "bot-1",
        name: "Hotel",
        mimeType: "text/calendar",
        contentBase64: base64(calendar),
      }),
    ).rejects.toBe(reachedStorage);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Hotel.ics", mimeType: "text/calendar" }),
      expect.anything(),
    );
  });

  it.each([
    ["HTML", html],
    ["a PNG", png],
    ["plain text", "just words"],
  ])("refuses %s sent as a calendar before storage", async (_label, content) => {
    const { put, deps } = setup();
    await expect(
      createOwnedArtifact(deps, actor, {
        botId: "bot-1",
        name: "evil.ics",
        mimeType: "text/calendar",
        contentBase64: base64(content),
      }),
    ).rejects.toThrow(/not a calendar|not valid text/);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("a calendar from a chat channel", () => {
  const inbound = (name: string, mimeType: string, content: string | Uint8Array) => {
    const { put, deps } = setup();
    const store = storeInboundAttachment({ ...deps, maxUploadSizeBytes: 1024 * 1024 }, actor, {
      botId: "bot-1",
      clientNonce: "nonce-1",
      attachment: {
        name,
        mimeType,
        fetch: async () =>
          typeof content === "string" ? new TextEncoder().encode(content) : content,
      },
    });
    return { put, store };
  };

  it.each([
    ["invite.ics", "text/calendar"],
    ["invite.ics", "application/octet-stream"],
  ])("accepts %s reported as %s", async (name, mimeType) => {
    const { put, store } = inbound(name, mimeType, calendar);
    await expect(store).rejects.toBe(reachedStorage);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "text/calendar" }),
      expect.anything(),
    );
  });

  it("refuses HTML renamed to .ics", async () => {
    const { put, store } = inbound("invite.ics", "text/calendar", html);
    await expect(store).rejects.toThrow("not a calendar");
    expect(put).not.toHaveBeenCalled();
  });
});

describe("other added types", () => {
  it("stores a script a browser reported as plain text under its own type", async () => {
    const { put, deps } = setup();
    await expect(
      createOwnedArtifact(deps, actor, {
        botId: "bot-1",
        name: "run.py",
        mimeType: "text/plain",
        contentBase64: base64("print(1)\n"),
      }),
    ).rejects.toBe(reachedStorage);
    expect(put).toHaveBeenCalledWith(
      expect.objectContaining({ name: "run.py", mimeType: "text/x-python" }),
      expect.anything(),
    );
  });

  it.each([
    ["backup.gz", "application/gzip", png],
    ["backup.gz", "text/plain", png],
    ["photo.svg", "image/svg+xml", html],
    ["data.xml", "application/xml", html],
    ["song.flac", "audio/flac", "not audio"],
  ])("refuses %s sent as %s when its bytes are something else", async (name, mimeType, content) => {
    const { put, deps } = setup();
    await expect(
      createOwnedArtifact(deps, actor, {
        botId: "bot-1",
        name,
        mimeType,
        contentBase64: base64(content),
      }),
    ).rejects.toThrow(/does not match|not valid/);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("an upload sent as a stream", () => {
  /** Storage that reads the stream to its end, as the real stores do, and keeps what arrived. */
  function streamed(name: string, mimeType: string, parts: Array<string | Uint8Array>) {
    const arrived: Uint8Array[] = [];
    const putStream = vi.fn(async (artifact: { bytes: AsyncIterable<Uint8Array> }) => {
      for await (const chunk of artifact.bytes) arrived.push(chunk);
      throw reachedStorage;
    });
    const deps = {
      prisma: {
        artifact: { findFirst: vi.fn(async () => null) },
        bot: { findFirst: vi.fn(async () => null) },
      } as unknown as PrismaClient,
      artifacts: { putStream } as unknown as ArtifactStore,
      maxUploadSizeBytes: 1024 * 1024,
    };
    const bytes = (async function* () {
      for (const part of parts) yield typeof part === "string" ? Buffer.from(part) : part;
    })();
    const store = createOwnedArtifactStream(deps, actor, {
      botId: "bot-1",
      name,
      mimeType,
      bytes,
      signal: new AbortController().signal,
    });
    return { arrived, store };
  }

  it("stores a calendar that arrives in pieces", async () => {
    const half = Math.floor(calendar.length / 2);
    const { arrived, store } = streamed("Hotel.ics", "text/calendar", [
      calendar.slice(0, half),
      calendar.slice(half),
    ]);
    await expect(store).rejects.toBe(reachedStorage);
    expect(Buffer.concat(arrived).toString()).toBe(calendar);
  });

  it.each([
    ["evil.ics", "text/calendar", html],
    ["evil.ics", "Text/Calendar; charset=utf-8", html],
    ["photo.svg", "application/octet-stream", html],
    ["backup.gz", "application/gzip", png],
  ])("gives storage no byte of %s sent as %s when its bytes are something else", async (name, mimeType, content) => {
    const { arrived, store } = streamed(name, mimeType, [content, content]);
    await expect(store).rejects.toThrow(/not a calendar|does not match|not valid/);
    expect(arrived).toEqual([]);
  });

  it("passes a type the fork did not add through piece by piece", async () => {
    const { arrived, store } = streamed("photo.png", "image/png", [png, png]);
    await expect(store).rejects.toBe(reachedStorage);
    expect(arrived).toEqual([png, png]);
  });
});
