import { describe, expect, it, vi } from "vitest";
import type { BoardCopy } from "./dozo-board-copy.js";
import { markBoardCopy, refreshBoardCopy } from "./dozo-board-copy.js";

const imported = new Date("2026-10-01T12:34:56.781Z");
const ticket: BoardCopy = {
  id: "legacy",
  spaceId: "home",
  dozoRecordId: "record",
  dozoRecordTime: imported,
  dozoRevision: 4n,
  archivedAt: null,
};
const record = { id: "record", updatedAt: imported };
const edit = { title: "Late edit" };

describe("board handoff", () => {
  it("does not open encryption context without a live destination", async () => {
    const collectionRecord = {
      findFirst: vi.fn(async () => null),
      updateManyAndReturn: vi.fn(),
    };
    const tx = { collectionRecord } as never;
    for (const missing of [{ dozoRecordId: null }, { dozoRecordTime: null }]) {
      expect(await refreshBoardCopy(tx, { ...ticket, ...missing }, "board", edit)).toBeUndefined();
    }
    expect(collectionRecord.findFirst).not.toHaveBeenCalled();
    expect(await refreshBoardCopy(tx, ticket, "board", edit)).toBeUndefined();
    expect(collectionRecord.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("leaves an edit made between reading and writing intact", async () => {
    let version = imported;
    const tx = {
      collectionRecord: {
        findFirst: async () => record,
        updateManyAndReturn: async ({ where }: { where: Record<string, unknown> }) => {
          expect(where).toEqual({
            id: "record",
            spaceId: "home",
            collectionId: "board",
            updatedAt: imported,
          });
          return where.updatedAt === version ? [record] : [];
        },
      },
    } as never;
    expect(await refreshBoardCopy(tx, ticket, "board", edit)).toEqual(record);
    version = new Date(imported.getTime() + 1);
    expect(await refreshBoardCopy(tx, ticket, "board", edit)).toBeUndefined();
  });

  it("aborts the import transaction if another copy won or the source was removed", async () => {
    const write = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    const tx = { $executeRaw: write } as never;
    await markBoardCopy(tx, ticket, record);
    await expect(markBoardCopy(tx, ticket, record)).rejects.toThrow("source ticket changed");
  });
});
