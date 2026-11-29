// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), download: vi.fn() }));
vi.mock("../lib/pages/artifact-open", () => ({
  fetchArtifactBytes: mocks.fetch,
  downloadArtifact: mocks.download,
  downloadArtifactBytes: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => {
  const t = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (values[index] ?? ""), "");
  return { useLingui: () => ({ t }), Trans: ({ children }: { children: ReactNode }) => children };
});
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray) => strings.join(""),
}));
vi.mock("./messages/ArtifactFileCard", () => ({
  ArtifactFileCard: () => <div data-testid="upstream" />,
}));

import { ArtifactFileCard } from "./dozo-artifact-file-card";

const calendar = new TextEncoder().encode(
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "SUMMARY:Hotel Aurora",
    "DTSTART;VALUE=DATE:20261201",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n"),
);

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.fetch.mockReset().mockResolvedValue(calendar);
  mocks.download.mockReset().mockResolvedValue(undefined);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows a calendar file as its event and downloads it on tap", async () => {
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        target={{ botId: "bot-1" }}
        artifactId="cal-1"
        name="Hotel.ics"
        mimeType="text/calendar"
        size={120}
      />,
    ),
  );
  expect(container.textContent).toContain("Hotel.ics");
  expect(container.textContent).toContain("Hotel Aurora");
  expect(container.textContent).toContain("2026");
  expect(container.querySelector('[data-testid="upstream"]')).toBeNull();
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Download Hotel.ics"]')?.click(),
  );
  expect(mocks.download).toHaveBeenCalledWith(
    { botId: "bot-1" },
    "cal-1",
    "Hotel.ics",
    "text/calendar",
  );
});

it("keeps the download when the event line cannot be read", async () => {
  mocks.fetch.mockRejectedValue(new Error("unavailable"));
  mocks.download.mockRejectedValue(new Error("offline"));
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        target={{ groupId: "group-1" }}
        artifactId="cal-2"
        name="Trip.ics"
        mimeType="text/calendar"
        size={120}
      />,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Download Trip.ics"]')?.click(),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Trip.ics");
});

it("leaves every other type to the upstream card", async () => {
  await act(async () =>
    root?.render(
      <ArtifactFileCard
        target={{ botId: "bot-1" }}
        artifactId="a"
        name="notes.txt"
        mimeType="text/plain"
        size={3}
      />,
    ),
  );
  expect(container.querySelector('[data-testid="upstream"]')).not.toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
});
