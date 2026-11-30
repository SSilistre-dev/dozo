import type { DozoCharacter } from "@rakazo/core";
import {
  DOZO_AVATAR_ART,
  DOZO_BOT_PALETTE,
  DOZO_CHARACTERS,
  dozoCharacterForSeed,
  dozoHashSeed,
} from "@rakazo/core";
import type { AnimationEvent, CSSProperties, ReactNode } from "react";
import { createElement, Fragment, memo, useEffect, useRef } from "react";
import type { DozoAvatarState, Live } from "./dozo-avatar-tracking.js";
import {
  measureOne,
  reduced,
  SLEEP_OPEN,
  track,
  trackers,
  wake,
  watchVisibility,
} from "./dozo-avatar-tracking.js";
import { cn } from "./lib/utils.js";
import "./dozo-avatar.css";

export type { DozoAvatarState } from "./dozo-avatar-tracking.js";
export { trackDozoEyes } from "./dozo-avatar-tracking.js";
export { DOZO_CHARACTERS, dozoCharacterForSeed };

/** Below this size pointer tracking and idle motion are off: unreadable, and wasted frames. */
const MIN_MOTION_SIZE = 32;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/**
 * Draws a character from the shared art data (`DOZO_AVATAR_ART` in `@rakazo/core`, which also
 * holds the palette). Shapes that move together are grouped; children are passed by position, so
 * no element needs a key.
 */
function Art({ character }: { character: DozoCharacter }) {
  const groups: [part: "head" | "feature" | "eyes", nodes: ReactNode[]][] = [];
  for (const [part, tag, paint, attrs] of DOZO_AVATAR_ART[character]) {
    const node = createElement(tag, { className: `da-${paint}`, ...attrs });
    const last = groups[groups.length - 1];
    if (last?.[0] === part) last[1].push(node);
    else groups.push([part, [node]]);
  }
  return createElement(
    Fragment,
    null,
    ...groups.flatMap(([part, nodes]) => {
      if (part === "head") return nodes;
      if (part === "feature") return [createElement("g", { className: "da-feature" }, ...nodes)];
      const blink = createElement("g", { className: "da-blink" }, ...nodes);
      return [createElement("g", { className: "da-eyes" }, blink)];
    }),
  );
}

const EYE_LIMIT: Record<DozoCharacter, readonly [number, number]> = {
  sora: [3.2, 2.4],
  kumo: [3.2, 2],
  hana: [3.2, 2.4],
  taro: [2.8, 2.4],
  yuki: [3.4, 2.6],
  mochi: [3.4, 2],
};
const WAKE_HOLD_MS = 900;

export interface DozoAvatarProps {
  /** Stable identity (bot id or name). Picks the character, and its colour unless `color` is set. */
  seed: string;
  /** The character to draw, when something other than the seed decides it. */
  character?: DozoCharacter;
  /**
   * Explicit accessory colour, a hex value (the bot's own colour); `null` for a bot with none, whose
   * accessory takes the head's ink. Left out, the character's palette colour. The character stays
   * seed-based.
   */
  color?: string | null;
  size?: number;
  state?: DozoAvatarState;
  className?: string;
  /** Accessible label. Without it the avatar is decorative. */
  title?: string;
  /** Eyes follow the pointer and the avatar reacts to hover. Turn off for dense lists. */
  interactive?: boolean;
}

export const DozoAvatar = memo(function DozoAvatar({
  seed,
  character = dozoCharacterForSeed(seed),
  color,
  size = 36,
  state = "idle",
  className,
  title,
  interactive = true,
}: DozoAvatarProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const live = useRef<Live>({ state, awakeUntil: 0 });

  const full = size >= MIN_MOTION_SIZE;
  const tracking = interactive && full;
  const hash = dozoHashSeed(seed);
  // Each avatar blinks on its own period and phase, so a list never blinks in unison.
  const blinkPeriod = 4 + ((hash >>> 8) % 20) / 10;
  const [light, dark] = DOZO_BOT_PALETTE[character];
  const style = {
    width: size,
    height: size,
    "--dozo-delay": `${-((hash % 30) / 10)}s`,
    "--dozo-blink-period": `${blinkPeriod}s`,
    "--dozo-blink-delay": `${-(((hash >>> 16) % 100) / 100) * blinkPeriod}s`,
    // The character's colour: its accessory, and the tint dozo-shell.css gives the open bot's row
    // (which reads this name, kept from the tile the colour once filled). light-dark() follows the
    // theme's color-scheme; an explicit hex colour wins, and a colourless bot wears the head's ink.
    "--dozo-tile":
      color === null
        ? "var(--dozo-body)"
        : color && HEX_COLOR.test(color)
          ? color
          : `light-dark(${light}, ${dark})`,
  } as CSSProperties;

  useEffect(() => {
    live.current.state = state;
    wake();
  }, [state]);

  useEffect(() => {
    const root = rootRef.current;
    return root ? watchVisibility(root) : undefined;
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    const eyes = root?.querySelector<SVGGElement>(".da-eyes");
    if (!tracking || !root || !eyes) {
      // The hover handlers are gone, so no leave will come: a hold set by an earlier hover ends here.
      live.current.awakeUntil = 0;
      return;
    }
    const open = live.current.state === "idle" ? SLEEP_OPEN : 1;
    return track({
      live: live.current,
      root,
      eyes,
      limit: EYE_LIMIT[character],
      x: 0,
      y: 0,
      open,
      cx: 0,
      cy: 0,
      applied: "",
      awake: false,
      visible: !root.hasAttribute("data-offscreen"),
    });
  }, [tracking, character]);

  const onEnter = () => {
    live.current.awakeUntil = Infinity;
    // The layout may have shifted without a scroll or resize; measure this avatar again before aiming.
    const tracker = rootRef.current && trackers.get(rootRef.current);
    if (tracker) measureOne(tracker);
    wake();
    if (!reduced) svgRef.current?.classList.add("is-hop");
  };
  const onLeave = () => {
    live.current.awakeUntil = performance.now() + WAKE_HOLD_MS;
    wake();
  };
  const onAnimationEnd = (event: AnimationEvent<SVGSVGElement>) => {
    if (event.target === event.currentTarget) event.currentTarget.classList.remove("is-hop");
  };
  // React has no prop for animationcancel, which ends a hop that animationend never reports.
  useEffect(() => {
    const svg = svgRef.current;
    const clear = () => svg?.classList.remove("is-hop");
    svg?.addEventListener("animationcancel", clear);
    return () => svg?.removeEventListener("animationcancel", clear);
  }, []);

  return (
    <span
      ref={rootRef}
      className={cn("dozo-avatar", `dozo-avatar-${state}`, className)}
      data-character={character}
      data-state={state}
      data-motion={full ? "full" : "still"}
      style={style}
      {...(title ? { role: "img", "aria-label": title } : { "aria-hidden": true })}
      onPointerEnter={tracking ? onEnter : undefined}
      onPointerLeave={tracking ? onLeave : undefined}
    >
      <svg
        ref={svgRef}
        className="da-svg"
        viewBox="0 0 64 64"
        aria-hidden="true"
        onAnimationEnd={onAnimationEnd}
      >
        <g className="da-head">
          <Art character={character} />
        </g>
      </svg>
    </span>
  );
});
