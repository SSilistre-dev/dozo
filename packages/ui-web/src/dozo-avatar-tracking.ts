export type DozoAvatarState = "working" | "waiting" | "idle";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

// ---------------------------------------------------------------------------------------------
// One set of listeners, two observers and one animation-frame loop shared by every mounted avatar.
// The loop only runs while something moves; any event that can change a target wakes it again.

/** Per-instance state both the component and the shared loop read. */
export interface Live {
  state: DozoAvatarState;
  /** Time (rAF clock) until which a hovered idle avatar stays awake; Infinity while hovered. */
  awakeUntil: number;
}

interface Tracker {
  live: Live;
  /** Measured for the eyes' centre: the avatar, or the part of a drawing around its eyes. */
  root: Element;
  eyes: SVGGElement;
  /** Largest eye shift in SVG units that stays inside the visor. */
  limit: readonly [number, number];
  x: number;
  y: number;
  open: number;
  cx: number;
  cy: number;
  applied: string;
  /** Mirrors data-awake on the root, which CSS reads to stop a sleeper blinking. */
  awake: boolean;
  /** Off-screen avatars are neither measured nor moved. */
  visible: boolean;
  /** Where the eyes look while no pointer is on the page; ahead when it gives nothing. */
  rest?: () => { x: number; y: number } | undefined;
}

const GAIN: Record<DozoAvatarState, number> = { working: 0.8, waiting: 1, idle: 0.8 };
export const SLEEP_OPEN = 0.3;
const SLEEP_GAIN = 0.15;
const RANGE = 240;
/** Below these the eyes are visually at their target (the transform is written to 0.01 / 0.001). */
const SETTLED_SHIFT = 0.005;
const SETTLED_OPEN = 0.0005;

export const trackers = new Map<Element, Tracker>();
/** One object mutated in place, so a pointer move allocates nothing. */
const pointer = { x: 0, y: 0, active: false };
let frame = 0;
let lastTime = 0;
let stale = true;
export let reduced = false;
let resizeObserver: ResizeObserver | undefined;
let visibilityObserver: IntersectionObserver | undefined;
const watchedForVisibility = new Set<HTMLElement>();

const clamp = (value: number, max: number) => Math.max(-max, Math.min(max, value));
const isSleeping = (live: Live, now: number) => live.state === "idle" && now >= live.awakeUntil;

/** Starts a frame unless one is already queued or nothing is mounted. */
export function wake() {
  if (frame || trackers.size === 0) return;
  lastTime = 0;
  frame = requestAnimationFrame(tick);
}

function onPointerMove(event: PointerEvent) {
  if (reduced) return;
  pointer.x = event.clientX;
  pointer.y = event.clientY;
  pointer.active = true;
  wake();
}
function onPointerAway() {
  pointer.active = false;
  wake();
}
function markStale() {
  stale = true;
  wake();
}
function onReducedMotionChange(event: MediaQueryListEvent) {
  reduced = event.matches;
  if (reduced) pointer.active = false;
  wake();
}

function onVisibilityChange(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting } of entries) {
    target.toggleAttribute("data-offscreen", !isIntersecting);
    // A paused hop never reaches animationend, which would leave it set and block the next hover.
    if (!isIntersecting) target.querySelector(".da-svg")?.classList.remove("is-hop");
    const tracker = trackers.get(target);
    if (!tracker) continue;
    tracker.visible = isIntersecting;
    if (isIntersecting) markStale();
  }
}

/**
 * Pauses an avatar's CSS animations while it is off-screen. Without IntersectionObserver every
 * avatar counts as visible.
 */
export function watchVisibility(root: HTMLElement): () => void {
  if (typeof IntersectionObserver !== "function") return () => undefined;
  visibilityObserver ??= new IntersectionObserver(onVisibilityChange);
  visibilityObserver.observe(root);
  watchedForVisibility.add(root);
  return () => {
    visibilityObserver?.unobserve(root);
    watchedForVisibility.delete(root);
    if (watchedForVisibility.size === 0) {
      visibilityObserver?.disconnect();
      visibilityObserver = undefined;
    }
  };
}

/**
 * The window and document subscriptions every avatar needs, attached once. This is a module-level
 * subscription and not a per-avatar hook because N avatars would otherwise attach N copies of the
 * same five listeners; the first tracked avatar connects it and the last one disconnects it.
 */
function connectSharedSources(): () => void {
  const query =
    typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MOTION) : undefined;
  reduced = query?.matches ?? false;
  query?.addEventListener?.("change", onReducedMotionChange);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("blur", onPointerAway);
  window.addEventListener("resize", markStale);
  window.addEventListener("scroll", markStale, true);
  document.documentElement.addEventListener("pointerleave", onPointerAway);
  return () => {
    query?.removeEventListener?.("change", onReducedMotionChange);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("blur", onPointerAway);
    window.removeEventListener("resize", markStale);
    window.removeEventListener("scroll", markStale, true);
    document.documentElement.removeEventListener("pointerleave", onPointerAway);
    pointer.active = false;
  };
}

export function measureOne(tracker: Tracker) {
  const rect = tracker.root.getBoundingClientRect();
  tracker.cx = rect.left + rect.width / 2;
  tracker.cy = rect.top + rect.height / 2;
}

function measure() {
  stale = false;
  for (const tracker of trackers.values()) {
    if (tracker.visible) measureOne(tracker);
  }
}

function tick(now: number) {
  frame = 0;
  const dt = lastTime ? Math.min((now - lastTime) / 1000, 0.05) : 0.016;
  lastTime = now;
  // Reduced motion: the eyes take their target at once, with no eased frames in between.
  const follow = reduced ? 1 : 1 - Math.exp(-dt * 10);
  const wakeRate = reduced ? 1 : 1 - Math.exp(-dt * 5);
  // With no pointer nothing can move toward it, so positions stay stale until one appears.
  if (stale && pointer.active) measure();
  let moving = false;
  for (const t of trackers.values()) {
    if (!t.visible) continue;
    const sleeping = isSleeping(t.live, now);
    if (!sleeping !== t.awake) {
      t.awake = !sleeping;
      t.root.toggleAttribute("data-awake", t.awake);
    }
    const gain = sleeping ? SLEEP_GAIN : GAIN[t.live.state];
    // A resting point can move with the layout, so a tracker that has one is measured as it looks.
    const rest = pointer.active || reduced ? undefined : t.rest?.();
    if (rest) measureOne(t);
    const aim = pointer.active ? pointer : rest;
    const tx = aim ? clamp((aim.x - t.cx) / RANGE, 1) * t.limit[0] * gain : 0;
    const ty = aim ? clamp((aim.y - t.cy) / RANGE, 1) * t.limit[1] * gain : 0;
    const open = sleeping ? SLEEP_OPEN : 1;
    t.x += (tx - t.x) * follow;
    t.y += (ty - t.y) * follow;
    t.open += (open - t.open) * wakeRate;
    if (
      Math.abs(tx - t.x) < SETTLED_SHIFT &&
      Math.abs(ty - t.y) < SETTLED_SHIFT &&
      Math.abs(open - t.open) < SETTLED_OPEN
    ) {
      t.x = tx;
      t.y = ty;
      t.open = open;
    } else {
      moving = true;
    }
    // A hovered idle avatar that has just been left falls asleep on a deadline, not on an event.
    if (t.live.state === "idle" && t.live.awakeUntil > now && t.live.awakeUntil !== Infinity) {
      moving = true;
    }
    const transform = `translate(${t.x.toFixed(2)}px,${t.y.toFixed(2)}px) scaleY(${t.open.toFixed(3)})`;
    if (transform !== t.applied) {
      t.eyes.style.transform = transform;
      t.applied = transform;
    }
  }
  if (moving) frame = requestAnimationFrame(tick);
}

let disconnectSources: (() => void) | undefined;

export function track(tracker: Tracker): () => void {
  if (trackers.size === 0) {
    disconnectSources = connectSharedSources();
    if (typeof ResizeObserver === "function") resizeObserver = new ResizeObserver(markStale);
  }
  trackers.set(tracker.root, tracker);
  resizeObserver?.observe(tracker.root);
  markStale();
  return () => {
    // A rebuilt tracker starts asleep and unwritten, so leave neither mark of this one behind.
    tracker.root.removeAttribute("data-awake");
    tracker.eyes.style.removeProperty("transform");
    trackers.delete(tracker.root);
    resizeObserver?.unobserve(tracker.root);
    if (trackers.size > 0) return;
    cancelAnimationFrame(frame);
    frame = 0;
    resizeObserver?.disconnect();
    resizeObserver = undefined;
    disconnectSources?.();
    disconnectSources = undefined;
  };
}

/**
 * The avatars' eyes for a drawing that is not an avatar (the sign-in dragon), in the same loop:
 * always awake, they follow the pointer and, while there is none, look at `rest()`. `root` is
 * measured for their centre; `limit` is the reach in the drawing's units (negative across for a
 * mirrored drawing). Under reduced motion they stay ahead. Returns the cleanup.
 */
export function trackDozoEyes(
  root: Element,
  eyes: SVGGElement,
  limit: readonly [number, number],
  rest?: () => { x: number; y: number } | undefined,
): () => void {
  return track({
    live: { state: "waiting", awakeUntil: 0 },
    root,
    eyes,
    limit,
    x: 0,
    y: 0,
    open: 1,
    cx: 0,
    cy: 0,
    applied: "",
    awake: false,
    visible: true,
    rest,
  });
}
