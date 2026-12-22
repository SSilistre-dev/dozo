import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Messages } from "@lingui/core";
import { i18n } from "@lingui/core";
import { DEFAULT_NEW_BOT_AVATAR_SET, resolveBotAvatarSet } from "@rakazo/contracts";
import { notificationAvatarSource } from "@rakazo/core";
import { avatarLabel, avatarPackOptions } from "@rakazo/i18n/avatar-label";
import { messages as en } from "@rakazo/i18n/locales/en/messages.po";
import { messages as tr } from "@rakazo/i18n/locales/tr/messages.po";
import { beforeEach, expect, it, vi } from "vitest";

// Runs on the branded tree only: the Turkish lines are in the fork's catalog block.

const repo = (path: string) => readFileSync(join(import.meta.dirname, "../../../..", path), "utf8");

beforeEach(() => {
  i18n.load({ en: en as Messages, tr: tr as Messages });
  i18n.activate("en");
});

it("names the first and the plain set for what they are, in English and Turkish", () => {
  expect([avatarLabel("organic"), avatarLabel("rakazo")]).toEqual(["Character", "Simple"]);
  i18n.activate("tr");
  expect([avatarLabel("organic"), avatarLabel("rakazo")]).toEqual(["Karakter", "Sade"]);
});

it("says the English where no language is active yet", async () => {
  vi.resetModules();
  const fresh = await import("@rakazo/i18n/avatar-label");
  expect([fresh.avatarLabel("organic"), fresh.avatarLabel("rakazo")]).toEqual([
    "Character",
    "Simple",
  ]);
});

it("offers only packs that draw the bot differently, in the picker every page shares", () => {
  const { choices, label } = avatarPackOptions("organic", () => undefined);
  expect(label).toBe("Character");
  expect(choices).toEqual([
    { key: "organic", label: "Character" },
    { key: "birds", label: "Birds" },
  ]);
  const drawings = choices.map(({ key }) =>
    notificationAvatarSource({ id: "bot-1", color: "#FF781C", avatarSet: key }),
  );
  expect(new Set(drawings).size).toBe(choices.length);
  for (const file of [
    "apps/web/src/pages/shell/bots/avatar-pack-picker.tsx",
    "apps/mobile/components/bots/avatar-pack-picker.tsx",
  ]) {
    expect(repo(file), file).toContain("avatarPackOptions(");
  }
  // The phone draws a bot with the same pack as the picker names; the web's test is in ui-web.
  expect(repo("apps/mobile/components/bots/bot-avatar.tsx")).toContain(
    "dozoAvatarPack(props.avatarSet)",
  );
});

it("shows a stored set that is not offered as the character it is drawn as", () => {
  const changed = vi.fn();
  for (const set of ["rakazo", "graphic", "matte"] as const) {
    const picker = avatarPackOptions(set, changed);
    expect([picker.value, picker.label]).toEqual(["organic", "Character"]);
    picker.select("organic");
    expect(changed).not.toHaveBeenCalled();
    picker.select("birds");
    expect(changed).toHaveBeenCalledExactlyOnceWith("birds");
    changed.mockClear();
  }
  expect(avatarPackOptions(undefined, changed).value).toBe("");
});

it("starts a new account and a new bot on Character, and an account with no saved choice too", () => {
  expect(DEFAULT_NEW_BOT_AVATAR_SET).toBe("organic");
  expect(resolveBotAvatarSet(undefined)).toBe("organic");
  expect(resolveBotAvatarSet(null)).toBe("organic");
  const schema = repo("packages/db/prisma/schema.prisma");
  expect(schema).toMatch(/botAvatarSet\s+String\s+@default\("organic"\)/);
  expect(schema).toMatch(/\bavatarSet\s+String\s+@default\("organic"\)/);
});
