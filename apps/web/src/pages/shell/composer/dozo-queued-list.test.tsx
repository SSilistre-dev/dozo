// @vitest-environment jsdom
import type { DozoQueuedMessage } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { act, cloneElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  queued: vi.fn(),
  sendQueuedNow: vi.fn(),
  removeQueued: vi.fn(),
  editQueued: vi.fn(),
  reorderQueued: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("../../../lib/query/rpc", () => {
  const rpc = { dozoQueue: api };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<typeof Query>()),
  useSpaceQueries: () => ({
    dozoQueue: {
      queued: {
        key: () => ["dozoQueue", "queued"],
        queryOptions: ({ input }: { input: object }) => ({
          queryKey: ["dozoQueue", "queued", input],
          queryFn: () => api.queued(input),
        }),
      },
    },
  }),
}));
vi.mock("../../../lib/dozo-error-text", () => ({
  errorText: () => "failed",
  toastError: api.toastError,
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: ComponentProps<"button"> & Record<string, unknown>) => <button type="button" {...props} />,
  Textarea: (props: ComponentProps<"textarea">) => <textarea {...props} />,
  DropdownMenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ render, children }: { render: ReactElement; children: ReactNode }) =>
    cloneElement(render, {}, children),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onClick,
    disabled,
  }: {
    children: ReactNode;
    onClick: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" data-item disabled={disabled} onClick={onClick}>
      {children}
    </button>
  ),
  DropdownMenuSeparator: () => null,
}));

import type * as Query from "../../../lib/query/query";
import { DozoQueuedList, moved } from "./dozo-queued-list";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const message = (id: string, text = `text ${id}`): DozoQueuedMessage => ({ id, text });

async function render(messages: DozoQueuedMessage[]) {
  api.queued.mockResolvedValue({ messages });
  await act(async () => {
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <DozoQueuedList botId="bot-1" />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(api.queued).toHaveBeenCalledWith({ botId: "bot-1" }));
  if (messages.length) await vi.waitFor(() => expect(rows()).toHaveLength(messages.length));
}
const rows = () => [...container.querySelectorAll("li")];
/** The menu item named `label` in row `row`. */
const item = (row: number, label: string) =>
  [...rows()[row]!.querySelectorAll<HTMLButtonElement>("[data-item]")].find(
    (button) => button.textContent === label,
  );
/** Waits until no change is on its way, so the menus take the next one. */
const settled = () =>
  vi.waitFor(() =>
    expect(container.querySelector('[aria-label="More"]')?.hasAttribute("disabled")).toBe(false),
  );
const click = async (button: HTMLElement | null | undefined) => {
  await act(async () => button?.click());
};

beforeEach(() => {
  vi.clearAllMocks();
  api.sendQueuedNow.mockResolvedValue({ sent: true });
  api.removeQueued.mockResolvedValue({ removed: true });
  api.editQueued.mockResolvedValue({ id: "q-1" });
  api.reorderQueued.mockResolvedValue({ reordered: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("moves one id a step and leaves the ends alone", () => {
  expect(moved(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
  expect(moved(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
  expect(moved(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  expect(moved(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  expect(moved(["a"], -1, 1)).toEqual(["a"]);
});

it("shows nothing while nothing is queued", async () => {
  await render([]);
  expect(container.innerHTML).toBe("");
});

it("lists queued messages in send order", async () => {
  await render([message("q-1", "first"), message("q-2", "second")]);
  expect(rows().map((row) => row.querySelector("span")?.textContent)).toEqual(["first", "second"]);
  expect(item(0, "Move up")?.disabled).toBe(true);
  expect(item(1, "Move down")?.disabled).toBe(true);
});

it("offers no moves for a single message", async () => {
  await render([message("q-1")]);
  expect(item(0, "Move up")).toBeUndefined();
});

it("sends now, removes and moves through the server", async () => {
  await render([message("q-1"), message("q-2")]);
  await click(item(1, "Send now"));
  expect(api.sendQueuedNow).toHaveBeenCalledWith({ id: "q-2" });
  await settled();
  await click(item(0, "Remove"));
  expect(api.removeQueued).toHaveBeenCalledWith({ id: "q-1" });
  await settled();
  await click(item(1, "Move up"));
  expect(api.reorderQueued).toHaveBeenCalledWith({ botId: "bot-1", ids: ["q-2", "q-1"] });
  await settled();
  await click(item(0, "Move down"));
  expect(api.reorderQueued).toHaveBeenCalledTimes(2);
});

it("edits a message in place and saves the trimmed text", async () => {
  await render([message("q-1", "old")]);
  await click(item(0, "Edit"));
  const field = container.querySelector("textarea")!;
  expect(field.value).toBe("old");
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(field, "  new  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container.querySelector("form")!.requestSubmit());
  await vi.waitFor(() => expect(api.editQueued).toHaveBeenCalledWith({ id: "q-1", text: "new" }));
  await vi.waitFor(() => expect(container.querySelector("textarea")).toBeNull());
});

it("leaves editing on Cancel or Escape without saving", async () => {
  await render([message("q-1", "old")]);
  await click(item(0, "Edit"));
  await click(
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Cancel"),
  );
  expect(container.querySelector("textarea")).toBeNull();
  await click(item(0, "Edit"));
  await act(async () => {
    container
      .querySelector("textarea")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(container.querySelector("textarea")).toBeNull();
  expect(api.editQueued).not.toHaveBeenCalled();
});

it("does not save an emptied message", async () => {
  await render([message("q-1", "old")]);
  await click(item(0, "Edit"));
  const field = container.querySelector("textarea")!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setValue.call(field, "   ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => container.querySelector("form")!.requestSubmit());
  expect(api.editQueued).not.toHaveBeenCalled();
});

it("says why a change failed", async () => {
  api.removeQueued.mockRejectedValue(new Error("gone"));
  await render([message("q-1")]);
  await click(item(0, "Remove"));
  await vi.waitFor(() => expect(api.toastError).toHaveBeenCalledWith("failed"));
});
