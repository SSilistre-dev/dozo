// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@rakazo/ui-web", () => ({
  BotAvatarActivityProvider: ({ source, children }: { source: unknown; children: ReactNode }) => (
    <section data-store={String(source === store)}>{children}</section>
  ),
}));
const store = vi.hoisted(() => ({ name: "avatar activity" }));
vi.mock("./lib/bots/logo-avatar-activity", () => ({ webLogoAvatarActivity: store }));
vi.mock("./App", () => ({ App: () => <p>app</p> }));

import FullApp from "./dozo-full-app";

it("draws the app inside the avatar activity store the signed-in app reads", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<FullApp />));
  expect(container.innerHTML).toBe('<section data-store="true"><p>app</p></section>');
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
