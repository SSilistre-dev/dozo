// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { Routine } from "@rakazo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot as createRoot } from "../../lib/query/query-root.test-support";
import { draftStateFromRoutine } from "../../lib/routines/routine-draft";
import { RoutineEditor } from "./RoutineEditor";

// Runs on the branded tree, where an anchored rule puts the reason beside Save.

vi.mock("./routine-editor/model-settings", () => ({ RoutineModelSettings: () => null }));
vi.mock("./RoutineRunHistory", () => ({ RoutineRunHistory: () => null }));
vi.mock("./routine-editor/dozo-routine-chat", () => ({ DozoRoutineChat: () => null }));
vi.mock("../../lib/query/rpc", () => {
  const rpc = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn(async () => null) }) });
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});

const routine = (crons: string[]) =>
  ({
    id: "routine-1",
    botId: "bot-1",
    name: "Daily",
    prompt: "Summarize",
    crons,
    timezone: "UTC",
    active: false,
    notify: true,
    inChat: false,
    webhookEnabled: false,
    githubEnabled: false,
    messageProvider: null,
    emailSenders: null,
    eventFilters: {},
    modelProvider: null,
    modelId: null,
    thinkingLevel: null,
    watch: null,
    watchState: null,
    lastRunAt: null,
    nextRunAt: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    editable: true,
  }) as unknown as Routine;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(editing: Routine) {
  const noop = () => {};
  const done = async () => {};
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <RoutineEditor
          bot={{ id: "bot-1", name: "Bot" }}
          draft={draftStateFromRoutine(editing)}
          onChange={noop}
          editing={editing}
          timezone="UTC"
          webhook={{ path: "/hook", secret: null, configured: false }}
          githubPath="/github"
          messageProviders={[]}
          saving={false}
          running={false}
          error={null}
          onBack={noop}
          onClose={noop}
          onSave={noop}
          onSetActive={noop}
          onCopy={noop}
          onTestRun={noop}
          onDelete={noop}
          onEnsureWebhook={done}
          onRotateWebhook={done}
          onRevealWebhook={done}
          onHideWebhook={noop}
        />
      </I18nProvider>,
    ),
  );
}

const save = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Save") as HTMLButtonElement;
const reason = () => {
  const id = save().getAttribute("aria-describedby");
  return id ? (document.getElementById(id)?.textContent ?? null) : null;
};

it("says beside a disabled Save that a trigger is needed", async () => {
  await render(routine([]));
  expect(save().disabled).toBe(true);
  expect(reason()).toBe("Choose a trigger");
  expect(host.textContent).toContain("Choose a trigger");
});

it("says nothing once the routine has a trigger", async () => {
  await render(routine(["0 9 * * *"]));
  expect(save().disabled).toBe(false);
  expect(reason()).toBeNull();
  expect(host.textContent).not.toContain("Choose a trigger");
});
