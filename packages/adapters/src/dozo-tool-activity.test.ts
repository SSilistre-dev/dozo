import { humanizeToolName } from "@rakazo/core";
import { expect, it } from "vitest";
import { describeToolActivity } from "./runtime/pi/tools/tool-activity.js";
import { USE_TOOL } from "./tools/builtin.tool-definition.js";

it("keeps private input out of live activity for direct and deferred calls", () => {
  const privateText = "private-example-123";
  const args = {
    name: privateText,
    title: privateText,
    query: privateText,
    text: privateText,
    url: `https://${privateText}.example.test`,
    port: 37091,
  };
  for (const name of [
    "browser_sign_in",
    "preview_port",
    "read_queue",
    "phone_calendar_read",
    "phone_contacts_search",
    "phone_location",
    "phone_reminders_read",
    "phone_calendar_create",
    "phone_reminder_create",
    "schedule_runs",
    "schedule_run_now",
  ]) {
    const activity = describeToolActivity(name, args);
    expect(activity).not.toBe(`Using ${humanizeToolName(name).toLowerCase()}`);
    expect(activity).not.toContain(privateText);
    expect(activity).not.toContain(String(args.port));
    expect(describeToolActivity(USE_TOOL, { name, arguments: args })).toBe(activity);
  }
});
