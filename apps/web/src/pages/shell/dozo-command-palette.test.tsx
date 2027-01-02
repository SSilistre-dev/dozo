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
  vi.useFakeTimers();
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
  vi.useRealTimers();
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
  // Commit the delayed composer, then let the next frame restore its focus.
  await act(() => vi.advanceTimersByTimeAsync(100));
  await act(() => vi.advanceTimersByTimeAsync(32));

  expect(document.activeElement?.getAttribute("aria-label")).toBe(`Message ${botId}`);
});

it("leaves the user's new focus alone and stops trying after the chat has settled", async () => {
  await act(async () => root.render(<Shell />));
  await act(async () => {
    document.querySelector<HTMLElement>('[data-testid="command-palette-bot-bot-2"]')!.click();
  });
  await act(() => vi.advanceTimersByTimeAsync(32));
  const search = document.body.appendChild(document.createElement("input"));
  search.focus();
  await act(() => vi.advanceTimersByTimeAsync(100));
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(document.activeElement).toBe(search);

  search.blur();
  await act(() => vi.advanceTimersByTimeAsync(64));
  expect(document.activeElement).toBe(document.body);
});
