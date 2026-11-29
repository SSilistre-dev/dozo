// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dozoContrast } from "@rakazo/core";
import { DOZO_DEFAULT_PALETTES, DOZO_THEMES } from "@rakazo/ui-tokens/dozo-themes";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const REDUCED = "(prefers-reduced-motion: reduce)";
const mounted: Array<() => void> = [];

function preferReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === REDUCED && reduce,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** The auth page's frame as AuthFrame draws it: a surface, a form, the logo and a field. */
function authPage(): HTMLFormElement {
  const surface = document.createElement("div");
  surface.dataset.rakazoSurface = "auth";
  const form = document.createElement("form");
  form.innerHTML = '<svg class="dozo-logo"></svg><input type="hidden"><input type="email">';
  surface.append(form);
  document.body.append(surface);
  mounted.push(() => surface.remove());
  return form;
}

function mount(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  const unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
  mounted.push(unmount);
  return { container, unmount, rerender: (next: ReactNode) => act(() => root.render(next)) };
}

async function load() {
  vi.resetModules();
  return (await import("./dozo-auth-dragon")).DozoAuthDragon;
}

function rect(x: number, y: number) {
  return () => ({ left: x, top: y, width: 0, height: 0, right: x, bottom: y }) as DOMRect;
}

function eyeShift(form: HTMLFormElement) {
  const eyes = form.querySelector<SVGGElement>(".dd-eyes");
  const match = eyes?.style.transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

beforeEach(() => {
  preferReducedMotion(false);
});

afterEach(() => {
  for (const unmount of mounted.splice(0).reverse()) unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the sign-in dragon", () => {
  it("stands inside the auth form beside the logo, hidden from assistive technology", async () => {
    const DozoAuthDragon = await load();
    const form = authPage();
    mount(<DozoAuthDragon />);
    const dragon = form.querySelector(".dozo-dragon-signin");
    expect(dragon?.parentElement).toBe(form);
    expect(dragon?.getAttribute("aria-hidden")).toBe("true");
    const image = dragon?.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/dozo-dragon-head.svg");
    expect(image?.getAttribute("alt")).toBe("");
    // The eyes are drawn over the image, so the theme paints them.
    expect(dragon?.querySelectorAll(".dd-eyes circle")).toHaveLength(2);
  });

  it("draws nothing where the page has no auth form", async () => {
    const DozoAuthDragon = await load();
    const { container } = mount(<DozoAuthDragon />);
    expect(container.innerHTML).toBe("");
    expect(document.querySelector(".dozo-dragon-signin")).toBeNull();
  });

  it("follows the form when the page draws another one, with nothing else rendering", async () => {
    const DozoAuthDragon = await load();
    const first = authPage();
    mount(<DozoAuthDragon />);
    first.parentElement?.remove();
    const second = authPage();
    await vi.waitFor(() => expect(second.querySelector(".dozo-dragon-signin")).not.toBeNull());
  });

  it("appears when the page draws its form after it, as upstream's password page does", async () => {
    const DozoAuthDragon = await load();
    const { container } = mount(<DozoAuthDragon />);
    expect(container.innerHTML).toBe("");
    const form = authPage();
    await vi.waitFor(() => expect(form.querySelector(".dozo-dragon-signin")).not.toBeNull());
  });

  it("stops watching the page once it is gone", async () => {
    const DozoAuthDragon = await load();
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const { unmount } = mount(<DozoAuthDragon />);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  });

  it("arrives once per page load: a later sign-in screen shows it in place", async () => {
    const DozoAuthDragon = await load();
    const form = authPage();
    const first = mount(<DozoAuthDragon />);
    expect(form.querySelector(".dozo-dragon-signin")?.hasAttribute("data-arriving")).toBe(true);
    first.unmount();
    mount(<DozoAuthDragon />);
    expect(form.querySelector(".dozo-dragon-signin")?.hasAttribute("data-arriving")).toBe(false);
  });

  it("does not arrive, and keeps its eyes ahead, for someone who prefers reduced motion", async () => {
    preferReducedMotion(true);
    vi.useFakeTimers();
    const DozoAuthDragon = await load();
    const form = authPage();
    form.querySelector<HTMLInputElement>('input[type="email"]')!.getBoundingClientRect = rect(
      -400,
      300,
    );
    mount(<DozoAuthDragon />);
    act(() => vi.advanceTimersByTime(1000));
    expect(form.querySelector(".dozo-dragon-signin")?.hasAttribute("data-arriving")).toBe(false);
    expect(eyeShift(form)).toEqual({ x: 0, y: 0 });
  });

  it("looks at the email field until the pointer moves, then follows the pointer", async () => {
    vi.useFakeTimers();
    const DozoAuthDragon = await load();
    const form = authPage();
    form.querySelector<HTMLInputElement>('input[type="email"]')!.getBoundingClientRect = rect(
      -400,
      300,
    );
    mount(<DozoAuthDragon />);
    const visor = form.querySelector<SVGElement>(".dd-visor");
    if (visor) visor.getBoundingClientRect = rect(0, 0);
    act(() => vi.advanceTimersByTime(1000));
    // The head is mirrored: looking left and down is a positive shift inside it.
    const atField = eyeShift(form);
    expect(atField?.x).toBeGreaterThan(2);
    expect(atField?.y).toBeGreaterThan(1);

    act(() => {
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400, clientY: 0 }));
    });
    act(() => vi.advanceTimersByTime(1000));
    expect(eyeShift(form)?.x).toBeLessThan(-2);
  });

  it("looks ahead on a step with no field to look at", async () => {
    vi.useFakeTimers();
    const DozoAuthDragon = await load();
    const form = authPage();
    for (const input of form.querySelectorAll("input")) input.remove();
    mount(<DozoAuthDragon />);
    act(() => vi.advanceTimersByTime(1000));
    expect(eyeShift(form)).toEqual({ x: 0, y: 0 });
  });

  it("stops following the pointer once it is gone", async () => {
    vi.useFakeTimers();
    const DozoAuthDragon = await load();
    const form = authPage();
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = mount(<DozoAuthDragon />);
    unmount();
    expect(remove.mock.calls.some(([type]) => type === "pointermove")).toBe(true);
    expect(form.querySelector(".dozo-dragon-signin")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the dragon's colours", () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, path), "utf8");
  const css = read("../components/dozo-dragon.css");
  const shell = read("../../../../packages/ui-web/src/dozo-shell.css");
  const red = shell.match(/--dozo-brand-red: (#[0-9a-f]{6});/i)?.[1];

  it.each(["dozo-dragon-head.svg", "dozo-dragon-asleep.svg"])(
    "%s is drawn in the brand's one red, with the visor a hole and no eyes of its own",
    (file) => {
      const art = read(`../../public/${file}`);
      expect(red).toBe("#c8372d");
      const colours = new Set((art.match(/#[0-9a-f]{3,8}\b/gi) ?? []).map((c) => c.toLowerCase()));
      expect([...colours]).toEqual([red]);
      expect(art).toContain('fill-rule="evenodd"');
      expect(art).not.toContain("<circle");
    },
  );

  it("paints the eyes in the theme's text colour, never the head's red", () => {
    expect(css).toMatch(/\.dd-eyes \{\s*fill: var\(--foreground\);/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });

  // The visor is a hole in the head, so it shows the page: the background, and on the sign-in
  // page the faint waves over it (dozo-shell.css, --dozo-signin-waves: foreground at 7%).
  const mix = (ink: string, share: number, base: string) =>
    `#${[1, 3, 5]
      .map((i) =>
        Math.round(
          Number.parseInt(ink.slice(i, i + 2), 16) * share +
            Number.parseInt(base.slice(i, i + 2), 16) * (1 - share),
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  const themes = [
    ["Dark", DOZO_DEFAULT_PALETTES.dark],
    ["Light", DOZO_DEFAULT_PALETTES.light],
    ...DOZO_THEMES.map((theme) => [theme.label, theme.palette] as const),
  ] as const;

  it.each(themes)("the eyes stand out of the visor at 3:1 or more in %s", (_name, palette) => {
    expect(shell).toMatch(/--dozo-signin-waves: color-mix\(in srgb, var\(--foreground\) 7%/);
    expect(shell).toMatch(/--dozo-surface-1: var\(--background\);/);
    for (const visor of [palette.background, mix(palette.foreground, 0.07, palette.background)]) {
      expect(dozoContrast(palette.foreground, visor)).toBeGreaterThanOrEqual(3);
    }
  });

  it("measures every theme of Settings > Appearance", () => {
    expect(themes).toHaveLength(8);
  });

  it("moves only without reduced motion, and then only to arrive, blink and peek", () => {
    const quiet = "@media (prefers-reduced-motion: no-preference) {";
    const reduce = "@media (prefers-reduced-motion: reduce) {";
    const block = (start: string) => {
      const at = css.indexOf(start);
      if (at < 0) return "";
      let depth = 0;
      for (let i = at; i < css.length; i++) {
        if (css[i] === "{") depth++;
        if (css[i] === "}" && --depth === 0) return css.slice(at, i + 1);
      }
      return "";
    };
    const moving = block(quiet);
    const still = block(reduce);
    expect(moving).toContain("dozo-dragon-reveal");
    expect(moving).toContain("dozo-blink");
    expect(moving).toContain("dozo-dragon-peek");
    const outside = css.replace(moving, "").replace(still, "");
    expect(outside).not.toMatch(/\banimation(-name)?:|\btransition:/);
    // With reduced motion the sleeper only waits a moment before it shows: no movement.
    expect(still).not.toMatch(/reveal|peek|blink|transform|mask/);
  });
});
