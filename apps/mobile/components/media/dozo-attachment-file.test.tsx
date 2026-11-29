// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  text: vi.fn(),
  upstream: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("react-native", () => ({
  Pressable: (props: { children?: ReactNode; onPress?: () => void }) =>
    createElement("button", { type: "button", onClick: props.onPress }, props.children),
  Text: (props: { children?: ReactNode }) => createElement("span", null, props.children),
  Alert: { alert: mocks.alert },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (strings: TemplateStringsArray) => strings.join(""),
  }),
}));
vi.mock("../../lib/api/user-error", () => ({ errorText: () => "error" }));
vi.mock("../../lib/artifacts/artifact-open", () => ({
  openMobileArtifact: mocks.open,
  textMobileArtifact: mocks.text,
}));
vi.mock("./attachment-file", () => ({
  AttachmentFile: (props: unknown) => {
    mocks.upstream(props);
    return createElement("i");
  },
}));

import { AttachmentFile } from "./dozo-attachment-file";

const props = (
  mimeType: string,
  overrides: {
    artifactId?: string;
    name?: string;
    target?: { botId: string } | { groupId: string };
  } = {},
) => ({
  attachment: {
    kind: "file" as const,
    artifactId: "a1",
    name: "Hotel.ics",
    mimeType,
    size: 100,
    ...overrides,
  },
  target: overrides.target ?? { botId: "bot-1" },
  color: "#fff",
  secondaryColor: "#999",
  onPreviewFile: vi.fn(),
});

it("shows a calendar file as its event and opens it in the system calendar flow", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.open.mockResolvedValue(undefined);
  mocks.text.mockResolvedValue(
    "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Hotel Aurora\r\nDTSTART;VALUE=DATE:20261201\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
  );
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<AttachmentFile {...props("text/calendar")} />));
  expect(container.textContent).toContain("Hotel.ics");
  expect(container.textContent).toContain("Hotel Aurora");
  expect(mocks.text).toHaveBeenCalledWith({ botId: "bot-1" }, "a1", "text/calendar");
  await act(async () => container.querySelector("button")?.click());
  expect(mocks.open).toHaveBeenCalledWith({ botId: "bot-1" }, "a1", "Hotel.ics", "text/calendar");
  expect(mocks.upstream).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});

it("leaves other files to the upstream row", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<AttachmentFile {...props("text/plain")} />));
  expect(mocks.upstream).toHaveBeenCalled();
  await act(async () => root.unmount());
});

async function render(element: ReturnType<typeof createElement>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(element));
  return { container, unmount: () => act(async () => root.unmount()) };
}

it("says so when the calendar cannot be opened, and still shows the file without its event line", async () => {
  mocks.text.mockRejectedValue(new Error("offline"));
  mocks.open.mockRejectedValue(new Error("offline"));
  const { container, unmount } = await render(
    <AttachmentFile {...props("text/calendar", { target: { groupId: "group-1" } })} />,
  );
  expect(container.textContent).toBe("📅 Hotel.ics");
  expect(mocks.text).toHaveBeenCalledWith({ groupId: "group-1" }, "a1", "text/calendar");
  await act(async () => container.querySelector("button")?.click());
  expect(mocks.alert).toHaveBeenCalledWith("Could not open file", "error");
  await unmount();
});

it("does nothing for a calendar row that has no stored file yet", async () => {
  mocks.open.mockClear();
  const { container, unmount } = await render(
    <AttachmentFile {...props("text/calendar", { artifactId: undefined, name: undefined })} />,
  );
  await act(async () => container.querySelector("button")?.click());
  expect(mocks.open).not.toHaveBeenCalled();
  expect(container.textContent).toContain("File");
  await unmount();
});

it("shows a name without bidirectional controls", async () => {
  mocks.text.mockResolvedValue("");
  const { container, unmount } = await render(
    <AttachmentFile {...props("text/calendar", { name: "Re‮servation.ics" })} />,
  );
  expect(container.textContent).toContain("Reservation.ics");
  await unmount();
});
