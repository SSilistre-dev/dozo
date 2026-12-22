// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { ActionApprovalRule, DozoCommandRule } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Several rules changed at once (dozo/brand/brand.json). Runs on the staged tree.

const api = vi.hoisted(() => ({
  set: vi.fn(),
  remove: vi.fn(),
  update: vi.fn(),
  removeCommand: vi.fn(),
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }));
vi.mock("@rakazo/ui-web", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast,
}));
vi.mock("../lib/query/rpc", () => {
  const rpc = {
    approvalRules: { set: api.set, remove: api.remove },
    dozoCommandRules: { update: api.update, remove: api.removeCommand },
  };
  return { rpc, rpcForSpace: () => rpc, createSpaceRpc: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../lib/query/query", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSpaceQueries: () => ({
    approvalRules: { list: { key: () => ["approval-rules"] } },
    dozoCommandRules: { list: { key: () => ["command-rules"] } },
  }),
}));

import { DozoBulkApprovalRules, DozoBulkCommandRules } from "./dozo-bulk-rules";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of [...Object.values(api), toast, toast.success, toast.error]) mock.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const rules: ActionApprovalRule[] = [
  { id: "r1", effect: "require_approval", matchKind: "site", matchValue: "example.com" },
  { id: "r2", effect: "deny", matchKind: "site", matchValue: "example.org" },
  { id: "r3", effect: "always_allow", matchKind: "category", matchValue: "send" },
] as ActionApprovalRule[];

const commands = [
  { id: "c1", botId: "b", botName: "Chef", words: ["ls"], cwd: "", effect: "allow" },
  { id: "c2", botId: "b", botName: "Chef", words: ["git", "status"], cwd: "", effect: "block" },
] as DozoCommandRule[];

async function render(node: ReactNode) {
  const client = new QueryClient();
  await act(async () =>
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>),
  );
}

const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string) => buttons().find((node) => node.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());

it("shows Select beside the picker only once there are two rules", async () => {
  await render(
    <DozoBulkApprovalRules scope="account" rules={rules.slice(0, 1)}>
      <span>picker</span>
    </DozoBulkApprovalRules>,
  );
  expect(container.textContent).toBe("picker");
  await render(<DozoBulkCommandRules rules={commands.slice(0, 1)} />);
  expect(container.textContent).toBe("");
});

it("sets every chosen rule that takes the effect, each with its own save", async () => {
  api.set.mockImplementation(async (input: object) => input);
  await render(
    <DozoBulkApprovalRules scope="space" rules={rules}>
      <span>picker</span>
    </DozoBulkApprovalRules>,
  );
  await click("Select");
  expect(document.body.textContent).toContain("example.org");
  await click("Block");
  // example.org is already blocked, and a category rule takes no effect from here.
  await vi.waitFor(() => expect(toast).toHaveBeenCalledWith("2 done, 1 didn't offer this"));
  expect(api.set.mock.calls).toEqual([
    [{ scope: "space", effect: "deny", matchKind: "site", matchValue: "example.com" }],
  ]);
});

it("removes every chosen rule", async () => {
  api.remove.mockResolvedValue({ ok: true });
  await render(
    <DozoBulkApprovalRules scope="account" rules={rules}>
      <span>picker</span>
    </DozoBulkApprovalRules>,
  );
  await click("Select");
  await click("Remove");
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalledWith("Done"));
  expect(api.remove.mock.calls.map(([input]) => input)).toEqual([
    { scope: "account", id: "r1" },
    { scope: "account", id: "r2" },
    { scope: "account", id: "r3" },
  ]);
});

it("allows, blocks or removes several commands", async () => {
  api.update.mockResolvedValue({ ok: true });
  api.removeCommand.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true });
  await render(<DozoBulkCommandRules rules={commands} />);
  await click("Select");
  expect(document.body.textContent).toContain("git status");
  await click("Allow");
  await vi.waitFor(() => expect(toast.success).toHaveBeenCalled());
  expect(api.update.mock.calls.map(([input]) => input)).toEqual([
    { id: "c1", effect: "allow" },
    { id: "c2", effect: "allow" },
  ]);
  await click("Select");
  await click("Remove");
  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith("1 done, 1 could not be changed"),
  );
});

it("does not offer Allow on commands while permanent approvals are off", async () => {
  await render(
    <DozoBulkCommandRules rules={commands.map((rule) => ({ ...rule, canAllow: false }))} />,
  );
  await click("Select");
  expect(button("Block")).toBeDefined();
  expect(button("Remove")).toBeDefined();
  expect(button("Allow")).toBeUndefined();
});
