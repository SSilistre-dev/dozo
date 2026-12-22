import type { BotAvatarSet } from "@rakazo/contracts";
import { botAvatarPhoto, parseBotAvatarValue } from "@rakazo/contracts";
import { darkTokens } from "@rakazo/ui-tokens";
import { resolvePersonaColorDef } from "./avatars/bot-avatar-colors.js";
import { illustratedAvatar } from "./avatars/illustrated-avatar.js";
import type { DozoCharacter, DozoPaint } from "./dozo-avatar-art-drawings.js";
import { DOZO_AVATAR_ART, DOZO_BOT_PALETTE, DOZO_CHARACTERS } from "./dozo-avatar-art-drawings.js";

export type { DozoCharacter, DozoPaint, DozoShape } from "./dozo-avatar-art-drawings.js";
export { DOZO_AVATAR_ART, DOZO_BOT_PALETTE, DOZO_CHARACTERS } from "./dozo-avatar-art-drawings.js";
export type { DozoAvatarGroup } from "./dozo-avatar-art-layout.js";
export { dozoAvatarLayout } from "./dozo-avatar-art-layout.js";

/**
 * The avatar packs the picker offers: the Dozo characters, and upstream's birds. Upstream's other
 * sets draw its own mascot, so they are not offered.
 */
export const DOZO_AVATAR_PACKS = ["organic", "birds"] as const satisfies readonly BotAvatarSet[];

/** The pack a stored set is drawn as: a set that is not offered is drawn as the Dozo character. */
export function dozoAvatarPack(set?: string | null): (typeof DOZO_AVATAR_PACKS)[number] {
  return DOZO_AVATAR_PACKS.find((pack) => pack === set) ?? "organic";
}

export function dozoHashSeed(seed: string): number {
  "worklet";
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** A seed that is a character's own name gets that character; any other seed is hashed. */
export function dozoCharacterForSeed(seed: string): DozoCharacter {
  const key = seed.trim().toLowerCase();
  return (
    DOZO_CHARACTERS.find((name) => name === key) ??
    (DOZO_CHARACTERS[dozoHashSeed(key) % DOZO_CHARACTERS.length] as DozoCharacter)
  );
}

/** Hue in degrees, or undefined for a colour too grey to have one. */
function hueOf(hex: string): number | undefined {
  const digits = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(digits.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (spread < 0.12) return undefined;
  const sixth =
    max === r ? ((g - b) / spread) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
  return (sixth * 60 + 360) % 360;
}

const hueDistance = (a: number, b: number) => 180 - Math.abs(Math.abs(a - b) - 180);

/**
 * The character a bot is drawn as. A shape picked in the avatar editor names one directly;
 * otherwise it is the character whose colour is closest in hue to the bot's colour, so the colour
 * picker still changes the avatar; a colourless bot (white, grey) falls back to its identity.
 */
export function dozoCharacterForLook(identity: string, avatarValue?: string | null): DozoCharacter {
  const parsed = avatarValue ? parseBotAvatarValue(avatarValue) : undefined;
  if (parsed?.kind === "shape") {
    return DOZO_CHARACTERS[parsed.shapeIndex % DOZO_CHARACTERS.length] as DozoCharacter;
  }
  const explicit = parsed && "color" in parsed ? parsed.color : avatarValue;
  const hue = hueOf(resolvePersonaColorDef(identity, explicit).hex);
  if (hue === undefined) return dozoCharacterForSeed(identity);
  return DOZO_CHARACTERS.reduce((best, name) =>
    hueDistance(hue, hueOf(DOZO_BOT_PALETTE[name][1]) as number) <
    hueDistance(hue, hueOf(DOZO_BOT_PALETTE[best][1]) as number)
      ? name
      : best,
  );
}

/**
 * The colour a bot wears, as `#rrggbb`: the one picked for it (its swatch), or the one upstream
 * assigns a bot without a valid colour. Its accessory, your own bubble in its chat and its
 * notification portrait all take it from here. White has none: such a bot is drawn in the head's
 * ink alone, since a white accessory would vanish on a white head or a light page.
 */
export function dozoBotColor(identity: string, avatarValue?: string | null): string | undefined {
  const parsed = avatarValue ? parseBotAvatarValue(avatarValue) : undefined;
  const explicit = parsed && "color" in parsed ? parsed.color : avatarValue;
  const def = resolvePersonaColorDef(identity, explicit);
  if (def.id === "white") return undefined;
  const digits = def.hex.slice(1).toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((c) => c + c).join("") : digits}`;
}

/**
 * A still drawing for surfaces without the web component. It stands on a dark tile, like the app
 * icon, because a notification gives no say over the surface behind it.
 */
export function dozoAvatarSvg(
  character: DozoCharacter,
  size = 96,
  accent: string = DOZO_BOT_PALETTE[character][1],
): string {
  const ink = darkTokens.foreground;
  const fill: Record<DozoPaint, string> = {
    body: `fill="${ink}" fill-rule="evenodd"`,
    line: `fill="none" stroke-width="2.6" stroke-linecap="round" stroke="${ink}"`,
    accent: `fill="${accent}"`,
  };
  const shapes = DOZO_AVATAR_ART[character].map(([, tag, paint, attrs]) => {
    const drawn = Object.entries(attrs).map(([name, value]) => `${name}="${value}"`);
    return `<${tag} ${drawn.join(" ")} ${fill[paint]}/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64"><rect width="64" height="64" rx="18" fill="${darkTokens.background}"/><g transform="translate(32 33) scale(0.78) translate(-32 -32.5)">${shapes.join("")}</g></svg>`;
}

/**
 * A static notification portrait: the bot's saved photo, its bird, or the character it is drawn
 * as. Every drawing stands on its own tile, so the page behind it, which upstream's callers name,
 * changes nothing.
 */
export function notificationAvatarSource(
  bot: { id: string; color: string; avatarSet?: string | null },
  _page?: "light" | "dark",
): string {
  const photo = botAvatarPhoto(bot.color);
  if (photo) return photo;
  const drawing =
    illustratedAvatar(dozoAvatarPack(bot.avatarSet), bot.color, bot.id) ??
    dozoAvatarSvg(
      dozoCharacterForLook(bot.id, bot.color),
      96,
      dozoBotColor(bot.id, bot.color) ?? darkTokens.foreground,
    );
  return `data:image/svg+xml,${encodeURIComponent(drawing)}`;
}

export type DozoMotionState = "working" | "waiting" | "idle";

/**
 * The motion `dozo-avatar.css` declares, in numbers: how far each accessory pulses while its bot
 * works (`pulse`), when it waits on you (`attn`) and how far it fades then (`dim`), and the timings
 * every character shares. A test holds the stylesheet and these equal.
 */
export const DOZO_AVATAR_MOTION = {
  characters: {
    sora: { pulse: 1, attn: 1.08, dim: 0.5 },
    kumo: { pulse: 1.08, attn: 1.14, dim: 1 },
    hana: { pulse: 1.25, attn: 1.6, dim: 0.5 },
    taro: { pulse: 1.12, attn: 1.25, dim: 0.5 },
    yuki: { pulse: 1.08, attn: 1.14, dim: 1 },
    mochi: { pulse: 1.12, attn: 1.3, dim: 0.5 },
  } satisfies Record<DozoCharacter, { pulse: number; attn: number; dim: number }>,
  bobSeconds: 3.2,
  /** How far a working bot's head rises, in canvas units. */
  bobRise: -2.2,
  glowSeconds: 2.4,
  attnSeconds: 4.5,
  /** Where the accessory is still, at its peak and still again, as a share of the cycle. */
  attnKeyframes: [0, 0.68, 0.8, 0.92, 1],
  /** The blink starts here, is shut at the second value and is open again at 1. */
  blinkKeyframes: [0.97, 0.985],
  blinkScale: 0.1,
  sleepScale: 0.3,
} as const;

/** Seconds of one blink cycle for a seed: each avatar has its own, so a list never blinks in unison. */
export function dozoBlinkPeriod(seed: string): number {
  "worklet";
  return 4 + ((dozoHashSeed(seed) >>> 8) % 20) / 10;
}

function cycle(seconds: number, length: number): number {
  "worklet";
  return (((seconds % length) + length) % length) / length;
}

/** Ease in and out between two keyframes, 0 to 1. */
function smooth(progress: number): number {
  "worklet";
  return (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, progress)))) / 2;
}

/** 0 at the cycle's ends and 1 in the middle, eased. */
function swell(phase: number): number {
  "worklet";
  return (1 - Math.cos(2 * Math.PI * phase)) / 2;
}

/**
 * What moves at one moment, the same as the web's keyframes: the head's rise, the scale and
 * opacity of the accessory, and the eyes' vertical scale. It runs on the UI thread, so everything
 * it calls is a worklet. A sleeper's eyes stay half shut and it does not move; a working bot bobs
 * and its accessory pulses; one waiting on you gives its accessory a nudge now and then.
 */
export function dozoAvatarFrame(
  character: DozoCharacter,
  state: DozoMotionState,
  seconds: number,
  seed: string,
) {
  "worklet";
  const motion = DOZO_AVATAR_MOTION;
  const { pulse, attn, dim } = motion.characters[character];
  if (state === "idle") {
    return { headY: 0, featureScale: 1, featureOpacity: 1, eyeScaleY: motion.sleepScale };
  }
  const hash = dozoHashSeed(seed);
  const period = dozoBlinkPeriod(seed);
  const blinkAt = cycle(seconds + (((hash >>> 16) % 100) / 100) * period, period);
  const [from, shut] = motion.blinkKeyframes;
  const closed =
    blinkAt < shut
      ? smooth((blinkAt - from) / (shut - from))
      : 1 - smooth((blinkAt - shut) / (1 - shut));
  const eyeScaleY = 1 - (1 - motion.blinkScale) * closed;
  if (state === "working") {
    const bob = swell(cycle(seconds + (hash % 30) / 10, motion.bobSeconds));
    const glow = swell(cycle(seconds, motion.glowSeconds));
    return {
      headY: motion.bobRise * bob,
      featureScale: 1 + (pulse - 1) * glow,
      featureOpacity: 1 - (1 - dim) * glow,
      eyeScaleY,
    };
  }
  const [, rise, peak, fall] = motion.attnKeyframes;
  const at = cycle(seconds, motion.attnSeconds);
  const nudge =
    at < rise || at >= fall
      ? 0
      : at < peak
        ? smooth((at - rise) / (peak - rise))
        : 1 - smooth((at - peak) / (fall - peak));
  return {
    headY: 0,
    featureScale: 1 + (attn - 1) * nudge,
    featureOpacity: 1 - (1 - dim) * nudge,
    eyeScaleY,
  };
}
