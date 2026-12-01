// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), download: vi.fn() }));
vi.mock("../lib/pages/artifact-open", () => ({
  fetchArtifactBytes: mocks.fetch,
  downloadArtifact: mocks.download,
  downloadArtifactBytes: vi.fn(),
}));
vi.mock("../lib/query/query", () => ({ useQueryUserId: () => "user-1" }));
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
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.fetch.mockReset().mockResolvedValue(calendar);
  mocks.download.mockReset().mockResolvedValue(undefined);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (props: ComponentProps<typeof ArtifactFileCard>) =>
  act(async () =>
    root?.render(
      <QueryClientProvider client={client}>
        <ArtifactFileCard {...props} />
      </QueryClientProvider>,
    ),
  );
const card = (overrides: Partial<ComponentProps<typeof ArtifactFileCard>> = {}) => ({
  target: { botId: "bot-1" },
  artifactId: "cal-1",
  name: "Hotel.ics",
  mimeType: "text/calendar",
  size: 120,
  ...overrides,
});

it("shows a calendar file as its event and downloads it on tap", async () => {
  await show(card());
  expect(container.textContent).toContain("Hotel.ics");
  await vi.waitFor(() => expect(container.textContent).toContain("Hotel Aurora"));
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

it("reads the file once however often the card is shown again", async () => {
  await show(card());
  await vi.waitFor(() => expect(container.textContent).toContain("Hotel Aurora"));
  await act(async () => root?.render(<div />));
  await show(card());
  await vi.waitFor(() => expect(container.textContent).toContain("Hotel Aurora"));
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("shows a name without bidirectional controls", async () => {
  await show(card({ artifactId: "cal-3", name: "Re\u202Eservation.ics" }));
  expect(container.textContent).toContain("Reservation.ics");
  expect(container.textContent).not.toContain("\u202E");
});

it("keeps the download when the event line cannot be read", async () => {
  mocks.fetch.mockRejectedValue(new Error("unavailable"));
  mocks.download.mockRejectedValue(new Error("offline"));
  await show(card({ target: { groupId: "group-1" }, artifactId: "cal-2", name: "Trip.ics" }));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Download Trip.ics"]')?.click(),
  );
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Trip.ics");
});

it("leaves every other type to the upstream card", async () => {
  await show(card({ artifactId: "a", name: "notes.txt", mimeType: "text/plain", size: 3 }));
  expect(container.querySelector('[data-testid="upstream"]')).not.toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("shows a file still uploading by its name under the loading spinner, never fetched", async () => {
  await show(card({ artifactId: "pending:a1", name: "report.pdf", mimeType: "application/pdf" }));
  expect(container.textContent).toContain("report.pdf");
  expect(container.querySelector('[role="status"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="upstream"]')).toBeNull();
  expect(container.querySelector("button")).toBeNull();
  expect(mocks.fetch).not.toHaveBeenCalled();
});
