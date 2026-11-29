// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const REDUCED = "(prefers-reduced-motion: reduce)";
const mounted: Array<() => void> = [];

function preferReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === REDUCED && reduce }));
}

async function mountFresh() {
  vi.resetModules();
  const { DozoDragonAsleep } = await import("./dozo-dragon-asleep");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const mountOne = () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(<DozoDragonAsleep />));
    const unmount = () => {
      act(() => root.unmount());
      container.remove();
    };
    mounted.push(unmount);
    return { container, unmount };
  };
  return mountOne;
}

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.unstubAllGlobals();
});

describe("the dragon asleep behind an empty chat", () => {
  it("is the landing page's sleeping dragon, decoration only, with its eyes over the image", async () => {
    preferReducedMotion(false);
    const { container } = (await mountFresh())();
    const dragon = container.querySelector(".dozo-dragon-asleep");
    expect(dragon?.getAttribute("aria-hidden")).toBe("true");
    expect(dragon?.querySelector("img")?.getAttribute("src")).toBe("/dozo-dragon-asleep.svg");
    expect(dragon?.querySelector("img")?.getAttribute("alt")).toBe("");
    expect(dragon?.querySelectorAll(".dd-eyes circle")).toHaveLength(2);
    expect(container.textContent).toBe("");
  });

  it("opens its eyes once per page load, the first time it is shown", async () => {
    preferReducedMotion(false);
    const mount = await mountFresh();
    const first = mount();
    expect(first.container.querySelector(".dozo-dragon-asleep")?.hasAttribute("data-peek")).toBe(
      true,
    );
    first.unmount();
    const again = mount();
    expect(again.container.querySelector(".dozo-dragon-asleep")?.hasAttribute("data-peek")).toBe(
      false,
    );
  });

  it("never opens them for someone who prefers reduced motion", async () => {
    preferReducedMotion(true);
    const { container } = (await mountFresh())();
    expect(container.querySelector(".dozo-dragon-asleep")?.hasAttribute("data-peek")).toBe(false);
  });

  it("starts no timer of its own", async () => {
    preferReducedMotion(false);
    vi.useFakeTimers();
    const mount = await mountFresh();
    mount();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
