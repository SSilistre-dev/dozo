import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { LocalArtifactStore } from "@rakazo/adapters";
import { AttachmentValidationError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { createOwnedArtifactStream } from "./artifacts.js";
import { dozoCheckedUpload } from "./dozo-checked-upload.js";

async function* parts(...chunks: Uint8Array[]) {
  yield* chunks;
}

const tar = Buffer.concat([Buffer.alloc(257), Buffer.from("ustar")]);

describe("checking an upload before storage", () => {
  it("releases a split TAR header at byte 262 and streams its tail without reading ahead", async () => {
    const arrived: Uint8Array[] = [];
    const tail = Buffer.from("tail");
    async function* source() {
      yield tar.subarray(0, 259);
      yield new Uint8Array();
      expect(arrived).toEqual([]);
      yield Buffer.concat([tar.subarray(259), tail]);
      expect(Buffer.concat(arrived)).toEqual(Buffer.concat([tar, tail]));
      yield Buffer.from("last");
    }
    for await (const piece of dozoCheckedUpload(source(), "Application/X-Tar; x=y", "a.tar")) {
      arrived.push(piece);
    }
    expect(Buffer.concat(arrived)).toEqual(Buffer.concat([tar, tail, Buffer.from("last")]));
  });

  it("accepts short but complete signatures without adding padding", async () => {
    const aac = Buffer.from([0xff, 0xf1]);
    expect(await buffer(dozoCheckedUpload(parts(aac), "audio/aac", "a.aac"))).toEqual(aac);
    const avif = Buffer.from("1234ftypavis");
    expect(await buffer(dozoCheckedUpload(parts(avif), "image/avif", "a.avif"))).toEqual(avif);
  });

  it.each([
    ["a.tar", "application/x-tar", tar.subarray(0, 261)],
    ["a.tiff", "image/tiff", Buffer.from([0x49, 0x49, 0x2a])],
    ["a.bmp", "image/bmp", Buffer.concat([Buffer.from("BM"), Buffer.alloc(23)])],
    ["a.aac", "audio/aac", Buffer.from([0xff])],
    ["a.gz", "application/gzip", Buffer.alloc(0)],
  ] as const)("sends no bytes of a truncated %s to storage", async (name, type, bytes) => {
    await expect(dozoCheckedUpload(parts(bytes), type, name).next()).rejects.toBeInstanceOf(
      AttachmentValidationError,
    );
  });

  it.each([
    ["a.zip", Buffer.from([0x1f, 0x8b, 8]), /extension/],
    ["a.gz", Buffer.from("bad"), /content/],
  ] as const)("rejects %s and closes the source at the header", async (name, head, error) => {
    let closed = false;
    async function* source() {
      try {
        yield head;
        throw new Error("unexpected read");
      } finally {
        closed = true;
      }
    }
    const upload = dozoCheckedUpload(source(), "application/gzip", name);
    await expect(upload.next()).rejects.toThrow(error);
    expect(closed).toBe(true);
  });

  it.each([
    ["a.py", "text/x-python", "print(1)"],
    ["a.xml", "application/xml", "<root/>"],
    ["a.svg", "image/svg+xml", "<svg viewBox='0 0 1 1'/>"],
    ["a.ics", "text/calendar", "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n"],
    ["a.vcf", "text/vcard", "BEGIN:VCARD\r\nEND:VCARD\r\n"],
  ])("withholds %s when only its last byte is bad", async (name, type, text) => {
    const bytes = parts(Buffer.from(text.repeat(32)), Buffer.from([0]));
    await expect(dozoCheckedUpload(bytes, type, name).next()).rejects.toBeInstanceOf(
      AttachmentValidationError,
    );
  });

  it("keeps a UTF-8 character split across chunks intact", async () => {
    const text = Buffer.from("ağ");
    const bytes = parts(text.subarray(0, 2), text.subarray(2));
    expect(await buffer(dozoCheckedUpload(bytes, "text/x-log", "a.log"))).toEqual(text);
  });
});

it("removes a partially written file if the upload exceeds the limit after a valid header", async () => {
  const root = await mkdtemp(join(tmpdir(), "checked-upload-"));
  const actor = { userId: "u", spaceId: "s", email: "u@example.test", isDeploymentOwner: false };
  const dir = join(root, "artifacts", actor.spaceId);
  const transaction = vi.fn();
  const deps = {
    artifacts: new LocalArtifactStore(root),
    prisma: { $transaction: transaction } as unknown as PrismaClient,
    maxUploadSizeBytes: tar.length,
  };
  async function* source() {
    yield tar;
    const [file] = await readdir(dir);
    expect(await readFile(join(dir, file!))).toEqual(tar);
    yield Buffer.from("oversize");
  }
  try {
    await expect(
      createOwnedArtifactStream(deps, actor, {
        groupId: "group",
        botId: "bot",
        name: "a.tar",
        mimeType: "application/x-tar",
        bytes: source(),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow(/exceeds/);
    expect(await readdir(dir)).toEqual([]);
    expect(transaction).not.toHaveBeenCalled();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
