import { t } from "@lingui/core/macro";

/** The label of an approval card's "always" when the server says it allows one command. */
export function dozoAlwaysAllowLabel(serverLabel: string): string | undefined {
  return serverLabel === "Always allow this command" ? t`Always allow this command` : undefined;
}

/**
 * The label of an answer that allows more than one call but not for good: Allow for this run, for
 * input on the bot's screen, and Allow in this chat. An answered card shows it as its button said.
 */
export function dozoRunAllowLabel(id: string): string | undefined {
  if (id === "allow_run") return t`Allow for this run`;
  if (id === "allow_chat") return t`Allow in this chat`;
  return undefined;
}
