import type { Panel, RightPanelState } from "./right-panel-state";
import {
  readRightPanelState as readSaved,
  writeRightPanelState as writeSaved,
} from "./right-panel-state";

export * from "./right-panel-state";

/** Where the panel covers the whole chat (below the shell's `md` breakpoint). */
const NARROW = "(max-width: 767px)";

/** Chats whose panel was set since this page loaded. */
const setThisLoad = new Set<string>();

/**
 * On a narrow screen the panel covers the chat, so a page load shows the chat and a panel left
 * open last time stays closed until asked for. A panel set since the page loaded, such as one a
 * link to another Space's bot settings opens, is restored as before; so is everything on a wide
 * screen.
 */
export function readRightPanelState(key: string): RightPanelState {
  if (!setThisLoad.has(key) && window.matchMedia?.(NARROW).matches) return { panel: null };
  return readSaved(key);
}

export function writeRightPanelState(key: string, panel: Panel, routineId?: string) {
  setThisLoad.add(key);
  writeSaved(key, panel, routineId);
}
