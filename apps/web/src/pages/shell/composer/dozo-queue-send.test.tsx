// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@rakazo/ui-web", () => ({
  Button: ({
    variant: _v,
    size: _s,
    ...props
  }: ComponentProps<"button"> & Record<string, unknown>) => <button type="button" {...props} />,
}));
vi.mock("../../../components/IconTooltip", () => ({
  IconTooltip: ({ children }: { children: ReactNode }) => children,
}));
// Upstream's actions, reduced to the buttons that take Send's place once a draft goes.
vi.mock("./composer-parts", () => ({
  ComposerActions: (props: ComponentProps<typeof ComposerActions>) => (
    <div>
      {props.modelPicker}
      <button type="button" data-call onClick={props.voiceCall?.open} />
      <button type="button" data-talk onClick={props.talk.startHandsFree} />
      <button type="button" data-stop onClick={props.onStop} />
    </div>
  ),
}));

import { ComposerActions, DozoQueueSend } from "./dozo-queue-send";

let root: ReturnType<typeof createRoot> | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function render(queue: ((send: () => void) => void) | null = null) {
  const calls = { open: vi.fn(), talk: vi.fn(), stop: vi.fn(), send: vi.fn() };
  const element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
  act(() =>
    root?.render(
      <DozoQueueSend.Provider value={queue}>
        <ComposerActions
          {...({} as ComponentProps<typeof ComposerActions>)}
          running
          voiceCall={{ open: calls.open, ready: false, active: false }}
          talk={
            { startHandsFree: calls.talk as () => void } as ComponentProps<
              typeof ComposerActions
            >["talk"]
          }
          onStop={calls.stop}
          onSend={calls.send}
        />
      </DozoQueueSend.Provider>,
    ),
  );
  const click = (name: string, detail: number) =>
    act(() => {
      element
        .querySelector(`[data-${name}]`)
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    });
  return { calls, click, element };
}

it("ignores the second click of a double click on Send that lands on the button in its place", () => {
  const { calls, click } = render();
  for (const name of ["call", "talk", "stop"]) click(name, 2);
  expect(calls.open).not.toHaveBeenCalled();
  expect(calls.talk).not.toHaveBeenCalled();
  expect(calls.stop).not.toHaveBeenCalled();
});

it("still answers a click, a tap and a key press (detail 0)", () => {
  const { calls, click } = render();
  for (const name of ["call", "talk", "stop"]) {
    click(name, 1);
    click(name, 0);
  }
  expect(calls.open).toHaveBeenCalledTimes(2);
  expect(calls.talk).toHaveBeenCalledTimes(2);
  expect(calls.stop).toHaveBeenCalledTimes(2);
});

it("guards the buttons where Queue shows too", () => {
  const queue = vi.fn();
  const { calls, click, element } = render(queue);
  click("stop", 2);
  expect(calls.stop).not.toHaveBeenCalled();
  act(() => element.querySelector<HTMLButtonElement>('[aria-label="Queue"]')?.click());
  expect(queue).toHaveBeenCalledWith(calls.send);
});
