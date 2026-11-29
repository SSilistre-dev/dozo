import { expect, it } from "vitest";
import { calendarShareOptions } from "./dozo-calendar-share";

it("names the calendar type for a calendar file only", () => {
  expect(calendarShareOptions("text/calendar")).toEqual({ UTI: "public.calendar-event" });
  expect(calendarShareOptions("text/calendar; charset=utf-8")).toEqual({
    UTI: "public.calendar-event",
  });
  expect(calendarShareOptions("text/plain")).toEqual({});
});
