// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Bot } from "@rakazo/contracts";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommandPalette } from "./dozo-command-palette";

const bots = [
  { id: "bot-1", name: "First", description: "", preview: "", avatarSet: "default" },
  { id: "bot-2", name: "Second", description: "", preview: "", avatarSet: "default" },
] as unknown as Bot[];

let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.scrollIntoView = () => {};
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

// The shell's shape: the palette is mounted only while open, and the composer is one per chat,
// which for a newly opened chat appears a moment after it is chosen.
function Shell() {
  const [open, setOpen] = useState(true);
  const [chosen, setChosen] = useState("bot-1");
  const [shown, setShown] = useState("bot-1");
  useEffect(() => {
    const timer = setTimeout(() => setShown(chosen), 100);
    return () => clearTimeout(timer);
  }, [chosen]);
  return (
    <I18nProvider i18n={i18n}>
      <main data-space-switch="main">
        <div data-testid="composer-field" key={shown}>
          <textarea aria-label={`Message ${shown}`} />
        </div>
      </main>
      {open ? (
        <CommandPalette
          open
          onOpenChange={setOpen}
          bots={bots}
          onSelectBot={setChosen}
          actions={[]}
        />
      ) : null}
    </I18nProvider>
  );
}

it.each(["bot-1", "bot-2"])("focuses the composer of the chosen chat (%s)", async (botId) => {
  await act(async () => root.render(<Shell />));

  await act(async () => {
    document.querySelector<HTMLElement>(`[data-testid="command-palette-bot-${botId}"]`)!.click();
  });
  // Twice: the late composer is drawn when the first wait ends, and focus is taken again in the next.
  const wait = () => act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await wait();
  await wait();

  expect(document.activeElement?.getAttribute("aria-label")).toBe(`Message ${botId}`);
});
