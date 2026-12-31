import { trackDozoEyes } from "@rakazo/ui-web/dozo-avatar";
import { DOZO_VISOR } from "@rakazo/ui-web/dozo-logo";
import type { CSSProperties } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "../components/dozo-dragon.css";

/**
 * The landing page's dragon beside the sign-in logo (dozo/design/README.md, Decisions). The art is
 * the landing page's `dragon-head.svg` (apps/web/public/dozo-dragon-head.svg); its open eyes are
 * drawn over it here, where the landing page's `eyes()` puts them (dozo/landing/dragon.mjs), on
 * the dragon's own night-blue band in cream, the same in every theme, and the avatars' loop moves
 * them: at the first field until the pointer
 * moves, then after the pointer. It comes in once per page load. It stands in the auth form, which
 * upstream's AuthFrame draws, so it keeps its place beside the logo on every step.
 */
const HEAD = "translate(268 -38) rotate(-6) scale(-1.25 1.25) translate(-14 -40)";
/** The logo's visor reach; negative across, as the head is mirrored. */
const EYE_LIMIT = [-3, 2.2] as const;
const REDUCED = "(prefers-reduced-motion: reduce)";
let arrived = false;

function centre(element: Element | null) {
  if (!element) return undefined;
  const box = element.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

export function DozoAuthDragon() {
  const [form, setForm] = useState<HTMLFormElement | null>(null);
  // The auth pages draw their form on their own schedule (upstream's password page after its own
  // reads, another step, another address), so the page is watched rather than read once.
  useLayoutEffect(() => {
    const find = () =>
      setForm(document.querySelector<HTMLFormElement>('[data-rakazo-surface="auth"] form'));
    // Match dozo-dragon.css. A hidden <img> still downloads and its eyes keep measuring the field.
    const narrow = window.matchMedia?.("(max-width: 559px)");
    let observer: MutationObserver | undefined;
    const sync = () => {
      if (narrow?.matches) {
        observer?.disconnect();
        setForm(null);
        return;
      }
      find();
      observer ??= new MutationObserver(find);
      observer.observe(document.body, { childList: true, subtree: true });
    };
    sync();
    narrow?.addEventListener?.("change", sync);
    return () => {
      narrow?.removeEventListener?.("change", sync);
      observer?.disconnect();
    };
  }, []);
  return form ? createPortal(<Head form={form} />, form) : null;
}

function Head({ form }: { form: HTMLFormElement }) {
  const [arriving] = useState(() => !arrived && !window.matchMedia?.(REDUCED).matches);
  const [blink] = useState(() => 4 + Math.random() * 2);
  const visor = useRef<SVGRectElement>(null);
  const eyes = useRef<SVGGElement>(null);
  useEffect(() => {
    arrived = true;
  }, []);
  // Both refs are set by the time effects run: the drawing below always renders them.
  useEffect(
    () =>
      trackDozoEyes(visor.current!, eyes.current!, EYE_LIMIT, () =>
        centre(form.querySelector("input:not([type=hidden])")),
      ),
    [form],
  );
  return (
    <span
      className="dozo-dragon-signin"
      data-arriving={arriving || undefined}
      aria-hidden="true"
      style={{ "--dozo-dragon-blink": `${blink.toFixed(2)}s` } as CSSProperties}
    >
      <span className="dd-art">
        <img src="/dozo-dragon-head.svg" alt="" width={360} height={160} draggable={false} />
        <svg viewBox="0 -140 360 160">
          <g transform={HEAD}>
            <path className="dd-band" d={DOZO_VISOR} />
            <rect
              ref={visor}
              className="dd-visor"
              x="15"
              y="23"
              width="34"
              height="16"
              fill="none"
            />
            <g ref={eyes} className="dd-eyes">
              <g className="dd-blink">
                <circle cx="25.95" cy="32.74" r="3.2" />
                <circle cx="38.05" cy="31.26" r="3.2" />
              </g>
            </g>
          </g>
        </svg>
      </span>
    </span>
  );
}
