// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDozoAskQuestions } from "./dozo-use-ask-questions";

it("keeps partial, read-only and in-flight answers from being submitted", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const request = deferred<void>();
  const answer = vi.fn(async () => {});
  const actions = [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ];
  const questions = [
    { text: "First?", actions },
    { text: "Second?", actions },
  ];
  let card!: ReturnType<typeof useDozoAskQuestions>;
  function View({ allowed }: { allowed: boolean }) {
    card = useDozoAskQuestions(
      { kind: "ask", text: "First?", status: "pending", questions },
      allowed,
      answer,
      (error) => {
        throw error;
      },
    );
    return null;
  }
  try {
    act(() => root.render(<View allowed />));
    act(() => card.toggle(0, "a"));
    await act(() => card.send());
    act(() => card.toggle(1, "b"));
    act(() => root.render(<View allowed={false} />));
    act(() => card.toggle(1, "a"));
    await act(() => card.send());
    expect(answer).not.toHaveBeenCalled();
    answer.mockImplementationOnce(() => request.promise);
    act(() => root.render(<View allowed />));
    act(() => {
      void card.send();
    });
    expect(card.sending).toBe(true);
    await act(() => card.send());
    expect(answer).toHaveBeenCalledExactlyOnceWith("First? → A\nSecond? → B");
    await act(async () => request.resolve());
    expect(card.closed).toBe(true);
    expect(card.sending).toBe(false);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
