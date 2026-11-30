// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOZO_VISOR, DozoLoadingMark } from "./dozo-logo.js";

const REDUCED = "(prefers-reduced-motion: reduce)";

function preferReducedMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === REDUCED && reduce }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("the whole-page wait's dragon head", () => {
  it("stands for the wait like the spinner did: a status with the wait's name", () => {
    preferReducedMotion(false);
    const html = renderToString(<DozoLoadingMark aria-label="Loading…" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading…"');
    expect(html).not.toContain('data-slot="spinner"');
  });

  it("has the night-blue band in its visor and the cream eyes on it, named by the shell", () => {
    preferReducedMotion(false);
    const html = renderToString(<DozoLoadingMark />);
    expect(html).toContain(`style="fill:var(--dozo-dragon-band)" d="${DOZO_VISOR}"`);
    expect(html).toMatch(/class="dozo-loading-eyes" style="fill:var\(--dozo-dragon-eye\)"/);
    expect(html.match(/<ellipse /g)).toHaveLength(2);
    expect(html).toContain("var(--dozo-brand-red)");
    expect(DOZO_VISOR).toMatch(/^M21\.6 25\.22.*Z$/);
    const shell = readFileSync(join(import.meta.dirname, "dozo-shell.css"), "utf8");
    expect(shell).toContain("--dozo-dragon-band:");
    expect(shell).toContain("--dozo-dragon-eye:");
  });

  it("looks about and blinks with the drawing's own animation, and is still under reduced motion", () => {
    preferReducedMotion(false);
    const moving = renderToString(<DozoLoadingMark />);
    expect(moving).toContain('type="translate"');
    expect(moving.match(/<animate /g)).toHaveLength(2);
    preferReducedMotion(true);
    const still = renderToString(<DozoLoadingMark />);
    expect(still).not.toContain("<animate");
    // What upstream's PageLoading test asks of the spinner it replaces.
    expect(still).toMatch(
      /<svg class="dozo-loading-mark motion-reduce:animate-none"[^>]*role="status"/,
    );
  });

  it("moves where the preference cannot be read, and is still in a render without a window", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(renderToString(<DozoLoadingMark />)).toContain("<animate");
    vi.stubGlobal("window", undefined);
    expect(renderToString(<DozoLoadingMark />)).not.toContain("<animate");
  });

  it("keeps upstream's spinner on a share link's page", () => {
    preferReducedMotion(false);
    window.history.replaceState(null, "", "/s/abc");
    const html = renderToString(<DozoLoadingMark aria-label="Loading…" />);
    expect(html).toContain('data-slot="spinner"');
    expect(html).toContain('aria-label="Loading…"');
    expect(html).not.toContain("dozo-dragon-band");
  });
});
