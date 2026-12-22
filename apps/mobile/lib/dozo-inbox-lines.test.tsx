// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Layout = (event: { nativeEvent: { layout: { height: number } } }) => void;
const view = vi.hoisted(() => ({
  onLayout: undefined as Layout | undefined,
  style: [] as unknown[],
}));

vi.mock("react-native", () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: (props: { children?: ReactNode; onLayout: Layout; style: unknown[] }) => {
    view.onLayout = props.onLayout;
    view.style = props.style;
    return <div>{props.children}</div>;
  },
}));
vi.mock("./native/native", () => ({ useMobileTokens: () => ({ background: "page" }) }));
// Each line has its own test; here only which are shown, and in what order.
vi.mock("../components/dozo-connection-line", () => ({
  DozoConnectionLine: ({ hidden }: { hidden: boolean }) => (hidden ? null : <p>connection</p>),
}));
vi.mock("../components/dozo-past-due-line", () => ({ DozoPastDueLine: () => <p>past due</p> }));
vi.mock("../components/dozo-announcement-line", () => ({
  DozoAnnouncementLine: () => <p>announcement</p>,
}));

import { DozoInboxLines } from "../components/dozo-inbox-lines";

let container: HTMLDivElement;
let root: Root;
const onHeight = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onHeight.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function lines(state: { hidden?: boolean; loadFailed?: boolean } = {}) {
  await act(async () =>
    root.render(
      <DozoInboxLines
        top={96}
        hidden={state.hidden ?? false}
        loadFailed={state.loadFailed ?? false}
        onHeight={onHeight}
      />,
    ),
  );
  return [...container.querySelectorAll("p")].map((line) => line.textContent);
}

it("shows the lines under the header, over the page colour, the lost connection first", async () => {
  await expect(lines()).resolves.toEqual(["connection", "past due", "announcement"]);
  expect(Object.assign({}, ...view.style)).toMatchObject({
    position: "absolute",
    top: 96,
    backgroundColor: "page",
  });
});

it("leaves the connection line out while the chats' own failure says it", async () => {
  await expect(lines({ loadFailed: true })).resolves.toEqual(["past due", "announcement"]);
});

it("shows none while the bots are reordered, and tells the list how much room they take", async () => {
  await expect(lines({ hidden: true })).resolves.toEqual([]);
  view.onLayout!({ nativeEvent: { layout: { height: 0 } } });
  await lines();
  view.onLayout!({ nativeEvent: { layout: { height: 37 } } });
  expect(onHeight.mock.calls).toEqual([[0], [37]]);
});
