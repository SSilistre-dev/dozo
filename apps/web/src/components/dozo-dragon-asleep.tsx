import { useTimeout } from "@rakazo/chat-ui/hooks";
import { DOZO_VISOR } from "@rakazo/ui-web/dozo-logo";
import type { AnimationEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { useEventListener } from "../lib/use-event-listener";
import "./dozo-dragon.css";

/**
 * The landing page's sleeping dragon, faint behind a chat with no messages yet (dozo/design/README.md,
 * Decisions). The art is the landing page's `dragon-plans.svg` (apps/web/public/dozo-dragon-asleep.svg),
 * lids shut; the dragon's night-blue band, its shut lids and its open eyes are drawn over it where its
 * head is (dozo/landing/dragon.mjs, `plans`), the eyes in cream, the same in every theme. The first time per page load it opens them, looks about and sleeps
 * again. Left alone a while (nothing moved or typed for IDLE_MS) it wakes and drifts slowly about
 * the chat for one round (dozo-dragon.css, `dozo-dragon-roam`), stopping to look down at the
 * composer, then curls up again; the next round comes after a long rest. Typing in the composer
 * puts it away at once, and a hidden tab or reduced motion keeps it asleep. Loaded lazily by
 * lib/dozo-lazy-surfaces.tsx, so neither its code nor its stylesheet is in the first paint.
 */
const HEAD = "translate(1060 -150) rotate(-4) scale(-1.7 1.7) translate(-14 -40)";
const REDUCED = "(prefers-reduced-motion: reduce)";
/** The shut eyes on the band, in the eyes' ink (the image's own lids are under the band). */
const LIDS = "M22.9 32.9q3.1 2.3 6.1 0M35 31.4q3.1 2.3 6.1 0";
/** How long the chat stays untouched before the dragon wakes for a round. */
export const IDLE_MS = 7_000;
/** The rest between two rounds, from the end of one. */
const REST_MS = [25_000, 40_000] as const;
let peeked = false;

/** Whether an input event left text in its field (the composer is a textarea or an editable). */
function holdsText(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
    return target.value.trim() !== "";
  return target instanceof HTMLElement && (target.textContent ?? "").trim() !== "";
}

export function DozoDragonAsleep() {
  const [moves] = useState(() => !window.matchMedia?.(REDUCED).matches);
  const [peek] = useState(() => moves && !peeked);
  const [roaming, setRoaming] = useState(false);
  const [typing, setTyping] = useState(false);
  const [wait, setWait] = useState({ ms: IDLE_MS, round: 0 });
  const lastTouch = useRef(0);
  useEffect(() => {
    peeked = true;
    lastTouch.current = Date.now();
  }, []);
  const touched = () => {
    lastTouch.current = Date.now();
  };
  useEventListener(window, "pointermove", touched, { passive: true });
  useEventListener(window, "pointerdown", touched, { passive: true });
  useEventListener(window, "keydown", touched);
  // Never in the capture phase: React would render this state before its own listener has seen the
  // edit, and a composer rendered along with it writes its old, empty draft over the typed words.
  useEventListener(window, "input", (event) => {
    const text = holdsText(event.target);
    setTyping(text);
    if (text) setRoaming(false);
  });
  useEventListener(document, "visibilitychange", () => {
    if (document.hidden) setRoaming(false);
  });
  // When the wait is over the dragon goes only if the chat really stayed untouched and in sight;
  // otherwise it waits out the rest of the quiet time again.
  useTimeout(
    () => {
      const quiet = Date.now() - lastTouch.current;
      if (quiet >= IDLE_MS && !document.hidden) setRoaming(true);
      else setWait(({ round }) => ({ ms: Math.max(IDLE_MS - quiet, 1_000), round: round + 1 }));
    },
    moves && !roaming && !typing ? wait.ms : null,
    wait.round,
  );
  const onAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.animationName !== "dozo-dragon-roam") return;
    setRoaming(false);
    const [low, high] = REST_MS;
    setWait(({ round }) => ({ ms: low + Math.random() * (high - low), round: round + 1 }));
  };
  if (typing) return null;
  return (
    <div
      className="dozo-dragon-asleep"
      data-peek={peek || undefined}
      data-roam={roaming || undefined}
      aria-hidden="true"
    >
      <div className="dd-art" onAnimationEnd={onAnimationEnd}>
        <div className="dd-sway">
          <img src="/dozo-dragon-asleep.svg" alt="" width={1440} height={630} draggable={false} />
          <svg viewBox="-120 -290 1440 630">
            <g transform={HEAD}>
              <path className="dd-band" d={DOZO_VISOR} />
              <path className="dd-lids" d={LIDS} />
              <g className="dd-eyes">
                <circle cx="25.95" cy="32.74" r="3.2" />
                <circle cx="38.05" cy="31.26" r="3.2" />
              </g>
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}
