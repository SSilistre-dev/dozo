// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function screen(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 767px)" && width < 768,
  }));
}

async function load() {
  // A fresh module is a fresh page load.
  vi.resetModules();
  return import("./dozo-right-panel-state");
}

const key = "rakazo:right-panel-state:user:space:bot:bot-1";

describe("the bot panel after a page load", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("stays closed on a narrow screen though it was left open", async () => {
    screen(1280);
    (await load()).writeRightPanelState(key, "settings");
    screen(390);
    expect((await load()).readRightPanelState(key)).toEqual({ panel: null });
  });

  it("reopens on a wide screen", async () => {
    screen(1280);
    (await load()).writeRightPanelState(key, "settings");
    expect((await load()).readRightPanelState(key)).toEqual({ panel: "settings" });
  });

  it("opens on a narrow screen when set since the page loaded", async () => {
    screen(390);
    const page = await load();
    page.writeRightPanelState(key, "settings");
    expect(page.readRightPanelState(key)).toEqual({ panel: "settings" });
  });
});
