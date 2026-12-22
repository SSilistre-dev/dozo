import type { Messages } from "@lingui/core";
import { setupI18n } from "@lingui/core";
import { findBotTemplate } from "@rakazo/core";
import { expect, it } from "vitest";
import { messages as tr } from "../locales/tr/messages.po";
import { dozoMeetingPrepCopy } from "./dozo-meeting-prep-copy";

// Runs on the branded tree: anchored rules add the template and its Turkish catalog entries.

const copyIn = (locale: string, messages: Messages = {}) =>
  dozoMeetingPrepCopy(setupI18n({ locale, messages: { [locale]: messages } }));

it("matches the server's English, which other clients show", () => {
  const { name, summary, sample } = findBotTemplate("meeting-prep")!;
  expect(copyIn("en")).toEqual({ name, summary, sample });
});

it("speaks the language it is asked for, whatever the app's own is", () => {
  const english = copyIn("en");
  const turkish = copyIn("tr", tr as Messages);
  expect(turkish.name).toBe("Toplantı hazırlığı");
  expect(turkish.summary).not.toBe(english.summary);
  expect(turkish.sample).not.toBe(english.sample);
});
