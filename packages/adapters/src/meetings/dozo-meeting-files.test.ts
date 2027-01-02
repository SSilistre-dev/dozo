import { SHARED_SPACE_FULL_MESSAGE } from "@rakazo/contracts";
import type { Prisma } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { addTranscriptFile, hasRoomForTranscript } from "./dozo-meeting-files.js";
import { meetingTranscriptArtifact } from "./meeting-transcript.js";

const FREE_SHARED_SPACE = 500 * 1024 * 1024;
const file = meetingTranscriptArtifact(
  {
    id: "meeting-1",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    createdAt: new Date("2027-01-02T09:00:00Z"),
    closedAt: null,
  },
  [],
);

/** A Free organization whose files take `used` bytes; `exists` says the meeting has its file. */
function space({ used = 0, exists = false } = {}) {
  const added: unknown[] = [];
  const tx = {
    artifact: {
      createManyAndReturn: async ({ data }: { data: typeof file }) => {
        if (exists) return [];
        added.push(data);
        return [{ id: "file-1", name: data.name, mimeType: data.mimeType, size: data.size }];
      },
    },
    deploymentSettings: { findUnique: async () => ({ modelCreditsEnabled: true }) },
    space: {
      findUnique: async () => ({
        organizationId: "org-1",
        organization: { billing: null, dozoPlanGrant: null },
      }),
    },
    dozoPlanQuota: { findMany: async () => [] },
    $queryRaw: async () => [{ used: String(used) }],
  } as unknown as Prisma.TransactionClient;
  return { tx, added };
}

describe("a meeting's shared transcript file", () => {
  it("has room until the plan's shared space is full", async () => {
    expect(await hasRoomForTranscript(space({ used: FREE_SHARED_SPACE - 1 }).tx, "space-1")).toBe(
      true,
    );
    expect(await hasRoomForTranscript(space({ used: FREE_SHARED_SPACE }).tx, "space-1")).toBe(
      false,
    );
  });

  it("is added while it fits and refused once it takes the space over", async () => {
    const roomy = space({ used: FREE_SHARED_SPACE });
    expect(await addTranscriptFile(roomy.tx, file)).toMatchObject({ id: "file-1" });
    expect(roomy.added).toEqual([file]);
    await expect(
      addTranscriptFile(space({ used: FREE_SHARED_SPACE + 1 }).tx, file),
    ).rejects.toThrow(SHARED_SPACE_FULL_MESSAGE);
  });

  it("is not held to the space when the meeting already has it", async () => {
    const full = space({ used: FREE_SHARED_SPACE + 1, exists: true });
    expect(await addTranscriptFile(full.tx, file)).toBeUndefined();
  });
});
