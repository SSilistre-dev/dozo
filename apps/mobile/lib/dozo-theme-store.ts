import type { ColorTokens, ResolvedAppearance } from "@rakazo/ui-tokens";
import type { CustomThemeDefinition, UiThemeSelection } from "@rakazo/ui-tokens/custom-theme";
import { tokensForThemeSelection as presetTokens } from "@rakazo/ui-tokens/custom-theme";
import { dozoTheme } from "@rakazo/ui-tokens/dozo-themes";
import * as SecureStore from "expo-secure-store";
import {
  getCachedCustomTheme,
  getCachedThemePreference,
  getThemeSnapshotVersion as presetVersion,
  setThemePreference as setPreset,
} from "./appearance/ui-theme";
import type { DozoBubble } from "./dozo-theme";
import {
  dozoThemeKey,
  tokensForAppearance as dozoTokens,
  getDozoBubble,
  getDozoTheme,
  setDozoChoice,
} from "./dozo-theme";

export {
  getCachedCustomTheme,
  getCachedThemePreference,
  hasSavedCustomTheme,
  setCustomTheme,
} from "./appearance/ui-theme";

// Where the named theme and the message colour are kept on this device, under the names the web app
// uses. The theme's tone is stored as upstream's Light or Dark choice, as on the web, so a name that
// is gone, or whose tone is not the stored choice, reads as plain Light or Dark. There is no
// account copy: the server has no field for it.

export const DOZO_THEME_STORAGE_KEY = "dozo.uiTheme";
export const DOZO_BUBBLE_STORAGE_KEY = "dozo.uiBubble";

// Writes go out in the order they were made, so the last pick is the one stored.
let writes: Promise<void> = Promise.resolve();

function store(key: string, value: string | null) {
  writes = writes.then(async () => {
    try {
      if (value === null) await SecureStore.deleteItemAsync(key);
      else await SecureStore.setItemAsync(key, value);
    } catch {
      // Keep the in-memory choice when SecureStore is unavailable.
    }
  });
}

/**
 * A named theme counts only beside its tone in Default. Presets and Custom keep the
 * independent message color even when a previous name is still on disk.
 */
export async function loadDozoTheme(preference: string): Promise<void> {
  try {
    const [id, stored] = await Promise.all([
      SecureStore.getItemAsync(DOZO_THEME_STORAGE_KEY),
      SecureStore.getItemAsync(DOZO_BUBBLE_STORAGE_KEY),
    ]);
    const theme = getCachedThemePreference() === "default" ? dozoTheme(id) : undefined;
    const next = theme && theme.tone === preference ? theme : undefined;
    const bubble = stored === "neutral" ? "neutral" : "bot";
    if (next !== getDozoTheme() || bubble !== getDozoBubble())
      setDozoChoice({ theme: next, bubble });
  } catch {
    // Keep what is in memory when SecureStore is unavailable.
  }
}

/** Marks the named theme (null: none) and stores it. The caller sets the tone beside it. */
export function setDozoTheme(id: string | null): void {
  const theme = dozoTheme(id);
  if (theme && getCachedThemePreference() !== "default") void setPreset("default");
  store(DOZO_THEME_STORAGE_KEY, theme ? theme.id : null);
  setDozoChoice({ theme });
}

/** Theme picks supersede a named palette without discarding the saved custom colors. */
export function setThemePreference(theme: UiThemeSelection) {
  if (getDozoTheme() || theme === "default") setDozoTheme(null);
  return setPreset(theme);
}

export function getThemeSnapshotVersion() {
  return `${presetVersion()}:${dozoThemeKey()}`;
}

// Navigation depends on palette identity. Each edit replaces the immutable custom definition.
const customPalettes = {
  dark: new WeakMap<CustomThemeDefinition, ColorTokens>(),
  light: new WeakMap<CustomThemeDefinition, ColorTokens>(),
};

/** The same palette for the app, its settings preview and Android's native sheets. */
export function tokensForThemeSelection(
  theme: UiThemeSelection,
  appearance: ResolvedAppearance,
  custom: CustomThemeDefinition,
) {
  if (theme === "default") return dozoTokens(appearance);
  if (theme !== "custom") return presetTokens(theme, appearance);
  const palettes = customPalettes[appearance];
  let tokens = palettes.get(custom);
  if (!tokens) {
    tokens = presetTokens(theme, appearance, custom);
    palettes.set(custom, tokens);
  }
  return tokens;
}

export function tokensForAppearance(appearance: ResolvedAppearance) {
  return tokensForThemeSelection(getCachedThemePreference(), appearance, getCachedCustomTheme());
}

export function setDozoBubble(bubble: DozoBubble): void {
  store(DOZO_BUBBLE_STORAGE_KEY, bubble === "neutral" ? "neutral" : null);
  setDozoChoice({ bubble });
}
