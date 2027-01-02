import type { Bot } from "@rakazo/contracts";
import { useEffect, useState } from "react";

type Choice = Partial<
  Pick<Bot, "conversationMode" | "isPrimary" | "proactiveEnabled" | "computerMode">
>;
type Refusal = Partial<Record<Exclude<keyof Choice, "computerMode">, string>>;

/** A failed switch returns to its old value. Keep the reason beside that switch. */
export function useDozoBotErrors(bot: Bot) {
  const [error, setGeneral] = useState<string | null>(null);
  const [computerError, setComputerError] = useState<string | null>(null);
  const [refused, setRefused] = useState<Refusal>({});
  useEffect(() => {
    setRefused({});
  }, [
    bot.id,
    bot.conversationMode,
    bot.canChangeConversationMode,
    bot.canBePrimary,
    bot.isPrimary,
    bot.proactiveEnabled,
  ]);

  function setError(message: string | null, patch?: Choice) {
    if (message && patch?.computerMode !== undefined) setComputerError(message);
    else if (message && patch?.conversationMode !== undefined)
      setRefused({ conversationMode: message });
    else if (message && patch?.isPrimary !== undefined) setRefused({ isPrimary: message });
    else if (message && patch?.proactiveEnabled !== undefined)
      setRefused({ proactiveEnabled: message });
    else {
      setGeneral(message);
      setRefused({});
    }
  }

  return { error, setError, computerError, setComputerError, refused };
}
