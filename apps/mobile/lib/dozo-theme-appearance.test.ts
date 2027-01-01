import type { ColorTokens } from "@rakazo/ui-tokens";
import {
  darkTokens,
  lightTokens,
  tokensForTheme,
  UI_APPEARANCE_STORAGE_KEY,
  UI_THEME_STORAGE_KEY,
} from "@rakazo/ui-tokens";
import { defaultCustomTheme } from "@rakazo/ui-tokens/custom-theme";
import { dozoTheme } from "@rakazo/ui-tokens/dozo-themes";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Links read in the ink, not upstream's blue.
const ink = (tokens: ColorTokens) => ({ ...tokens, link: tokens.foreground });

// The anchored rules in apps/mobile/lib/appearance/appearance.ts and user-bubble.ts, on the branded tree: the
// phone's own appearance module paints a saved theme, tells its subscribers, and starts plain when
// what was saved no longer fits.

const store = new Map<string, string>();
let colorScheme: "light" | "dark" = "dark";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    store.delete(key);
  }),
}));

vi.mock("react-native", () => ({
  Appearance: {
    getColorScheme: () => colorScheme,
    setColorScheme: () => undefined,
    addChangeListener: () => ({ remove: () => undefined }),
  },
}));

beforeEach(() => {
  store.clear();
  colorScheme = "dark";
  vi.resetModules();
});

describe("the phone's appearance with a saved theme", () => {
  it("paints the theme the next start over its own tone", async () => {
    store.set(UI_APPEARANCE_STORAGE_KEY, "dark");
    store.set("dozo.uiTheme", "yoru");
    const { loadAppearancePreference, mobileTokens } = await import("./appearance/appearance");
    await loadAppearancePreference();
    expect(mobileTokens().background).toBe(dozoTheme("yoru")?.palette.background);
    expect(mobileTokens().destructive).toBe(darkTokens.destructive);
  });

  it("starts plain Light or Dark when the saved theme is gone or beside the other tone", async () => {
    store.set(UI_APPEARANCE_STORAGE_KEY, "light");
    store.set("dozo.uiTheme", "yoru");
    const { loadAppearancePreference, mobileTokens } = await import("./appearance/appearance");
    await loadAppearancePreference();
    expect(mobileTokens()).toEqual(ink(lightTokens));
    store.set("dozo.uiTheme", "neon");
    await loadAppearancePreference();
    expect(mobileTokens()).toEqual(ink(lightTokens));
  });

  it("starts plain when the choice is System, whatever theme was left behind", async () => {
    store.set(UI_APPEARANCE_STORAGE_KEY, "system");
    store.set("dozo.uiTheme", "sumi");
    const { loadAppearancePreference, mobileTokens } = await import("./appearance/appearance");
    await loadAppearancePreference();
    expect(mobileTokens()).toEqual(ink(darkTokens));
  });

  it("restores a preset ahead of a stale name, keeping the independent message color", async () => {
    store.set(UI_APPEARANCE_STORAGE_KEY, "light");
    store.set(UI_THEME_STORAGE_KEY, "paper");
    store.set("dozo.uiTheme", "washi");
    store.set("dozo.uiBubble", "neutral");
    const { loadAppearancePreference, mobileTokens } = await import("./appearance/appearance");
    const { getDozoBubble, getDozoTheme } = await import("./dozo-theme");
    await loadAppearancePreference();
    expect(getDozoTheme()).toBeUndefined();
    expect(getDozoBubble()).toBe("neutral");
    expect(mobileTokens()).toEqual(tokensForTheme("paper", "light"));
  });

  it("switches both native sheets and the screen without losing custom colors", async () => {
    const { mobileTokens, setAppearancePreference } = await import("./appearance/appearance");
    const { getDozoTheme } = await import("./dozo-theme");
    const themes = await import("./dozo-theme-store");
    const custom = defaultCustomTheme();
    await themes.setCustomTheme(custom);
    await setAppearancePreference("dark");
    await themes.setThemePreference("custom");
    const before = mobileTokens();
    expect(themes.tokensForAppearance("dark")).toBe(before);
    expect(mobileTokens("light")).not.toBe(before);
    await themes.setCustomTheme({ ...custom, dark: { ...custom.dark, background: "#182333" } });
    expect(mobileTokens()).not.toBe(before);
    expect(mobileTokens().background).toBe("#182333");
    expect(themes.tokensForAppearance("dark")).toBe(mobileTokens());
    themes.setDozoTheme("yoru");
    expect(themes.getCachedThemePreference()).toBe("default");
    expect(mobileTokens().background).toBe(dozoTheme("yoru")?.palette.background);
    const version = themes.getThemeSnapshotVersion();
    themes.setDozoTheme("sumi");
    expect(themes.getThemeSnapshotVersion()).not.toBe(version);
    expect(themes.tokensForAppearance("dark")).toBe(mobileTokens());
    await themes.setThemePreference("custom");
    expect(getDozoTheme()).toBeUndefined();
    expect(mobileTokens().background).toBe("#182333");
    await themes.setThemePreference("default");
    expect(mobileTokens()).toEqual(ink(darkTokens));
  });

  it("tells whoever follows the appearance when the theme changes within one tone", async () => {
    const { subscribeAppearance, mobileTokens } = await import("./appearance/appearance");
    const { setDozoTheme, setDozoBubble } = await import("./dozo-theme-store");
    const listener = vi.fn();
    const stop = subscribeAppearance(listener);
    setDozoTheme("hoji");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(mobileTokens("dark").background).toBe(dozoTheme("hoji")?.palette.background);
    setDozoBubble("neutral");
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    setDozoBubble("bot");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps the bot's color in the bubble, and drops it when Message color is Neutral", async () => {
    const { withUserBubble } = await import("./messages/user-bubble");
    const { setDozoBubble } = await import("./dozo-theme-store");
    const bot = { background: "#aa3322", foreground: "#ffffff" };
    expect(withUserBubble(darkTokens, bot).chatUser).toBe("#aa3322");
    expect(withUserBubble(darkTokens, undefined)).toBe(darkTokens);
    setDozoBubble("neutral");
    expect(withUserBubble(darkTokens, bot)).toBe(darkTokens);
  });
});
