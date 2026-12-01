import { expect, it, vi } from "vitest";

const { loaded, stage } = vi.hoisted(() => {
  const loaded: string[] = [];
  return {
    loaded,
    stage: (name: string) => {
      loaded.push(name);
      return {};
    },
  };
});
vi.mock("./dozo-entry-framework", () => stage("framework"));
vi.mock("./zod-config", () => stage("zod settings"));
vi.mock("./monitoring-bootstrap", () => stage("error reporting"));
vi.mock("./lib/dozo-boot", () => stage("boot reads"));
vi.mock("./main", () => stage("app"));

it("loads the startup code in main.tsx's order, the app last", async () => {
  await import("./dozo-entry");
  await vi.waitFor(() => expect(loaded).toHaveLength(5));
  expect(loaded).toEqual(["framework", "zod settings", "error reporting", "boot reads", "app"]);
});
