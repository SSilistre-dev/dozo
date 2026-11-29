import { useEffect, useState } from "react";
import "./dozo-dragon.css";

/**
 * The landing page's sleeping dragon, faint behind a chat with no messages yet (dozo/design/README.md,
 * Decisions). The art is the landing page's `dragon-plans.svg` (apps/web/public/dozo-dragon-asleep.svg),
 * lids shut; the open eyes are drawn over it where its head is (dozo/landing/dragon.mjs, `plans`),
 * in the theme's text colour, and stay shut except once per page load, the first time it shows:
 * it opens them, looks about and sleeps again (dozo-dragon.css). Loaded lazily by
 * lib/dozo-lazy-surfaces.tsx, so neither its code nor its stylesheet is in the first paint.
 */
const HEAD = "translate(1060 -150) rotate(-4) scale(-1.7 1.7) translate(-14 -40)";
const REDUCED = "(prefers-reduced-motion: reduce)";
let peeked = false;

export function DozoDragonAsleep() {
  const [peek] = useState(() => !peeked && !window.matchMedia?.(REDUCED).matches);
  useEffect(() => {
    peeked = true;
  }, []);
  return (
    <div className="dozo-dragon-asleep" data-peek={peek || undefined} aria-hidden="true">
      <div className="dd-art">
        <img src="/dozo-dragon-asleep.svg" alt="" width={1440} height={630} draggable={false} />
        <svg viewBox="-120 -290 1440 630">
          <g transform={HEAD}>
            <g className="dd-eyes">
              <circle cx="25.95" cy="32.74" r="3.2" />
              <circle cx="38.05" cy="31.26" r="3.2" />
            </g>
          </g>
        </svg>
      </div>
    </div>
  );
}
