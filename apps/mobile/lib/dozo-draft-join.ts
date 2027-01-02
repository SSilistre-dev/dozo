import type { ComposerMentionBinding } from "@rakazo/core";

type Draft = { text: string; bindings: ComposerMentionBinding[] };

/**
 * A bot's chat can open before its thread is known (no saved copy, no connection). What is typed
 * then is saved under the bot alone, while an older draft waits under the thread. Once the thread is
 * known both belong in the one box: the older text first, so the cursor stays after what was just
 * typed.
 */
export function dozoJoinDrafts(older: Draft | undefined, typed: Draft): Draft {
  if (!older) return typed;
  // Joined before, and only the delete of the typed copy failed.
  if (older.text === typed.text || older.text.endsWith(`\n${typed.text}`)) return older;
  const offset = older.text.length + 1;
  return {
    text: `${older.text}\n${typed.text}`,
    bindings: [
      ...older.bindings,
      ...typed.bindings.map((binding) => ({
        ...binding,
        start: binding.start + offset,
        end: binding.end + offset,
      })),
    ],
  };
}
