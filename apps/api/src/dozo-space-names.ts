import type { SpaceNavigation } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { isOwnerRole } from "@rakazo/db";

const clashKey = (name: string) => name.trim().toLocaleLowerCase();

/**
 * Two Spaces of one name (every account's first is "Personal") cannot be told apart in a list.
 * Where names clash, a Space the member does not own is shown with its owner's name, as
 * "Personal (Ayşe)"; the member's own keep their name, so renaming one still starts from what is
 * stored. Only what this member is sent changes, never the stored name.
 */
export async function withDistinctSpaceNames(
  prisma: Pick<PrismaClient, "spaceMember">,
  userId: string,
  navigation: SpaceNavigation,
): Promise<SpaceNavigation> {
  const byName = new Map<string, string[]>();
  for (const { id, name } of navigation.spaces)
    byName.set(clashKey(name), [...(byName.get(clashKey(name)) ?? []), id]);
  const clashing = [...byName.values()].filter((ids) => ids.length > 1).flat();
  if (clashing.length === 0) return navigation;
  const owners = await prisma.spaceMember.findMany({
    where: { spaceId: { in: clashing }, role: { contains: "owner" } },
    select: {
      spaceId: true,
      userId: true,
      role: true,
      member: { select: { user: { select: { name: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });
  const ownerNames = new Map<string, string | null>();
  for (const owner of owners) {
    if (!isOwnerRole(owner.role)) continue;
    // A Space this member owns, alone or with others, is theirs and keeps its name.
    if (owner.userId === userId) ownerNames.set(owner.spaceId, null);
    else if (!ownerNames.has(owner.spaceId)) ownerNames.set(owner.spaceId, owner.member.user.name);
  }
  const shown = (space: { id: string; name: string }) => {
    const owner = ownerNames.get(space.id)?.trim();
    return owner ? `${space.name} (${owner})` : space.name;
  };
  return {
    ...navigation,
    current: { ...navigation.current, name: shown(navigation.current) },
    spaces: navigation.spaces.map((space) => ({ ...space, name: shown(space) })),
  };
}
