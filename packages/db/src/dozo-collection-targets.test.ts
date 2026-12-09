import { describe, expect, it, vi } from "vitest";
import { dozoCheckCollectionTargets } from "./dozo-collection-targets.js";

const visible = { spaceId: "space-1" };

function prisma(count: number) {
  return { collection: { count: vi.fn(async () => count) } };
}

describe("dozoCheckCollectionTargets", () => {
  it("reads nothing when no field names a target", async () => {
    const db = prisma(0);
    await dozoCheckCollectionTargets(db as never, visible, [{}]);
    await dozoCheckCollectionTargets(db as never, visible, undefined);
    expect(db.collection.count).not.toHaveBeenCalled();
  });

  it("passes when every distinct target is visible to the author", async () => {
    const db = prisma(1);
    await dozoCheckCollectionTargets(db as never, visible, [
      { targetCollectionId: "c1" },
      { targetCollectionId: "c1" },
    ]);
    expect(db.collection.count).toHaveBeenCalledWith({
      where: { spaceId: "space-1", id: { in: ["c1"] } },
    });
  });

  it("refuses a target outside what the author can see", async () => {
    await expect(
      dozoCheckCollectionTargets(prisma(1) as never, visible, [
        { targetCollectionId: "c1" },
        { targetCollectionId: "other-space" },
      ]),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
