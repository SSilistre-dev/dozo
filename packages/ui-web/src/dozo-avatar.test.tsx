// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReactNode } from "react";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DOZO_CHARACTERS, DozoAvatar, dozoCharacterForSeed, trackDozoEyes } from "./dozo-avatar.js";

const MOCKUP_SEEDS = ["sora", "kumo", "hana", "taro", "yuki", "mochi"];

const mounted: Array<() => void> = [];

function mount(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  let done = false;
  const unmount = () => {
    if (done) return;
    done = true;
    act(() => root.unmount());
    container.remove();
  };
  mounted.push(unmount);
  const rerender = (next: ReactNode) => act(() => root.render(next));
  return { container, unmount, rerender };
}

function pointerMoveAdds(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter(([type]) => type === "pointermove").length;
}

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DozoAvatar identity", () => {
  it("picks the same character for the same seed", () => {
    for (const seed of ["bot-1", "bot-2", "a long bot name", ""]) {
      expect(dozoCharacterForSeed(seed)).toBe(dozoCharacterForSeed(seed));
      expect(DOZO_CHARACTERS).toContain(dozoCharacterForSeed(seed));
    }
    const a = renderToString(<DozoAvatar seed="bot-1" />);
    const b = renderToString(<DozoAvatar seed="bot-1" />);
    expect(a).toBe(b);
  });

  it("maps the six mockup seeds to six distinct characters", () => {
    const characters = MOCKUP_SEEDS.map((seed) => dozoCharacterForSeed(seed));
    expect(new Set(characters).size).toBe(6);
    expect(characters).toEqual(MOCKUP_SEEDS);
    expect(dozoCharacterForSeed("Sora")).toBe("sora");
  });

  it("spreads other seeds over every character", () => {
    const seen = new Set(Array.from({ length: 200 }, (_, i) => dozoCharacterForSeed(`bot-${i}`)));
    expect(seen.size).toBe(6);
  });

  it("gives each character its own colour for both themes", () => {
    const colours = new Set<string | undefined>();
    for (const seed of MOCKUP_SEEDS) {
      const html = renderToString(<DozoAvatar seed={seed} />);
      expect(html).toContain(`data-character="${seed}"`);
      const colour = html.match(/--dozo-tile:(light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\))/i)?.[1];
      expect(colour).toBeDefined();
      colours.add(colour);
    }
    expect(colours.size).toBe(6);
  });

  it("draws no tile: a head with a visor hole, eyes and one accessory in the character's colour", () => {
    for (const seed of MOCKUP_SEEDS) {
      const html = renderToString(<DozoAvatar seed={seed} />);
      expect(html).not.toContain('width="64"');
      // The head path holds two outlines, the head and the visor cut out of it.
      const head = html.match(/<path class="da-body" d="(M[^"]+ZM[^"]+Z)"/)?.[1];
      expect(head?.match(/Z/g)).toHaveLength(2);
      expect(html).toMatch(
        /<g class="da-eyes"><g class="da-blink"><(?:circle|ellipse|path) class="da-(?:body|line)"/,
      );
      expect(html).toMatch(/<g class="da-feature">.*class="da-accent"/);
    }
  });

  it("respects an explicit colour and keeps the seed-based character", () => {
    const plain = renderToString(<DozoAvatar seed="bot-7" />);
    const painted = renderToString(<DozoAvatar seed="bot-7" color="#ff00aa" />);
    const character = dozoCharacterForSeed("bot-7");
    expect(plain).toContain(`data-character="${character}"`);
    expect(painted).toContain(`data-character="${character}"`);
    expect(painted).toContain("--dozo-tile:#ff00aa");
    expect(painted).not.toContain("light-dark");
  });

  it("paints a colourless bot's accessory in the head's ink", () => {
    const html = renderToString(<DozoAvatar seed="bot-7" color={null} />);
    expect(html).toContain("--dozo-tile:var(--dozo-body)");
    expect(html).not.toContain("light-dark");
  });

  it("draws the character it is given, and keeps the seed for the blink rhythm", () => {
    const given = renderToString(<DozoAvatar seed="bot-1" character="hana" />);
    expect(given).toContain('data-character="hana"');
    const delay = (html: string) => html.match(/--dozo-blink-delay:([^;"]+)/)?.[1];
    expect(delay(given)).toBe(delay(renderToString(<DozoAvatar seed="bot-1" />)));
  });

  it("ignores a colour that is not a hex value", () => {
    const html = renderToString(<DozoAvatar seed="bot-7" color="red; background:url(x)" />);
    expect(html).not.toContain("red");
    expect(html).toContain("--dozo-tile:light-dark(");
  });
});

describe("DozoAvatar markup", () => {
  it.each(["working", "waiting", "idle"] as const)("applies the %s state class", (state) => {
    const html = renderToString(<DozoAvatar seed="sora" state={state} />);
    expect(html).toContain(`dozo-avatar-${state}`);
    expect(html).toContain(`data-state="${state}"`);
  });

  it("sizes the avatar inline and merges className", () => {
    const html = renderToString(<DozoAvatar seed="sora" size={72} className="extra" />);
    expect(html).toMatch(/style="[^"]*width:72px;height:72px/);
    expect(html).toContain("dozo-avatar");
    expect(html).toContain("extra");
  });

  it("is hidden from assistive tech without a title and labelled with one", () => {
    expect(renderToString(<DozoAvatar seed="sora" />)).toContain('aria-hidden="true"');
    const labelled = renderToString(<DozoAvatar seed="sora" title="Sora is working" />);
    expect(labelled).toContain('role="img"');
    expect(labelled).toContain('aria-label="Sora is working"');
  });

  it("turns the idle motion off below 32 px", () => {
    expect(renderToString(<DozoAvatar seed="sora" size={28} />)).toContain('data-motion="still"');
    expect(renderToString(<DozoAvatar seed="sora" size={32} />)).toContain('data-motion="full"');
  });

  it("renders on the server without touching window, document or matchMedia", () => {
    const trap = (name: string) =>
      new Proxy(
        {},
        {
          get() {
            throw new Error(`${name} touched during server render`);
          },
        },
      );
    vi.stubGlobal("window", trap("window"));
    vi.stubGlobal("document", trap("document"));
    vi.stubGlobal("matchMedia", trap("matchMedia"));
    const html = renderToString(<DozoAvatar seed="hana" state="waiting" size={72} />);
    expect(html).toContain('data-character="hana"');
  });

  it("can be imported where window does not exist", async () => {
    vi.resetModules();
    vi.stubGlobal("window", undefined);
    const fresh = await import("./dozo-avatar.js");
    expect(fresh.DOZO_CHARACTERS).toHaveLength(6);
  });
});

describe("DozoAvatar pointer tracking", () => {
  it("shares one pointer listener across every mounted avatar and removes it on unmount", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const first = mount(<DozoAvatar seed="sora" size={72} />);
    const second = mount(<DozoAvatar seed="kumo" size={36} />);
    expect(pointerMoveAdds(add)).toBe(1);
    first.unmount();
    expect(pointerMoveAdds(remove)).toBe(0);
    second.unmount();
    expect(pointerMoveAdds(remove)).toBe(1);
  });

  it("attaches no pointer listener when interactive is false", () => {
    const add = vi.spyOn(window, "addEventListener");
    mount(<DozoAvatar seed="sora" size={72} interactive={false} />);
    expect(pointerMoveAdds(add)).toBe(0);
  });

  it("attaches no pointer listener below 32 px", () => {
    const add = vi.spyOn(window, "addEventListener");
    mount(<DozoAvatar seed="sora" size={28} />);
    expect(pointerMoveAdds(add)).toBe(0);
  });

  it("moves the eyes towards the pointer and runs no frames once unmounted", () => {
    vi.useFakeTimers();
    const { container, unmount } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const eyes = container.querySelector<SVGGElement>(".da-eyes");
    expect(eyes).not.toBeNull();
    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400, clientY: 0 }));
      vi.advanceTimersByTime(400);
    });
    const match = eyes?.style.transform.match(/translate\(([-\d.]+)px/);
    expect(Number(match?.[1])).toBeGreaterThan(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("DozoAvatar cleanup", () => {
  it("removes every listener, observer and frame it added once the last avatar unmounts", () => {
    vi.useFakeTimers();
    const media = preferReducedMotion(false);
    const resize = fakeObserver();
    const intersection = fakeObserver();
    vi.stubGlobal("ResizeObserver", resize.Observer);
    vi.stubGlobal("IntersectionObserver", intersection.Observer);
    // window's own methods are copies in this environment, so both it and the prototype are watched.
    type Call = [target: unknown, type: unknown, listener: unknown, capture: boolean];
    const spies = [window, EventTarget.prototype].map((host) => ({
      add: vi.spyOn(host, "addEventListener"),
      remove: vi.spyOn(host, "removeEventListener"),
    }));
    const read = (spy: (typeof spies)[number]["add"]): Call[] =>
      spy.mock.calls.map(([type, listener, options], index) => [
        spy.mock.contexts[index],
        type,
        listener,
        options === true || (typeof options === "object" && options?.capture === true),
      ]);
    const added = () => spies.flatMap((spy) => read(spy.add));
    const removed = () => spies.flatMap((spy) => read(spy.remove));

    const first = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    const second = mount(<DozoAvatar seed="kumo" size={36} state="working" />);
    const small = mount(<DozoAvatar seed="hana" size={28} />);
    // Only what the avatars add: React's own root listeners sit on the containers.
    const own = (calls: Call[]) =>
      calls.filter(
        ([target]) =>
          target === window ||
          target === document.documentElement ||
          (target instanceof Element && target.closest(".dozo-avatar") !== null),
      );
    const types = new Set(own(added()).map(([, type]) => type));
    for (const type of ["pointermove", "blur", "resize", "scroll", "pointerleave"]) {
      expect(types).toContain(type);
    }
    expect(types).toContain("animationcancel");
    expect(media.listeners.size).toBe(1);
    expect(resize.instances.flatMap((observer) => [...observer.observed])).toHaveLength(2);
    expect(intersection.instances.flatMap((observer) => [...observer.observed])).toHaveLength(3);

    pointerAt(400);
    hover(first.container, true);
    hover(first.container, false);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    first.unmount();
    second.unmount();
    small.unmount();

    const gone = removed();
    const pending = own(added()).filter(
      ([target, type, listener, capture]) =>
        !gone.some(
          (call) =>
            call[0] === target && call[1] === type && call[2] === listener && call[3] === capture,
        ),
    );
    expect(pending.map(([, type]) => type)).toEqual([]);
    expect(media.listeners.size).toBe(0);
    for (const observer of [...resize.instances, ...intersection.instances]) {
      expect(observer.observed.size).toBe(0);
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("DozoAvatar timers", () => {
  it("keeps no timer for a small avatar, so blinking costs nothing per instance", () => {
    vi.useFakeTimers();
    const { unmount } = mount(<DozoAvatar seed="sora" size={28} />);
    expect(vi.getTimerCount()).toBe(0);
    unmount();
  });

  it("leaves no timer or frame behind when a hovered avatar unmounts", () => {
    vi.useFakeTimers();
    const { container, unmount } = mount(<DozoAvatar seed="taro" size={72} state="idle" />);
    const root = container.querySelector(".dozo-avatar");
    act(() => {
      root?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      root?.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts no timer of its own while avatars mount, track, hover and unmount", () => {
    // test-kalitesi: yoksay The contract is zero timer registrations throughout the interaction.
    vi.useFakeTimers();
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const interval = vi.spyOn(globalThis, "setInterval");
    const { container, unmount } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    mount(<DozoAvatar seed="kumo" size={28} />);
    pointerAt(400);
    hover(container, true);
    advance(1000);
    hover(container, false);
    advance(3000);
    unmount();
    expect(timeout).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
  });
});

// jsdom exposes the Webkit-prefixed animation style property, so React listens for the prefixed name.
const ANIMATION_END = "webkitAnimationEnd";
const REDUCED = "(prefers-reduced-motion: reduce)";

type MediaListener = (event: { matches: boolean }) => void;

/** A reduced-motion media query the test can flip, with the change listeners it was given. */
function preferReducedMotion(reduce: boolean) {
  const listeners = new Set<MediaListener>();
  const query = {
    matches: reduce,
    addEventListener: (_type: string, listener: MediaListener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: MediaListener) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", (text: string) => (text === REDUCED ? query : { matches: false }));
  return {
    listeners,
    set(next: boolean) {
      query.matches = next;
      act(() => {
        for (const listener of listeners) listener({ matches: next });
      });
    },
  };
}

/** Stands in for IntersectionObserver or ResizeObserver and lets a test deliver entries. */
function fakeObserver() {
  const instances: Observer[] = [];
  class Observer {
    observed = new Set<Element>();
    constructor(public callback: (entries: unknown[]) => void) {
      instances.push(this);
    }
    observe(element: Element) {
      this.observed.add(element);
    }
    unobserve(element: Element) {
      this.observed.delete(element);
    }
    disconnect() {
      this.observed.clear();
    }
  }
  return { Observer, instances };
}

function eyesOf(container: HTMLElement) {
  const eyes = container.querySelector<SVGGElement>(".da-eyes");
  if (!eyes) throw new Error("no eyes");
  return eyes;
}

function eyeState(eyes: SVGGElement) {
  const match = eyes.style.transform.match(
    /translate\(([-\d.]+)px(?:,\s*([-\d.]+)px)?\)\s*scaleY\(([\d.]+)\)/,
  );
  if (!match) throw new Error(`unexpected transform "${eyes.style.transform}"`);
  return { x: Number(match[1]), y: Number(match[2] ?? 0), open: Number(match[3]) };
}

function advance(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
}

function pointerAt(clientX: number, clientY = 0) {
  act(() => {
    window.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY }));
  });
}

function hover(container: HTMLElement, entering: boolean) {
  const root = container.querySelector(".dozo-avatar");
  act(() => {
    root?.dispatchEvent(new MouseEvent(entering ? "pointerover" : "pointerout", { bubbles: true }));
  });
}

describe("DozoAvatar characters", () => {
  it("draws a different face for each character", () => {
    const markup = DOZO_CHARACTERS.map((name) => renderToString(<DozoAvatar seed={name} />));
    const faces = markup.map((html) => html.slice(html.indexOf("<svg")));
    expect(new Set(faces).size).toBe(DOZO_CHARACTERS.length);
    for (const html of markup) expect(html).toContain('class="da-eyes"');
    expect(markup[DOZO_CHARACTERS.indexOf("yuki")]).toContain(
      'class="da-line" d="M34.31 42.22Q37.07 38.46 40.66 41.44"',
    );
    expect(markup[DOZO_CHARACTERS.indexOf("mochi")]).toContain(
      'transform="translate(33 30) rotate(26)"',
    );
  });
});

describe("DozoAvatar eye motion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it.each([
    ["working", 2.56],
    ["waiting", 3.2],
  ] as const)("a %s avatar follows the pointer with its own gain", (state, shift) => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state={state} />);
    pointerAt(400);
    advance(1000);
    const eyes = eyeState(eyesOf(container));
    expect(eyes.x).toBeCloseTo(shift, 1);
    expect(eyes.y).toBeCloseTo(0, 5);
    expect(eyes.open).toBe(1);
  });

  it("keeps the eyes centred while there is no pointer, and stops touching them once settled", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    advance(500);
    const eyes = eyesOf(container);
    expect(eyeState(eyes)).toEqual({ x: 0, y: 0, open: 1 });
    const writes = vi.spyOn(eyes.style, "transform", "set");
    advance(500);
    expect(writes).not.toHaveBeenCalled();
  });

  it("a sleeping idle avatar barely moves and keeps its eyes half shut", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    pointerAt(400);
    advance(1000);
    const eyes = eyeState(eyesOf(container));
    expect(eyes.x).toBeCloseTo(0.48, 1);
    expect(eyes.open).toBeCloseTo(0.3, 2);
  });

  it("hovering wakes an idle avatar and leaving lets it fall asleep again after a pause", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    pointerAt(400);
    hover(container, true);
    advance(1000);
    const awake = eyeState(eyesOf(container));
    expect(awake.x).toBeCloseTo(2.56, 1);
    expect(awake.open).toBeCloseTo(1, 1);

    hover(container, false);
    advance(800);
    expect(eyeState(eyesOf(container)).open).toBeCloseTo(1, 1);
    advance(1500);
    const asleep = eyeState(eyesOf(container));
    expect(asleep.open).toBeCloseTo(0.3, 1);
    expect(asleep.x).toBeCloseTo(0.48, 1);
  });

  it("hovering again before the pause ends keeps it awake", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    pointerAt(400);
    hover(container, true);
    hover(container, false);
    advance(500);
    hover(container, true);
    advance(2500);
    expect(eyeState(eyesOf(container)).open).toBeCloseTo(1, 1);
  });

  it.each([
    ["the window loses focus", () => window.dispatchEvent(new Event("blur"))],
    [
      "the pointer leaves the page",
      () => document.documentElement.dispatchEvent(new Event("pointerleave")),
    ],
  ])("the eyes return to centre when %s", (_name, away) => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeGreaterThan(3);
    act(away);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(0, 1);
  });

  it.each([
    ["resize", () => window.dispatchEvent(new Event("resize"))],
    ["scroll", () => window.dispatchEvent(new Event("scroll"))],
  ])("measures the avatar again after a %s", (_name, event) => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const root = container.querySelector<HTMLElement>(".dozo-avatar");
    const rect = (left: number) => () => ({ left, top: 0, width: 0, height: 0 }) as DOMRect;
    if (root) root.getBoundingClientRect = rect(0);
    advance(50);
    if (root) root.getBoundingClientRect = rect(400);
    pointerAt(400);
    act(event);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(0, 1);
  });
});

describe("DozoAvatar reduced motion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("does not track the pointer when the user prefers reduced motion", () => {
    preferReducedMotion(true);
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(container))).toEqual({ x: 0, y: 0, open: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("follows a change of the preference while mounted, through one shared listener", () => {
    const media = preferReducedMotion(false);
    const first = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    mount(<DozoAvatar seed="kumo" size={72} state="waiting" />);
    expect(media.listeners.size).toBe(1);

    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(first.container)).x).toBeGreaterThan(3);

    media.set(true);
    advance(1000);
    expect(eyeState(eyesOf(first.container)).x).toBe(0);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(first.container)).x).toBe(0);

    media.set(false);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(first.container)).x).toBeGreaterThan(3);
  });

  it("drops the shared preference listener with the last avatar", () => {
    const media = preferReducedMotion(false);
    const only = mount(<DozoAvatar seed="sora" size={72} />);
    expect(media.listeners.size).toBe(1);
    only.unmount();
    expect(media.listeners.size).toBe(0);
  });

  it("opens a hovered idle avatar's eyes in one frame, with no eased steps between", () => {
    preferReducedMotion(true);
    const { container } = mount(<DozoAvatar seed="taro" size={72} state="idle" />);
    hover(container, true);
    advance(17);
    expect(eyeState(eyesOf(container))).toEqual({ x: 0, y: 0, open: 1 });
    hover(container, false);
    advance(1000);
    expect(eyeState(eyesOf(container)).open).toBe(0.3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("eases the same wake over several frames when the preference is off", () => {
    preferReducedMotion(false);
    const { container } = mount(<DozoAvatar seed="taro" size={72} state="idle" />);
    hover(container, true);
    advance(17);
    const { open } = eyeState(eyesOf(container));
    expect(open).toBeGreaterThan(0.3);
    expect(open).toBeLessThan(0.5);
  });

  it("does not hop on hover when the preference is on", () => {
    preferReducedMotion(true);
    const { container } = mount(<DozoAvatar seed="sora" size={72} />);
    hover(container, true);
    expect(container.querySelector("svg")?.classList.contains("is-hop")).toBe(false);
  });
});

describe("DozoAvatar frame loop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("stops requesting frames once every eye has settled, and restarts on a pointer move", () => {
    mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    expect(vi.getTimerCount()).toBe(1);
    advance(100);
    expect(vi.getTimerCount()).toBe(0);

    pointerAt(400);
    expect(vi.getTimerCount()).toBe(1);
    advance(2000);
    expect(vi.getTimerCount()).toBe(0);
    advance(2000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("wakes again for a scroll and a resize", () => {
    mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    advance(100);
    for (const event of ["scroll", "resize"]) {
      act(() => {
        window.dispatchEvent(new Event(event));
      });
      expect(vi.getTimerCount()).toBe(1);
      advance(100);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("does not measure while there is no pointer, and measures once when one appears", () => {
    // test-kalitesi: yoksay The regression is an extra layout read even when the pixels do not change.
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const rect = rectSpy(container);
    advance(100);
    for (let i = 0; i < 3; i++) {
      act(() => {
        window.dispatchEvent(new Event("scroll"));
      });
      advance(100);
    }
    expect(rect).not.toHaveBeenCalled();

    pointerAt(400);
    advance(2000);
    expect(rect).toHaveBeenCalledTimes(1);
    pointerAt(410);
    advance(2000);
    expect(rect).toHaveBeenCalledTimes(1);
  });

  it("keeps running until a left idle avatar has fallen asleep, then stops", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    advance(100);
    hover(container, true);
    advance(3000);
    expect(vi.getTimerCount()).toBe(0);
    hover(container, false);
    advance(500);
    expect(vi.getTimerCount()).toBe(1);
    advance(3000);
    expect(vi.getTimerCount()).toBe(0);
    expect(eyeState(eyesOf(container)).open).toBeCloseTo(0.3, 3);
  });

  it("marks only an awake idle avatar so CSS lets it blink", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="idle" />);
    const root = container.querySelector(".dozo-avatar");
    advance(100);
    expect(root?.hasAttribute("data-awake")).toBe(false);
    hover(container, true);
    advance(100);
    expect(root?.hasAttribute("data-awake")).toBe(true);
    hover(container, false);
    advance(3000);
    expect(root?.hasAttribute("data-awake")).toBe(false);
  });
});

function rectSpy(container: HTMLElement) {
  const root = container.querySelector<HTMLElement>(".dozo-avatar");
  if (!root) throw new Error("no root");
  return vi.spyOn(root, "getBoundingClientRect");
}

describe("DozoAvatar visibility", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("shares one observer, measures only visible avatars and pauses the others", () => {
    const io = fakeObserver();
    vi.stubGlobal("IntersectionObserver", io.Observer);
    const hidden = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const shown = mount(<DozoAvatar seed="kumo" size={72} state="waiting" />);
    const small = mount(<DozoAvatar seed="hana" size={28} />);
    expect(io.instances).toHaveLength(1);
    expect(io.instances[0]?.observed.size).toBe(3);

    const hiddenRoot = hidden.container.querySelector(".dozo-avatar");
    const smallRoot = small.container.querySelector(".dozo-avatar");
    act(() =>
      io.instances[0]?.callback([
        { target: hiddenRoot, isIntersecting: false },
        { target: smallRoot, isIntersecting: false },
      ]),
    );
    expect(hiddenRoot?.hasAttribute("data-offscreen")).toBe(true);
    expect(smallRoot?.hasAttribute("data-offscreen")).toBe(true);

    const hiddenRect = rectSpy(hidden.container);
    const shownRect = rectSpy(shown.container);
    pointerAt(10);
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    advance(100);
    expect(hiddenRect).not.toHaveBeenCalled();
    expect(shownRect).toHaveBeenCalledTimes(1);

    act(() => io.instances[0]?.callback([{ target: hiddenRoot, isIntersecting: true }]));
    advance(100);
    expect(hiddenRoot?.hasAttribute("data-offscreen")).toBe(false);
    expect(hiddenRect).toHaveBeenCalledTimes(1);
  });

  it("lets go of the observer when the last avatar unmounts", () => {
    const io = fakeObserver();
    vi.stubGlobal("IntersectionObserver", io.Observer);
    const one = mount(<DozoAvatar seed="sora" size={72} />);
    const two = mount(<DozoAvatar seed="kumo" size={72} />);
    one.unmount();
    expect(io.instances[0]?.observed.size).toBe(1);
    two.unmount();
    expect(io.instances[0]?.observed.size).toBe(0);
  });

  it("treats every avatar as visible where IntersectionObserver is missing", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const rect = rectSpy(container);
    pointerAt(10);
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    advance(100);
    expect(rect).toHaveBeenCalled();
    expect(container.querySelector(".dozo-avatar")?.hasAttribute("data-offscreen")).toBe(false);
  });

  it("keeps an off-screen avatar unmeasured when its tracker is rebuilt", () => {
    const io = fakeObserver();
    vi.stubGlobal("IntersectionObserver", io.Observer);
    const { container, rerender } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const root = container.querySelector<HTMLElement>(".dozo-avatar");
    act(() => io.instances[0]?.callback([{ target: root, isIntersecting: false }]));

    // A new character rebuilds the tracker on the same, still off-screen, root.
    rerender(<DozoAvatar seed="kumo" size={72} state="waiting" />);
    expect(container.querySelector(".dozo-avatar")).toBe(root);
    expect(root?.getAttribute("data-character")).toBe("kumo");
    const rect = rectSpy(container);
    pointerAt(10);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    advance(100);
    expect(rect).not.toHaveBeenCalled();

    act(() => io.instances[0]?.callback([{ target: root, isIntersecting: true }]));
    advance(100);
    expect(rect).toHaveBeenCalledTimes(1);
  });
});

describe("DozoAvatar tracker rebuild", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  const idle = (props: { seed?: string; interactive?: boolean } = {}) => (
    <DozoAvatar
      seed={props.seed ?? "sora"}
      size={72}
      state="idle"
      interactive={props.interactive}
    />
  );

  it.each([
    ["the character changes", { seed: "kumo" }],
    ["it stops being interactive", { interactive: false }],
  ])("leaves no awake mark or inline eye transform when %s", (_name, next) => {
    const { container, rerender } = mount(idle());
    const root = container.querySelector(".dozo-avatar");
    const eyes = eyesOf(container);
    pointerAt(400);
    hover(container, true);
    advance(200);
    expect(root?.hasAttribute("data-awake")).toBe(true);
    expect(eyes.style.transform).not.toBe("");

    rerender(idle(next));
    expect(root?.hasAttribute("data-awake")).toBe(false);
    expect(eyes.style.transform).toBe("");
  });

  it("lets a hovered avatar fall asleep when it stops being interactive and comes back", () => {
    const { container, rerender } = mount(idle());
    const root = container.querySelector(".dozo-avatar");
    pointerAt(400);
    hover(container, true);
    advance(200);
    expect(root?.hasAttribute("data-awake")).toBe(true);

    // No pointer leave reaches an avatar that is not interactive.
    rerender(idle({ interactive: false }));
    rerender(idle());
    advance(3000);
    expect(root?.hasAttribute("data-awake")).toBe(false);
    expect(eyeState(eyesOf(container)).open).toBeCloseTo(0.3, 1);
  });

  it("works after React StrictMode mounts, unmounts and mounts its effects again", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { container, unmount } = mount(<StrictMode>{idle()}</StrictMode>);
    const root = container.querySelector(".dozo-avatar");
    expect(pointerMoveAdds(add) - pointerMoveAdds(remove)).toBe(1);
    expect(root?.hasAttribute("data-awake")).toBe(false);

    pointerAt(400);
    hover(container, true);
    advance(1000);
    expect(root?.hasAttribute("data-awake")).toBe(true);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(2.56, 1);

    unmount();
    expect(pointerMoveAdds(add) - pointerMoveAdds(remove)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("DozoAvatar own size", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("measures again on the next frame after its own box changes, using one shared observer", () => {
    const ro = fakeObserver();
    vi.stubGlobal("ResizeObserver", ro.Observer);
    const first = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    mount(<DozoAvatar seed="kumo" size={72} state="waiting" />);
    expect(ro.instances).toHaveLength(1);
    expect(ro.instances[0]?.observed.size).toBe(2);

    const rect = rectSpy(first.container);
    pointerAt(10);
    advance(100);
    expect(rect).toHaveBeenCalledTimes(1);
    act(() => ro.instances[0]?.callback([]));
    expect(rect).toHaveBeenCalledTimes(1);
    advance(20);
    expect(rect).toHaveBeenCalledTimes(2);
  });

  it("stops observing when the avatar unmounts", () => {
    const ro = fakeObserver();
    vi.stubGlobal("ResizeObserver", ro.Observer);
    const one = mount(<DozoAvatar seed="sora" size={72} />);
    expect(ro.instances[0]?.observed.size).toBe(1);
    one.unmount();
    expect(ro.instances[0]?.observed.size).toBe(0);
  });
});

describe("DozoAvatar blinking", () => {
  const cssVar = (html: string, name: string) =>
    html.match(new RegExp(`${name}:(-?[\\d.]+)s`))?.[1];
  const render = (seed: string) => renderToString(<DozoAvatar seed={seed} />);

  it("derives each avatar's blink rhythm from its seed", () => {
    expect(render("bot-1")).toBe(render("bot-1"));
    const rhythms = new Set(
      Array.from({ length: 40 }, (_, i) => {
        const html = render(`bot-${i}`);
        return `${cssVar(html, "--dozo-blink-period")}/${cssVar(html, "--dozo-blink-delay")}`;
      }),
    );
    expect(rhythms.size).toBeGreaterThan(30);
  });

  it("keeps every period between four and six seconds and the phase inside it", () => {
    for (let i = 0; i < 60; i++) {
      const html = render(`bot-${i}`);
      const period = Number(cssVar(html, "--dozo-blink-period"));
      const delay = Number(cssVar(html, "--dozo-blink-delay"));
      expect(period).toBeGreaterThanOrEqual(4);
      expect(period).toBeLessThan(6);
      expect(delay).toBeLessThanOrEqual(0);
      expect(delay).toBeGreaterThan(-period);
    }
  });
});

describe("DozoAvatar hover", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("aims at the avatar's new centre after a layout shift that fired no scroll or resize", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const root = container.querySelector<HTMLElement>(".dozo-avatar");
    const at = (left: number) => () => ({ left, top: 0, width: 0, height: 0 }) as DOMRect;
    if (root) root.getBoundingClientRect = at(0);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(3.2, 1);

    // A sidebar toggle moves the avatar under the pointer without any event this module hears.
    if (root) root.getBoundingClientRect = at(400);
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(3.2, 1);

    hover(container, true);
    advance(1000);
    expect(eyeState(eyesOf(container)).x).toBeCloseTo(0, 1);
  });

  it("measures only the avatar that was entered, not every visible one", () => {
    // test-kalitesi: yoksay Measuring other avatars wastes layout work without changing what is drawn.
    const first = mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    const second = mount(<DozoAvatar seed="kumo" size={72} state="waiting" />);
    pointerAt(400);
    advance(100);
    const firstRect = rectSpy(first.container);
    const secondRect = rectSpy(second.container);
    hover(first.container, true);
    advance(100);
    expect(firstRect).toHaveBeenCalledTimes(1);
    expect(secondRect).not.toHaveBeenCalled();
  });

  it("clears a hop that its animation never ended, so the next hover hops again", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} />);
    const svg = container.querySelector("svg");
    hover(container, true);
    expect(svg?.classList.contains("is-hop")).toBe(true);
    act(() => {
      svg?.dispatchEvent(new Event("animationcancel"));
    });
    expect(svg?.classList.contains("is-hop")).toBe(false);
    hover(container, true);
    expect(svg?.classList.contains("is-hop")).toBe(true);
  });

  it("clears a hop when the avatar goes off-screen, where its animation is paused", () => {
    const io = fakeObserver();
    vi.stubGlobal("IntersectionObserver", io.Observer);
    const { container } = mount(<DozoAvatar seed="sora" size={72} />);
    const root = container.querySelector(".dozo-avatar");
    const svg = container.querySelector("svg");
    hover(container, true);
    expect(svg?.classList.contains("is-hop")).toBe(true);

    act(() => io.instances[0]?.callback([{ target: root, isIntersecting: false }]));
    expect(svg?.classList.contains("is-hop")).toBe(false);
    act(() => io.instances[0]?.callback([{ target: root, isIntersecting: true }]));
    hover(container, true);
    expect(svg?.classList.contains("is-hop")).toBe(true);
  });

  it("hops on hover, and clears the hop only when the svg's own animation ends", () => {
    const { container } = mount(<DozoAvatar seed="sora" size={72} />);
    const svg = container.querySelector("svg");
    hover(container, true);
    expect(svg?.classList.contains("is-hop")).toBe(true);

    act(() => {
      svg?.querySelector("circle")?.dispatchEvent(new Event(ANIMATION_END, { bubbles: true }));
    });
    expect(svg?.classList.contains("is-hop")).toBe(true);
    act(() => {
      svg?.dispatchEvent(new Event(ANIMATION_END, { bubbles: true }));
    });
    expect(svg?.classList.contains("is-hop")).toBe(false);
  });
});

/**
 * Every animation or transition declaration whose value is not `none`, split by whether a
 * `prefers-reduced-motion: no-preference` block encloses it. Reads nested at-rules by their braces.
 */
function motionDeclarations(text: string) {
  const guarded: string[] = [];
  const unguarded: string[] = [];
  const stack: string[] = [];
  let buffer = "";
  for (const char of text.replace(/\/\*[\s\S]*?\*\//g, "")) {
    if (char === "{") {
      stack.push(buffer.replace(/\s+/g, " ").trim());
      buffer = "";
    } else if (char === "}") {
      const selector = stack.pop() ?? "";
      if (!stack.some((rule) => rule.startsWith("@keyframes"))) {
        const inGuard = stack.some((rule) => /prefers-reduced-motion:\s*no-preference/.test(rule));
        const found = inGuard ? guarded : unguarded;
        for (const declaration of buffer.split(";")) {
          const [property, ...rest] = declaration.split(":");
          const value = rest.join(":").replace(/\s+/g, " ").trim();
          if (
            /^\s*(animation|animation-name|transition|transition-property)\s*$/.test(
              property ?? "",
            ) &&
            value !== "none"
          ) {
            found.push(`${selector}: ${property?.trim()}: ${value}`);
          }
        }
      }
      buffer = "";
    } else {
      buffer += char;
    }
  }
  return { guarded, unguarded };
}

describe("dozo-avatar.css", () => {
  const css = readFileSync(join(import.meta.dirname, "dozo-avatar.css"), "utf8");
  const source = readFileSync(join(import.meta.dirname, "dozo-avatar.tsx"), "utf8");
  const HEX = /#[0-9a-f]{3,8}\b/gi;

  it("holds no hex colour; the six-character identity palette lives once, in core", () => {
    expect(css.match(HEX)).toBeNull();
    expect(source.match(HEX)).toBeNull();
    const art = readFileSync(
      join(import.meta.dirname, "../../core/src/dozo-avatar-art-drawings.ts"),
      "utf8",
    );
    const palette = art.slice(
      art.indexOf("export const DOZO_BOT_PALETTE"),
      art.indexOf("export type DozoPaint"),
    );
    expect(art.match(/const DOZO_BOT_PALETTE/g)).toHaveLength(1);
    expect(palette.match(HEX)).toHaveLength(12);
    expect(art.replace(palette, "").match(HEX)).toBeNull();
  });

  it("draws the head in the theme's text colour, the visor as a hole and the accessory in the character's", () => {
    expect(css).toMatch(/--dozo-body: var\(--foreground\);/);
    expect(css).toMatch(/\.da-body \{\s*fill: var\(--dozo-body\);\s*fill-rule: evenodd;/);
    expect(css).toMatch(/\.da-accent \{\s*fill: var\(--dozo-tile\);/);
    expect(css).not.toContain("--dozo-visor");
  });

  it("pauses animations off-screen", () => {
    expect(css).toMatch(/\[data-offscreen\][^{]*\{\s*animation-play-state: paused/);
  });

  it("starts no animation or transition outside a no-preference motion block", () => {
    const { guarded, unguarded } = motionDeclarations(css);
    expect(unguarded).toEqual([]);
    expect(guarded.length).toBeGreaterThan(5);
  });

  it("sees a motion rule that sits outside the guard, whatever its specificity", () => {
    const { guarded, unguarded } = motionDeclarations(`
      .a[x][y][z] .b { animation: spin 1s infinite; }
      .a:hover { transition: opacity 1s; }
      .a { animation: none; }
      @keyframes spin { to { transform: none; } }
      @media (prefers-reduced-motion: no-preference) { .a .b { animation: spin 1s; } }
      @media (prefers-reduced-motion: reduce) { .a .b { animation: spin 1s; } }
    `);
    expect(unguarded).toEqual([
      ".a[x][y][z] .b: animation: spin 1s infinite",
      ".a:hover: transition: opacity 1s",
      ".a .b: animation: spin 1s",
    ]);
    expect(guarded).toEqual([".a .b: animation: spin 1s"]);
  });

  it("runs no blink on a still avatar and no breathing on a sleeping one", () => {
    expect(css).toMatch(/\[data-motion="still"\] \.da-blink[^{]*\{\s*animation: none/);
    const breathe = css.match(/([^}]*)\{[^}]*dozo-breathe[^}]*\}/)?.[1] ?? "";
    expect(breathe).toContain("[data-awake]");
  });
});

describe("trackDozoEyes, the same eyes for a drawing that is not an avatar", () => {
  const SVG = "http://www.w3.org/2000/svg";

  function drawing(rest?: () => { x: number; y: number } | undefined) {
    const root = document.createElementNS(SVG, "rect");
    root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    const eyes = document.createElementNS(SVG, "g");
    document.body.append(root, eyes);
    // A mirrored drawing passes a negative reach across: a shift right is a negative one inside it.
    const stop = trackDozoEyes(root, eyes, [-3, 2], rest);
    mounted.push(() => {
      stop();
      root.remove();
      eyes.remove();
    });
    return { root, eyes, stop };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    preferReducedMotion(false);
  });

  it("looks at its resting point while there is no pointer, awake", () => {
    const { eyes } = drawing(() => ({ x: -400, y: 400 }));
    advance(1000);
    expect(eyeState(eyes)).toEqual({ x: 3, y: 2, open: 1 });
  });

  it("follows the pointer once there is one, and goes back to the resting point when it leaves", () => {
    const { eyes } = drawing(() => ({ x: -400, y: 0 }));
    pointerAt(400);
    advance(1000);
    expect(eyeState(eyes).x).toBeCloseTo(-3, 1);
    act(() => document.documentElement.dispatchEvent(new Event("pointerleave")));
    advance(1000);
    expect(eyeState(eyes).x).toBeCloseTo(3, 1);
  });

  it("stops its frames, and its reads of the resting point, once the eyes rest on it", () => {
    const rest = vi.fn(() => ({ x: -400, y: 400 }));
    const { eyes } = drawing(rest);
    advance(1000);
    expect(eyeState(eyes)).toEqual({ x: 3, y: 2, open: 1 });
    expect(vi.getTimerCount()).toBe(0);
    const reads = rest.mock.calls.length;
    advance(5000);
    expect(rest.mock.calls.length).toBe(reads);
  });

  it("looks ahead when the resting point gives nothing, or without one", () => {
    const empty = drawing(() => undefined);
    const plain = drawing();
    advance(1000);
    expect(eyeState(empty.eyes)).toEqual({ x: 0, y: 0, open: 1 });
    expect(eyeState(plain.eyes)).toEqual({ x: 0, y: 0, open: 1 });
  });

  it("keeps the eyes ahead with reduced motion, whatever the resting point", () => {
    preferReducedMotion(true);
    const { eyes } = drawing(() => ({ x: -400, y: 400 }));
    advance(1000);
    expect(eyeState(eyes)).toEqual({ x: 0, y: 0, open: 1 });
  });

  it("shares the avatars' one loop and leaves nothing behind when stopped", () => {
    const { eyes, stop } = drawing(() => ({ x: -400, y: 0 }));
    mount(<DozoAvatar seed="sora" size={72} state="waiting" />);
    advance(1000);
    stop();
    expect(eyes.style.transform).toBe("");
    pointerAt(400);
    advance(1000);
    expect(eyes.style.transform).toBe("");
  });
});
