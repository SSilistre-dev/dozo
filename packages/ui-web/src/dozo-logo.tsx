import { DOZO_SHARE_LINK_WEB_PREFIX } from "@rakazo/contracts";
import { Spinner } from "./components/ui/spinner.js";
import { cn } from "./lib/utils.js";

const HEAD =
  "M35 10L45 10C52.35 10 57 14.65 57 22L57 26C57 44.82 47.82 54 29 54L19 54C11.65 54 7 49.35 7 42L7 38C7 19.18 16.18 10 35 10ZM21.6 25.22L42.04 22.71C45.93 22.23 48.7 24.39 49.17 28.28L49.37 29.87C49.97 34.73 47.27 38.19 42.4 38.78L21.96 41.29C18.07 41.77 15.3 39.61 14.83 35.72L14.63 34.13C14.03 29.27 16.73 25.81 21.6 25.22Z";
const BAND_PATHS = [
  "M6.94 22.82C6.89 23.09 6.71 23.9 6.6 24.44C6.5 24.97 6.39 25.51 6.29 26.05C6.19 26.59 6.09 27.13 6 27.68C5.91 28.22 5.82 28.76 5.74 29.3C5.65 29.85 5.57 30.39 5.5 30.94C5.42 31.48 5.35 32.03 5.28 32.57C5.21 33.12 5.15 33.66 5.09 34.21C5.03 34.76 4.95 35.58 4.92 35.86L6.22 34.74L7.2 36.14C7.24 35.88 7.37 35.08 7.46 34.55C7.55 34.01 7.65 33.48 7.75 32.96C7.85 32.43 7.95 31.9 8.06 31.37C8.16 30.85 8.28 30.32 8.39 29.8C8.51 29.27 8.62 28.75 8.75 28.23C8.87 27.71 8.99 27.19 9.12 26.67C9.25 26.15 9.39 25.63 9.53 25.12C9.66 24.6 9.88 23.83 9.95 23.57Z",
  "M7.24 22.39C7.13 22.57 6.8 23.11 6.58 23.47C6.37 23.84 6.15 24.2 5.94 24.57C5.73 24.94 5.52 25.31 5.31 25.68C5.1 26.05 4.9 26.42 4.7 26.79C4.5 27.16 4.3 27.54 4.1 27.91C3.91 28.29 3.72 28.67 3.53 29.05C3.34 29.43 3.15 29.81 2.96 30.19C2.78 30.57 2.51 31.15 2.42 31.34L3.88 30.8L4.29 32.3C4.39 32.12 4.7 31.58 4.91 31.22C5.11 30.87 5.33 30.51 5.54 30.16C5.75 29.81 5.97 29.45 6.19 29.1C6.41 28.75 6.63 28.41 6.85 28.06C7.07 27.72 7.3 27.37 7.53 27.03C7.76 26.69 7.99 26.35 8.22 26.01C8.45 25.67 8.69 25.34 8.93 25C9.17 24.67 9.53 24.17 9.65 24.01Z",
  "M10.82 21C25.73 17.96 40.65 16.19 55.57 15.71C55.67 15.62 56.38 17.23 56.73 19.08C40.84 19.52 24.94 21.42 9.05 24.77C7.78 28.03 8.96 24.17 10.82 21Z",
  "M8.01 20.29L9.38 20.41C10.68 20.53 11.46 21.46 11.35 22.76L11.23 24.13C11.12 25.43 10.18 26.21 8.88 26.1L7.52 25.98C6.21 25.87 5.43 24.93 5.54 23.63L5.66 22.27C5.78 20.96 6.71 20.18 8.01 20.29Z",
];
const WORDMARK_PATHS = [
  "M76.2 32A16 16 0 1 0 108.2 32A16 16 0 1 0 76.2 32ZM82.6 32A9.6 9.6 0 1 1 101.8 32A9.6 9.6 0 1 1 82.6 32ZM105 10H105A3.2 3.2 0 0 0 101.8 13.2V43.2A3.2 3.2 0 0 0 105 46.4H105A3.2 3.2 0 0 0 108.2 43.2V13.2A3.2 3.2 0 0 0 105 10Z",
  "M112.68 32A16 16 0 1 0 144.68 32A16 16 0 1 0 112.68 32ZM119.08 32A9.6 9.6 0 1 1 138.28 32A9.6 9.6 0 1 1 119.08 32Z",
  "M153.32 16.64L175.08 16.64A3.2 3.2 0 0 1 175.08 23.04L153.32 23.04A3.2 3.2 0 0 1 153.32 16.64ZM177.465 21.974L155.705 46.294A3.2 3.2 0 0 1 150.935 42.026L172.695 17.706A3.2 3.2 0 0 1 177.465 21.974ZM153.32 40.96L175.08 40.96A3.2 3.2 0 0 1 175.08 47.36L153.32 47.36A3.2 3.2 0 0 1 153.32 40.96Z",
  "M183.4 32A16 16 0 1 0 215.4 32A16 16 0 1 0 183.4 32ZM189.8 32A9.6 9.6 0 1 1 209 32A9.6 9.6 0 1 1 189.8 32Z",
];

/** The visor: the hole in the mark's head, the second outline of HEAD. */
export const DOZO_VISOR = HEAD.slice(HEAD.indexOf("ZM") + 1);
/** The dragon's horns and whiskers on the mark (dozo/landing/dragon.mjs, HEAD). */
const HORNS = "M27 12q-6 -12 -21 -10M36 10q-3 -10 -15 -14";
const WHISKERS = "M54 30c12 2 20 -5 23 -15M52 36c10 8 22 6 28 -2";

const RED = { fill: "var(--dozo-brand-red)" };
const LINE = { fill: "none", stroke: "var(--dozo-brand-red)", strokeLinecap: "round" } as const;
const EASE = ".45 0 .55 1;.45 0 .55 1";

/**
 * The dragon's head for a whole-page wait (upstream's PageLoading, through an anchored rule): the
 * mark in the brand's red with horns and whiskers, its visor the dragon's night-blue band and its eyes
 * cream, the same in every theme (dozo-shell.css names both). It reads as the wait it stands
 * for, like the spinner it replaces; on a share link's page (`/s/<token>`) the spinner stays. It looks from side to side and blinks with the SVG's own
 * animation, since the shell's stylesheet holds none, and is drawn still under reduced motion.
 */
export function DozoLoadingMark({ "aria-label": label }: { "aria-label"?: string }) {
  // A share link's page is not the app: while its code arrives it keeps upstream's spinner.
  if (
    typeof window !== "undefined" &&
    window.location.pathname.startsWith(DOZO_SHARE_LINK_WEB_PREFIX)
  )
    return (
      <Spinner
        className="size-5 text-muted-foreground motion-reduce:animate-none"
        aria-label={label}
      />
    );
  const moves =
    typeof window !== "undefined" &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const eye = (cx: number, cy: number) => (
    <ellipse cx={cx} cy={cy} rx="3.2" ry="3.2">
      {moves ? (
        <animate
          attributeName="ry"
          values="3.2;3.2;0.3;3.2"
          keyTimes="0;0.94;0.97;1"
          dur="4.6s"
          repeatCount="indefinite"
        />
      ) : null}
    </ellipse>
  );
  return (
    <svg
      // The spinner's own promise too: nothing turns for someone who asked for less motion.
      className="dozo-loading-mark motion-reduce:animate-none"
      viewBox="0 -6 84 62"
      width={48}
      height={35}
      role="status"
      aria-label={label}
    >
      <path style={LINE} d={HORNS} strokeWidth={2.6} />
      <path style={LINE} d={WHISKERS} strokeWidth={1.5} />
      <path style={RED} fillRule="evenodd" d={HEAD} />
      {BAND_PATHS.map((d) => (
        <path key={d} style={RED} d={d} />
      ))}
      <path style={{ fill: "var(--dozo-dragon-band)" }} d={DOZO_VISOR} />
      <g className="dozo-loading-eyes" style={{ fill: "var(--dozo-dragon-eye)" }}>
        {moves ? (
          <animateTransform
            attributeName="transform"
            type="translate"
            values="-2 0;2 0;-2 0"
            calcMode="spline"
            keySplines={EASE}
            dur="3.6s"
            repeatCount="indefinite"
          />
        ) : null}
        {eye(25.95, 32.74)}
        {eye(38.05, 31.26)}
      </g>
    </svg>
  );
}

/**
 * The approved Dozo lockup, the same drawing as `dozo/brand/assets/logo-dark.svg`: the mark and the
 * wordmark in the text colour, so it follows the theme, and the band in its red (dozo-shell.css).
 */
export function DozoLogo({
  height = 44,
  title = "Dozo",
  className,
}: {
  height?: number;
  title?: string;
  className?: string;
}) {
  return (
    <svg
      className={cn("dozo-logo shrink-0 text-foreground", className)}
      viewBox="2.42 10 212.98 44"
      width={(height * 212.98) / 44}
      height={height}
      role="img"
      aria-label={title}
    >
      <path fill="currentColor" fillRule="evenodd" d={HEAD} />
      <circle cx="25.95" cy="32.74" r="3.2" fill="currentColor" />
      <circle cx="38.05" cy="31.26" r="3.2" fill="currentColor" />
      {BAND_PATHS.map((d) => (
        <path key={d} className="dozo-logo-band" d={d} />
      ))}
      {WORDMARK_PATHS.map((d) => (
        <path key={d} fill="currentColor" d={d} />
      ))}
    </svg>
  );
}
