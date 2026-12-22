// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_COLOR_LIST } from "@rakazo/contracts";
import { DOZO_AVATAR_PACKS, DOZO_CHARACTERS } from "@rakazo/core";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as upstream from "./bot-avatar.js";
import {
  BOT_COLORS,
  BotAvatar,
  BotShapePreview,
  LogoAvatar,
  parseBotAvatar,
  Wordmark,
} from "./dozo-bot-avatar.js";
import { GroupAvatar } from "./group-avatar.js";
import * as ui from "./index.js";

const hexOf = (id: string) => BOT_COLOR_LIST.find((color) => color.id === id)?.hex as string;
const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
const UPSTREAM_ART =
  '[class*="rakazo-organic-avatar"],[class*="rakazo-logo-avatar"],[class*="rakazo-bot-avatar"]';

const css = readFileSync(join(import.meta.dirname, "dozo-shell.css"), "utf8");

const mounted: Array<() => void> = [];

function mount(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(node));
  mounted.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { container, rerender: (next: ReactNode) => act(() => root.render(next)) };
}

function avatarIn(container: HTMLElement) {
  const avatar = container.querySelector<HTMLElement>(".dozo-avatar");
  if (!avatar) throw new Error("no Dozo avatar");
  return avatar;
}

afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  vi.unstubAllGlobals();
});

describe("BotAvatar", () => {
  it("draws a Dozo character and none of upstream's art for every set but the birds", () => {
    for (const avatarSet of [undefined, "organic", "rakazo", "graphic", "matte"] as const) {
      const { container } = mount(
        <BotAvatar color={hexOf("blue")} identity="bot-1" avatarSet={avatarSet} size={40} />,
      );
      const avatar = avatarIn(container);
      expect(avatar.dataset.character).toBe("sora");
      expect(avatar.style.width).toBe("40px");
      expect(container.querySelectorAll("svg")).toHaveLength(1);
      expect(container.querySelector(UPSTREAM_ART)).toBeNull();
    }
  });

  it("draws every pack the picker offers differently: a bird in the birds pack", async () => {
    const drawings = [];
    for (const avatarSet of DOZO_AVATAR_PACKS) {
      const { container } = mount(
        <BotAvatar color={hexOf("blue")} identity="bot-1" avatarSet={avatarSet} size={24} />,
      );
      await vi.waitFor(() => expect(container.querySelector("svg, img")).not.toBeNull());
      drawings.push(container.querySelector("svg, img")?.outerHTML);
      expect(container.querySelector(".dozo-avatar") === null).toBe(avatarSet === "birds");
    }
    expect(new Set(drawings).size).toBe(DOZO_AVATAR_PACKS.length);
  });

  it("keeps a picked shape's character in the birds pack", () => {
    const { container } = mount(
      <BotAvatar color={`${hexOf("violet")}::shape_2`} identity="bot-1" avatarSet="birds" />,
    );
    expect(avatarIn(container).dataset.character).toBe("hana");
  });

  it("lets the colour and a picked shape choose the character", () => {
    const of = (color: string) =>
      avatarIn(mount(<BotAvatar color={color} identity="bot-1" />).container).dataset.character;
    expect(of(hexOf("violet"))).toBe("kumo");
    expect(of(`${hexOf("violet")}::shape_2`)).toBe("hana");
    expect(DOZO_CHARACTERS).toContain(of(""));
  });

  it("paints the accessory in the colour picked for the bot, the one its swatch shows", () => {
    const tile = (color: string) =>
      avatarIn(
        mount(<BotAvatar color={color} identity="bot-1" />).container,
      ).style.getPropertyValue("--dozo-tile");
    for (const { id, hex } of BOT_COLOR_LIST) {
      expect(tile(hex)).toBe(id === "white" ? "var(--dozo-body)" : hex.toLowerCase());
    }
    expect(tile(`${hexOf("red")}::shape_2`)).toBe(hexOf("red").toLowerCase());
    expect(new Set(BOT_COLOR_LIST.map(({ hex }) => tile(hex))).size).toBe(BOT_COLOR_LIST.length);
  });

  it("keeps a saved photo as upstream draws it", () => {
    const { container } = mount(<BotAvatar color={PHOTO} identity="bot-1" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(PHOTO);
    expect(container.querySelector(".dozo-avatar")).toBeNull();
  });

  it.each([
    ["running", "working"],
    ["queued", "working"],
    ["waiting_input", "waiting"],
    ["failed", "idle"],
    ["completed", "idle"],
    [undefined, "idle"],
  ])("shows a %s run as %s", (status, state) => {
    const { container } = mount(<BotAvatar color="" identity="bot-1" status={status} />);
    expect(avatarIn(container).dataset.state).toBe(state);
  });

  it("draws a bot that comes without a colour like one whose colour is empty", () => {
    const none = undefined as unknown as string;
    for (const avatarSet of ["organic", "birds"] as const) {
      const bare = mount(<BotAvatar color={none} identity="bot-1" avatarSet={avatarSet} />);
      const empty = mount(<BotAvatar color="" identity="bot-1" avatarSet={avatarSet} />);
      expect(bare.container.innerHTML).toBe(empty.container.innerHTML);
      expect(avatarIn(bare.container)).toBeTruthy();
    }
  });

  it("lets an explicit activity win over the run status", () => {
    const of = (activity: "idle" | "writing" | "waiting" | "error") =>
      avatarIn(
        mount(<BotAvatar color="" identity="bot-1" status="running" activity={activity} />)
          .container,
      ).dataset.state;
    expect(of("idle")).toBe("idle");
    expect(of("error")).toBe("idle");
    expect(of("writing")).toBe("working");
    expect(of("waiting")).toBe("waiting");
  });

  it("keeps the same element in a list when a bot's state or colour changes", () => {
    const row = (status: string, color: string) => (
      <ul>
        {["bot-1", "bot-2", "bot-3"].map((id) => (
          <li key={id}>
            <BotAvatar color={color} identity={id} status={id === "bot-2" ? status : undefined} />
          </li>
        ))}
      </ul>
    );
    const { container, rerender } = mount(row("completed", hexOf("blue")));
    const before = [...container.querySelectorAll(".dozo-avatar")];
    rerender(row("running", hexOf("green")));
    const after = [...container.querySelectorAll<HTMLElement>(".dozo-avatar")];
    expect(after).toEqual(before);
    expect(after.map((avatar) => avatar.dataset.state)).toEqual(["idle", "working", "idle"]);
    expect(after.map((avatar) => avatar.dataset.character)).toEqual(["hana", "hana", "hana"]);
  });
});

describe("BotShapePreview", () => {
  it("offers the six characters for the editor's shapes and reports a click", () => {
    const onClick = vi.fn();
    const { container } = mount(
      DOZO_CHARACTERS.concat("sora", "kumo").map((name, shape) => (
        <BotShapePreview
          key={`${name}-${shape < 6}`}
          shapeIndex={shape}
          color={hexOf("red")}
          selected={shape === 1}
          onClick={onClick}
        />
      )),
    );
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => avatarIn(button).dataset.character)).toEqual([
      ...DOZO_CHARACTERS,
      "sora",
      "kumo",
    ]);
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      ...DOZO_CHARACTERS,
      "sora",
      "kumo",
    ]);
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual(
      buttons.map((_, shape) => String(shape === 1)),
    );
    act(() => buttons[3]?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector(UPSTREAM_ART)).toBeNull();
  });

  it("previews a bot without a shape by its colour, under the label it is given", () => {
    const { container } = mount(
      <>
        <BotShapePreview identity="bot-9" label="Shape 1" color={hexOf("cyan")} />
        <BotShapePreview color={hexOf("green")} />
      </>,
    );
    const [labelled, bare] = [...container.querySelectorAll("button")];
    expect(labelled?.getAttribute("aria-label")).toBe("Shape 1");
    expect(avatarIn(labelled as HTMLElement).dataset.character).toBe("mochi");
    expect(bare?.getAttribute("aria-label")).toBe("hana");
    expect(bare?.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("LogoAvatar and Wordmark", () => {
  it("puts the logo at the door, not a bot, whatever colour or size upstream asks for", () => {
    const { container } = mount(
      <LogoAvatar size={74} avatarValue={hexOf("orange")} activity="waiting" motion={false} />,
    );
    const logo = container.querySelector("svg.dozo-logo");
    expect(logo?.getAttribute("role")).toBe("img");
    expect(logo?.getAttribute("aria-label")).toBe("Dozo");
    expect(logo?.getAttribute("height")).toBe("44");
    expect(Number(logo?.getAttribute("width"))).toBeCloseTo(212.98, 2);
    expect(container.querySelector(".dozo-avatar")).toBeNull();
    expect(container.querySelector(UPSTREAM_ART)).toBeNull();
  });

  it("draws the lockup in the text colour, with the band left to the stylesheet's red", () => {
    const { container } = mount(<LogoAvatar label="Dozo, home" className="mx-auto" />);
    const logo = container.querySelector("svg.dozo-logo");
    expect(logo?.getAttribute("aria-label")).toBe("Dozo, home");
    expect(logo?.classList.contains("mx-auto")).toBe(true);
    expect(logo?.classList.contains("text-foreground")).toBe(true);
    const fills = [...(logo?.querySelectorAll("path, circle") ?? [])].map(
      (shape) => shape.getAttribute("fill") ?? shape.getAttribute("class"),
    );
    expect(fills.filter((fill) => fill === "currentColor")).toHaveLength(7);
    expect(fills.filter((fill) => fill === "dozo-logo-band")).toHaveLength(4);
    expect(fills).toHaveLength(11);
  });

  it("writes the wordmark as text", () => {
    const { container } = mount(<Wordmark className="ms-2" />);
    const mark = container.querySelector(".dozo-wordmark");
    expect(mark?.textContent).toBe("dozo");
    expect(mark?.classList.contains("ms-2")).toBe(true);
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("the wrapper in place of upstream's module", () => {
  it("passes upstream's other exports through unchanged", () => {
    expect(BOT_COLORS).toBe(upstream.BOT_COLORS);
    expect(parseBotAvatar).toBe(upstream.parseBotAvatar);
    expect(BotAvatar).not.toBe(upstream.BotAvatar);
  });

  it("is what the package exports", () => {
    expect(ui.BotAvatar).toBe(BotAvatar);
    expect(ui.LogoAvatar).toBe(LogoAvatar);
    expect(ui.Wordmark).toBe(Wordmark);
    // The avatar editor imports the shape preview by its own path.
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8"));
    expect(manifest.exports["./components/ui/bot-shape-preview"]).toBe("./src/dozo-bot-avatar.tsx");
  });

  it("draws the members of a group avatar", () => {
    const members = ["bot-1", "bot-2", "bot-3"].map((botId) => ({ botId, color: hexOf("blue") }));
    for (const count of [1, 2, 3]) {
      const { container } = mount(<GroupAvatar members={members.slice(0, count)} />);
      expect(container.querySelectorAll(".dozo-avatar")).toHaveLength(count);
      expect(container.querySelector(UPSTREAM_ART)).toBeNull();
    }
  });
});

describe("dozo-shell.css", () => {
  const styles = readFileSync(join(import.meta.dirname, "styles.css"), "utf8");
  const app = readFileSync(join(import.meta.dirname, "../../../apps/web/src/styles.css"), "utf8");

  // A component loads the package stylesheet from script too, so an import there shipped this
  // file twice before the first paint.
  it("is imported once, by the web app's stylesheet right after the package's", () => {
    expect(styles).not.toContain("dozo-shell.css");
    expect(app).toContain(
      '@import "@rakazo/ui-web/styles.css";\n@import "@rakazo/ui-web/dozo-shell.css";\n',
    );
    expect(app.split("dozo-shell.css")).toHaveLength(2);
  });

  it("writes the brand's two reds, the seal and the logo band, and takes every other colour from a token", () => {
    const hex = css.match(/#[0-9a-f]{3,8}\b/gi) ?? [];
    // Plus the dragon's own band and eye ink, the same in every theme.
    expect(hex).toHaveLength(5);
    expect(css).toMatch(/--dozo-dragon-band: #1f2a44;\s*--dozo-dragon-eye: #f4f3f0;/);
    // The band's red is named once: the dragon and the approval seal read the same name.
    expect(css).toMatch(/--dozo-brand-red: #c8372d;/);
    expect(css).toMatch(/\.dozo-logo-band \{\s*fill: var\(--dozo-brand-red\);\s*\}/);
    expect(css).toMatch(/--dozo-seal: light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\);/i);
  });

  it("names each tone step once and uses the names, not loose mixes, in its rules", () => {
    const declared = [...css.matchAll(/^\s*(--dozo-[a-z0-9-]+):/gm)].map(([, name]) => name);
    expect(new Set(declared).size).toBe(declared.length);
    for (const step of ["surface-0", "surface-1", "surface-2", "surface-3", "surface-4"]) {
      expect(declared).toContain(`--dozo-${step}`);
    }
    // Outside the :root block that names them, no rule mixes a colour of its own.
    const rules = css.slice(css.indexOf("}", css.indexOf(":root")));
    expect(rules).not.toContain("color-mix(");
    expect(rules).not.toMatch(/\[var\(--/);
  });

  it("switches the sidebar pattern with one variable", () => {
    expect(css.match(/--dozo-seigaiha:/g)).toHaveLength(1);
    expect(css).toContain("opacity: var(--dozo-seigaiha);");
  });

  it("draws the sidebar pattern tile as plain paths, with no mask, use or defs inside it", () => {
    const tile = css.match(/mask-image:\s*url\("(data:image\/svg\+xml,[^"]*)"\)/)?.[1];
    expect(tile).toBeDefined();
    expect(tile).not.toContain("%3Cmask");
    expect(tile).not.toContain("%3Cuse");
    expect(tile).not.toContain("%3Cdefs");
    expect(tile).toContain("%3Cpath");
  });

  it("moves only for those who have not asked for less motion, and uses no !important", () => {
    const quiet = "@media (prefers-reduced-motion: no-preference) {";
    const start = css.indexOf(quiet);
    expect(start).toBeGreaterThan(-1);
    // The block ends at the first line that closes a rule at the top level.
    const end = css.indexOf("\n}\n", start);
    const outside = css.slice(0, start) + css.slice(end);
    expect(outside).not.toMatch(/\b(?:animation|transition)\b\s*:/);
    expect(css.slice(start, end)).toMatch(/transition:/);
    expect(css).not.toMatch(/\banimation\s*:/);
    expect(css).not.toContain("!important");
  });
});

describe("dozo-overlays.css", () => {
  const overlays = readFileSync(join(import.meta.dirname, "dozo-overlays.css"), "utf8");

  it("is not in the shell stylesheet: the app loads it right after it starts", () => {
    expect(css).not.toContain('@import "./dozo-overlays.css";');
    const boot = readFileSync(
      join(import.meta.dirname, "../../../apps/web/src/lib/dozo-boot.ts"),
      "utf8",
    );
    expect(boot).toContain('import("@rakazo/ui-web/dozo-overlays.css")');
  });

  it("takes every colour from a tone the shell names, and writes no motion or !important", () => {
    expect(overlays).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(overlays).not.toMatch(/color-mix\(|rgba?\(|hsla?\(|oklch\(/);
    expect(overlays).not.toMatch(/\b(?:animation|transition)\b\s*:/);
    expect(overlays).not.toContain("!important");
    const named = new Set([...css.matchAll(/^\s*(--dozo-[a-z0-9-]+):/gm)].map(([, name]) => name));
    for (const [, used] of overlays.matchAll(/var\((--dozo-[a-z0-9-]+)\)/g)) {
      expect(named.has(used as string), `${used} is not named in dozo-shell.css`).toBe(true);
    }
  });
});

describe("dozo-auth.css", () => {
  const auth = readFileSync(join(import.meta.dirname, "dozo-auth.css"), "utf8");

  it("is not in the shell stylesheet: the sign-in pages import it, so it loads with them", () => {
    expect(css).not.toContain("dozo-auth.css");
    const link = readFileSync(
      join(import.meta.dirname, "../../../apps/web/src/pages/dozo-email-code-link.tsx"),
      "utf8",
    );
    expect(link).toContain('import "@rakazo/ui-web/dozo-auth.css";');
  });

  it("takes every colour from a tone the shell names and moves only without reduced motion", () => {
    expect(auth).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(auth).not.toMatch(/color-mix\(|rgba?\(|hsla?\(|oklch\(/);
    expect(auth).not.toContain("!important");
    const quiet = "@media (prefers-reduced-motion: no-preference) {";
    const start = auth.indexOf(quiet);
    expect(start).toBeGreaterThan(-1);
    expect(auth.slice(0, start)).not.toMatch(/\b(?:animation|transition)\b\s*:/);
    const named = new Set([...css.matchAll(/^\s*(--dozo-[a-z0-9-]+):/gm)].map(([, name]) => name));
    for (const [, used] of auth.matchAll(/var\((--dozo-[a-z0-9-]+)\)/g)) {
      expect(named.has(used as string), `${used} is not named in dozo-shell.css`).toBe(true);
    }
  });

  it("keeps keyboard focus and an invalid field visible", () => {
    expect(auth).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--dozo-focus\);/);
    expect(auth).toContain('[data-slot="input"][aria-invalid="true"]');
  });
});

describe("closed registration", () => {
  it("hides the way to sign-up until the page says registration is open", () => {
    expect(css).toContain(
      '[data-dozo-signups]:not([data-dozo-signups="open"]) p:has(> a[href^="/sign-up"]) {\n  display: none;',
    );
  });
});
