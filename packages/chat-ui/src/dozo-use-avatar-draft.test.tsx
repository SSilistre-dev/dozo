// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDozoAvatarDraft } from "./dozo-use-avatar-draft";

it("rechecks the originating Space on refusal and sends only eligible trimmed descriptions", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const run = vi.fn();
  const invalidate = vi.fn();
  let draft!: ReturnType<typeof useDozoAvatarDraft>;
  function View({ space, available }: { space: string; available: boolean }) {
    draft = useDozoAvatarDraft(available, [space, "status"], invalidate);
    return null;
  }
  try {
    act(() => root.render(<View space="a" available />));
    act(() => draft.setPrompt("   "));
    draft.submit({ run, pending: false });
    act(() => draft.setPrompt("  a fox  "));
    draft.submit({ run, pending: true });
    expect(run).not.toHaveBeenCalled();
    draft.submit({ run, pending: false });
    const request = draft.saveOptions;
    act(() => root.render(<View space="b" available={false} />));
    draft.submit({ run, pending: false });
    expect(run).toHaveBeenCalledExactlyOnceWith("a fox");
    expect(draft.prompt).toBe("  a fox  ");
    request.onFailed();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(["a", "status"]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
