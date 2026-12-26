import type { Messages } from "@lingui/core";
import { i18n } from "@lingui/core";
import { generateMessageId } from "@lingui/message-utils/generateMessageId";
import { messages as tr } from "@rakazo/i18n/locales/tr/messages.po";
import { beforeEach, expect, it } from "vitest";

// Runs on the branded tree: brand rules give the Turkish catalog the fork's words. Only the catalog
// answers, as the production build strips the English message.

beforeEach(() => {
  i18n.load("tr", tr as Messages);
  i18n.activate("tr");
});

const turkish = (message: string) => i18n._({ id: generateMessageId(message) });

it("calls the bot replies switch of the notification settings Bot mesajları", () => {
  expect(turkish("Agent messages")).toBe("Bot mesajları");
  // The rest of that settings group never said agent.
  for (const label of [
    "Live working status",
    "Replies and completed work",
    "Scheduled tasks",
    "Needs attention",
    "Questions, approvals, takeover",
    "Notification settings",
    "Android blocked notifications.",
  ]) {
    expect(turkish(label)).not.toMatch(/agent/i);
  }
});

it("says why a routine cannot be saved in the web's Turkish words", () => {
  expect(turkish("Choose a trigger")).toBe("Bir tetikleyici seç");
});
