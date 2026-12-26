import type { SpaceNavigation } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { withDistinctSpaceNames } from "./dozo-space-names.js";

type Owner = { spaceId: string; userId: string; role: string; name: string };

function db(owners: Owner[]) {
  const asked: string[][] = [];
  const prisma = {
    spaceMember: {
      findMany: async ({ where }: { where: { spaceId: { in: string[] } } }) => {
        asked.push(where.spaceId.in);
        return owners
          .filter((owner) => where.spaceId.in.includes(owner.spaceId))
          .map(({ name, ...owner }) => ({ ...owner, member: { user: { name } } }));
      },
    },
  } as unknown as Pick<PrismaClient, "spaceMember">;
  return { prisma, asked };
}

function navigation(current: string, spaces: [id: string, name: string][]): SpaceNavigation {
  const space = (id: string, name: string) => ({
    id,
    name,
    isDefault: false,
    hasContent: false,
    bots: [],
    groups: [],
    externalConversations: [],
    botSections: [],
  });
  const currentName = spaces.find(([id]) => id === current)?.[1] ?? "";
  return {
    firstBotDue: false,
    current: { ...space(current, currentName) },
    spaces: spaces.map(([id, name]) => space(id, name)),
  };
}

const names = (result: SpaceNavigation) => result.spaces.map((space) => space.name);

describe("withDistinctSpaceNames", () => {
  it("names the owner of a Space whose name clashes with the member's own", async () => {
    const { prisma } = db([
      { spaceId: "mine", userId: "me", role: "owner", name: "Semih" },
      { spaceId: "theirs", userId: "ayse", role: "owner", name: "Ayşe" },
    ]);
    const result = await withDistinctSpaceNames(
      prisma,
      "me",
      navigation("theirs", [
        ["mine", "Personal"],
        ["theirs", "Personal"],
        ["work", "Work"],
      ]),
    );
    expect(names(result)).toEqual(["Personal", "Personal (Ayşe)", "Work"]);
    expect(result.current.name).toBe("Personal (Ayşe)");
  });

  it("treats names differing only in case or spacing as the same", async () => {
    const { prisma } = db([
      { spaceId: "a", userId: "ayse", role: "member,owner", name: "Ayşe" },
      { spaceId: "b", userId: "ali", role: "owner", name: "Ali" },
    ]);
    const result = await withDistinctSpaceNames(
      prisma,
      "me",
      navigation("a", [
        ["a", "Personal"],
        ["b", " personal"],
      ]),
    );
    expect(names(result)).toEqual(["Personal (Ayşe)", " personal (Ali)"]);
  });

  it("keeps the name of a Space the member owns with someone else", async () => {
    const { prisma } = db([
      { spaceId: "shared", userId: "ayse", role: "owner", name: "Ayşe" },
      { spaceId: "shared", userId: "me", role: "owner", name: "Semih" },
      { spaceId: "theirs", userId: "ali", role: "owner", name: "Ali" },
    ]);
    const result = await withDistinctSpaceNames(
      prisma,
      "me",
      navigation("shared", [
        ["shared", "Team"],
        ["theirs", "Team"],
      ]),
    );
    expect(names(result)).toEqual(["Team", "Team (Ali)"]);
  });

  it("names the first owner, never a member or an owner without a name", async () => {
    const { prisma } = db([
      { spaceId: "a", userId: "guest", role: "member", name: "Guest" },
      { spaceId: "a", userId: "ayse", role: "owner", name: "  " },
      { spaceId: "b", userId: "ali", role: "owner", name: "Ali" },
      { spaceId: "b", userId: "can", role: "owner", name: "Can" },
    ]);
    const result = await withDistinctSpaceNames(
      prisma,
      "me",
      navigation("a", [
        ["a", "Personal"],
        ["b", "Personal"],
      ]),
    );
    expect(names(result)).toEqual(["Personal", "Personal (Ali)"]);
  });

  it("reads nothing when no names clash", async () => {
    const { prisma, asked } = db([]);
    const before = navigation("a", [
      ["a", "Personal"],
      ["b", "Work"],
    ]);
    expect(await withDistinctSpaceNames(prisma, "me", before)).toBe(before);
    expect(asked).toEqual([]);
  });
});
