// @vitest-environment jsdom
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const REDUCED = "(prefers-reduced-motion: reduce)";
const mounted: Array<() => void> = [];

function preferReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === REDUCED && reduce }));
}

const IDLE = 7_000;

async function mountFresh() {
  vi.resetModules();
  const { DozoDragonAsleep, IDLE_MS } = await import("./dozo-dragon-asleep");
  expect(IDLE_MS).toBe(IDLE);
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
  vi.restoreAllMocks();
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

  it("starts no timer at all for someone who prefers reduced motion", async () => {
    preferReducedMotion(true);
    vi.useFakeTimers();
    const mount = await mountFresh();
    mount();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});

describe("the sleeper left alone", () => {
  const dragon = (container: HTMLElement) => container.querySelector(".dozo-dragon-asleep");
  const roams = (container: HTMLElement) => dragon(container)?.hasAttribute("data-roam");
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const roundEnds = (container: HTMLElement, name = "dozo-dragon-roam") =>
    act(() => {
      // jsdom exposes the prefixed animation style, so React listens for the prefixed name.
      const event = new Event("webkitAnimationEnd", { bubbles: true });
      Object.assign(event, { animationName: name });
      container.querySelector(".dd-art")?.dispatchEvent(event);
    });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("wakes for a round once the chat has stayed untouched, then sleeps until a long rest is over", async () => {
    preferReducedMotion(false);
    vi.useFakeTimers();
    const { container } = (await mountFresh())();
    advance(IDLE - 100);
    expect(roams(container)).toBe(false);
    advance(200);
    expect(roams(container)).toBe(true);
    // Another animation ending (the eyes) does not end the round.
    roundEnds(container, "dozo-dragon-look");
    expect(roams(container)).toBe(true);
    roundEnds(container);
    expect(roams(container)).toBe(false);
    advance(24_000);
    expect(roams(container)).toBe(false);
    advance(17_000);
    expect(roams(container)).toBe(true);
  });

  it("waits again while the pointer moves or keys are pressed", async () => {
    preferReducedMotion(false);
    vi.useFakeTimers();
    const { container } = (await mountFresh())();
    advance(IDLE - 1_000);
    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove"));
    });
    advance(2_000);
    expect(roams(container)).toBe(false);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    });
    advance(IDLE - 100);
    expect(roams(container)).toBe(false);
    advance(1_200);
    expect(roams(container)).toBe(true);
  });

  it("goes away while the composer holds text and comes back when it is cleared", async () => {
    preferReducedMotion(false);
    vi.useFakeTimers();
    const { container } = (await mountFresh())();
    const composer = document.createElement("textarea");
    document.body.append(composer);
    advance(IDLE + 100);
    expect(roams(container)).toBe(true);
    composer.value = "Hel";
    act(() => {
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dragon(container)).toBeNull();
    const editable = document.createElement("div");
    document.body.append(editable);
    act(() => {
      editable.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dragon(container)).not.toBeNull();
    expect(roams(container)).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("input"));
    });
    expect(dragon(container)).not.toBeNull();
    composer.remove();
    editable.remove();
  });

  it("leaves the first words typed into a chat that is still loading in the composer", async () => {
    preferReducedMotion(false);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const { DozoDragonAsleep } = await import("./dozo-dragon-asleep");
    let answerArrives = () => {};
    function Chat() {
      const [draft, setDraft] = useState("");
      const [answers, setAnswers] = useState(0);
      answerArrives = () => setAnswers(answers + 1);
      return (
        <>
          <DozoDragonAsleep />
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} />
        </>
      );
    }
    const chat = document.createElement("div");
    document.body.append(chat);
    const root = createRoot(chat);
    act(() => root.render(<Chat />));
    // Browsers run microtasks, where React renders what a listener set, between two listeners of
    // one typed letter; jsdom does not, so this listener after the window's does it.
    const microtasks = () => flushSync(() => {});
    document.addEventListener("input", microtasks, true);
    mounted.push(() => {
      document.removeEventListener("input", microtasks, true);
      act(() => root.unmount());
      chat.remove();
    });

    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    const composer = chat.querySelector("textarea")!;
    answerArrives();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      composer,
      "Plan the garden",
    );
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync(() => {});
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

    expect(composer.value).toBe("Plan the garden");
    expect(dragon(chat)).toBeNull();
  });

  it("stays asleep while the tab is hidden, and stops a round when it is hidden", async () => {
    preferReducedMotion(false);
    vi.useFakeTimers();
    let hidden = true;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    const { container } = (await mountFresh())();
    advance(IDLE * 3);
    expect(roams(container)).toBe(false);
    hidden = false;
    advance(1_100);
    expect(roams(container)).toBe(true);
    hidden = true;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(roams(container)).toBe(false);
    hidden = false;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(roams(container)).toBe(false);
  });

  it("never roams for someone who prefers reduced motion", async () => {
    preferReducedMotion(true);
    vi.useFakeTimers();
    const { container } = (await mountFresh())();
    advance(IDLE * 10);
    expect(roams(container)).toBe(false);
  });
});
