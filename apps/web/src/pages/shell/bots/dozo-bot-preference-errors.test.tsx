// @vitest-environment jsdom
import { ORPCError } from "@orpc/client";
import type { Bot } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { BotSettings } from "./bot-panel";

it("keeps a refused preference beside its control and clears it on retry or a roster change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const save = vi.fn(async () => undefined);
  const refusal = new ORPCError("FORBIDDEN", { message: "Only the space owner can do that" });
  const bot = {
    id: "bot",
    name: "Luna",
    spaceId: "space",
    color: "ink",
    instructions: "",
    description: "",
    conversationMode: "shared",
    spaceShared: false,
    canChangeConversationMode: true,
    dozoShowConversationMode: true,
    canEdit: true,
    computerMode: "team",
    replyMode: "chat",
    fleetManagement: true,
  } as Bot;
  const render = async (overrides: Partial<Bot> = {}) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <BotSettings
              bot={{ ...bot, ...overrides }}
              onSave={save}
              onClear={vi.fn()}
              onExport={async () => {}}
            />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await act(() => vi.dynamicImportSettled());
  };
  const click = async (selector: string) =>
    act(async () => document.querySelector<HTMLElement>(selector)!.click());
  const chat = 'button[id$="-conversations"]';
  const makePrivate = async () => {
    await click(chat);
    await click('[role="listbox"] [role="option"]:last-child');
    await click('[data-slot="alert-dialog-action"]');
  };
  const error = () => host.querySelector('[role="alert"]');
  function check(control: string) {
    const field = host.querySelector(control)!.closest('[role="group"]')!;
    const alert = error();
    expect(alert?.textContent).toBe(refusal.message);
    expect(field.nextElementSibling).toBe(alert);
    const target = field.querySelector('[role="switch"]') ?? field;
    expect(target.getAttribute("aria-describedby")).toBe(alert?.id);
    expect(host.textContent?.split(refusal.message)).toHaveLength(2);
  }
  try {
    await render();
    await click('[data-testid="bot-settings-advanced"] button');
    save.mockRejectedValueOnce(refusal);
    await makePrivate();
    expect(save).toHaveBeenLastCalledWith({ conversationMode: "private" });
    check(chat);
    await makePrivate();
    expect(error()).toBeNull();
    await render({ conversationMode: "private", canBePrimary: true });
    save.mockRejectedValueOnce(refusal);
    await click('label[for$="-primary"]');
    check('label[for$="-primary"]');
    await render({ conversationMode: "private", canBePrimary: true, isPrimary: true });
    expect(error()).toBeNull();
    save.mockRejectedValueOnce(refusal);
    await click('label[for$="-proactivity"]');
    check('label[for$="-proactivity"]');
    await render({
      conversationMode: "private",
      canBePrimary: true,
      isPrimary: true,
      proactiveEnabled: true,
    });
    expect(error()).toBeNull();
    save.mockRejectedValueOnce(refusal);
    await click('label[for$="-proactivity"]');
    expect(save).toHaveBeenLastCalledWith({ proactiveEnabled: false });
    check('label[for$="-proactivity"]');
    save.mockRejectedValueOnce(refusal);
    await click('label[for$="-primary"]');
    expect(save).toHaveBeenLastCalledWith({ isPrimary: false });
    check('label[for$="-primary"]');
    save.mockRejectedValueOnce(refusal);
    await click('label[for$="-brief-updates"]');
    expect(error()).toBeNull();
    expect(host.textContent?.split(refusal.message)).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
