// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SubscriptionSignInSteps } from "./models/SubscriptionSignInSteps";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings.join("") }),
}));

it("shows one Connecting label and locks the pasted code and submit button only during exchange", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const submit = vi.fn();
  function show(submittingCode: boolean) {
    act(() =>
      root.render(
        <SubscriptionSignInSteps
          oauth={{
            mode: "auth-url",
            provider: "subscription",
            loginId: "login",
            verificationUri: "https://example.test/authorize",
            expiresInSeconds: 300,
          }}
          setup={undefined}
          startLabel="Sign in"
          starting={false}
          onStart={vi.fn()}
          onRestart={vi.fn()}
          codeCopied={false}
          onCopyCode={vi.fn()}
          pasteCode="pasted-code"
          submittingCode={submittingCode}
          onPasteCodeChange={vi.fn()}
          onSubmitCode={submit}
          onPageOpened={vi.fn()}
        />,
      ),
    );
  }
  try {
    show(true);
    expect(container.querySelector("input")?.disabled).toBe(true);
    expect(container.textContent?.match(/Connecting…/g)).toHaveLength(1);
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Connecting…");
    expect(button?.disabled).toBe(true);
    show(false);
    expect(container.querySelector("input")?.disabled).toBe(false);
    expect(container.textContent).not.toContain("Connecting…");
    act(() => container.querySelector("button")?.click());
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
