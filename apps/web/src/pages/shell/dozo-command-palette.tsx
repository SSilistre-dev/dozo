import type { ComponentProps } from "react";
import { CommandPalette as UpstreamCommandPalette } from "./command-palette";

/** About a second: long enough for the chosen chat's composer to replace the previous one. */
const FOCUS_FRAMES = 60;

/**
 * Upstream's command palette, with focus handed to the chat it opens: the closing dialog returns
 * focus to where it was before, which is usually nowhere (BODY).
 */
export function CommandPalette(props: ComponentProps<typeof UpstreamCommandPalette>) {
  return (
    <UpstreamCommandPalette
      {...props}
      onSelectBot={(botId) => {
        props.onSelectBot(botId);
        focusOpenedChat();
      }}
    />
  );
}

// The composer is remounted for the new chat some frames later, which drops focus from the old
// one, so it is taken again while nothing else has it.
function focusOpenedChat(frame = 0) {
  requestAnimationFrame(() => {
    const chat = document.querySelector<HTMLElement>('main[data-space-switch="main"]');
    if (frame === 0 || document.activeElement === document.body) {
      chat?.querySelector<HTMLElement>('[data-testid="composer-field"] textarea')?.focus();
    }
    if (frame < FOCUS_FRAMES) focusOpenedChat(frame + 1);
  });
}
