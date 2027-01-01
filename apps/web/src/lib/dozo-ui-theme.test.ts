// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dozoBubblePreference,
  dozoThemePreference,
  setDozoBubble,
  setDozoTheme,
  setUiAppearance,
  useDozoNeutralBubble,
} from "./dozo-ui-theme";
import {
  uiAppearancePreference,
  uiCustomThemePreference,
  uiThemePreference,
} from "./preferences/ui-appearance";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const root = document.documentElement;
const originalCustomTheme = uiCustomThemePreference.get();

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

/** What another tab's choice looks like here: the storage write, then its event. */
function fromAnotherTab(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
}

afterEach(() => {
  uiThemePreference.set("default");
  uiCustomThemePreference.set(originalCustomTheme);
  setUiAppearance("dark");
  setDozoBubble("bot");
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("named theme", () => {
  it("is stored beside upstream's choice, which keeps its tone", () => {
    setDozoTheme({ id: "washi", tone: "light" });
    expect(localStorage.getItem("dozo.uiTheme")).toBe("washi");
    expect(root.dataset.skin).toBe("washi");
    expect(uiAppearancePreference.get()).toBe("light");
    expect(root.dataset.theme).toBe("light");
    expect(dozoThemePreference.get()).toBe("washi");
  });

  it("goes when System, Light or Dark is chosen, from settings or the command menu", () => {
    setDozoTheme({ id: "yoru", tone: "dark" });
    setUiAppearance("system");
    expect(localStorage.getItem("dozo.uiTheme")).toBeNull();
    expect(root.dataset.skin).toBeUndefined();
    expect(uiAppearancePreference.get()).toBe("system");
  });

  it("switches palettes both ways and keeps the custom colours for later", () => {
    const custom = uiCustomThemePreference.get();
    uiCustomThemePreference.set({ ...custom, dark: { ...custom.dark, background: "#182838" } });
    setUiAppearance("dark");
    uiThemePreference.set("custom");
    expect(root.style.getPropertyValue("--background")).toBe("#182838");
    setDozoTheme({ id: "washi", tone: "light" });
    expect(root.style.getPropertyValue("--background")).toBe("");
    expect(root.dataset.uiTheme).toBeUndefined();
    expect(root.dataset.skin).toBe("washi");
    expect(uiThemePreference.get()).toBe("default");
    uiThemePreference.set("paper");
    expect(root.dataset.skin).toBeUndefined();
    expect(localStorage.getItem("dozo.uiTheme")).toBeNull();
    expect(root.dataset.uiTheme).toBe("paper");
    expect(root.dataset.theme).toBe("light");
    setDozoTheme({ id: "sumi", tone: "dark" });
    expect(root.dataset.uiTheme).toBeUndefined();
    uiThemePreference.set("custom");
    expect(root.dataset.skin).toBeUndefined();
    expect(root.style.getPropertyValue("--background")).toBe("#182838");
  });
});

describe("another tab", () => {
  it("brings its theme here: the page's mark and upstream's stored tone", () => {
    fromAnotherTab("dozo.uiTheme", "sumi");
    expect(root.dataset.skin).toBe("sumi");
    expect(root.dataset.theme).toBe("dark");
    fromAnotherTab("dozo.uiTheme", null);
    expect(root.dataset.skin).toBeUndefined();
  });

  it("brings its message color here: the bubble and the page's mark agree", () => {
    fromAnotherTab("dozo.uiBubble", "neutral");
    expect(dozoBubblePreference.get()).toBe("neutral");
    expect(root.dataset.bubble).toBe("neutral");
    fromAnotherTab("dozo.uiBubble", null);
    expect(root.dataset.bubble).toBeUndefined();
  });
});

describe("message color", () => {
  it("is the bot's colour unless neutral was chosen, and an unknown value reads as the default", () => {
    expect(dozoBubblePreference.get()).toBe("bot");
    setDozoBubble("neutral");
    expect(localStorage.getItem("dozo.uiBubble")).toBe("neutral");
    expect(root.dataset.bubble).toBe("neutral");
    setDozoBubble("bot");
    expect(localStorage.getItem("dozo.uiBubble")).toBeNull();
    expect(root.dataset.bubble).toBeUndefined();
    localStorage.setItem("dozo.uiBubble", "pink");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "dozo.uiBubble", storageArea: localStorage }),
    );
    expect(dozoBubblePreference.get()).toBe("bot");
    localStorage.setItem("dozo.uiBubble", "neutral");
    window.dispatchEvent(
      new StorageEvent("storage", { key: "dozo.uiBubble", storageArea: localStorage }),
    );
    expect(dozoBubblePreference.get()).toBe("neutral");
  });

  it("re-renders the chat when it changes", async () => {
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useDozoNeutralBubble());
      return null;
    }
    const host = document.createElement("div");
    const view = createRoot(host);
    await act(async () => view.render(createElement(Probe)));
    await act(async () => setDozoBubble("neutral"));
    expect(seen.at(0)).toBe(false);
    expect(seen.at(-1)).toBe(true);
    await act(async () => view.unmount());
  });
});
