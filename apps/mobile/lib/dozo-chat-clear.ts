import { createListeners } from "@rakazo/core/listeners";
import { currentApiBase } from "./api/api";
import { notifyConversationCleared } from "./thread/conversation-cleared";

const late = createListeners<{ apiBase: string; botId: string }>();
export const onDozoLateClear = late.subscribe;

/** A clear finishing after a server switch must only drop copies on its original server. */
export async function dozoClearConversation(botId: string, send: () => Promise<unknown>) {
  const apiBase = currentApiBase();
  await send();
  if (apiBase === currentApiBase()) notifyConversationCleared(botId);
  else late.emit({ apiBase, botId });
}
