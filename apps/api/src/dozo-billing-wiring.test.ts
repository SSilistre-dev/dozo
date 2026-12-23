import { expect, it, vi } from "vitest";
import { dozoBillingMails } from "./dozo-billing-wiring.js";

const mails = (queued: boolean) => {
  const order: string[] = [];
  const openPool = vi.fn(() => ({ end: async () => void order.push("pool closed") }));
  class Queue {
    async stop() {
      order.push("queue stopped");
    }
  }
  const parts = {
    env: { databaseUrl: "postgres://db.example.test/app", webOrigin: "https://app.example.test" },
    prisma: {} as never,
    email: { send: vi.fn() } as never,
    queued,
  };
  return { order, openPool, billing: dozoBillingMails(parts, { openPool, Queue } as never) };
};

it("gives the mail jobs a pool of their own and closes it after their queue stops", async () => {
  const { order, openPool, billing } = mails(true);
  await billing.stop();
  expect(openPool).toHaveBeenCalledWith(
    "postgres://db.example.test/app",
    expect.objectContaining({ applicationName: "dozo-jobs" }),
  );
  expect(order).toEqual(["queue stopped", "pool closed"]);
});

it("opens no pool when jobs stay in memory", async () => {
  const { order, openPool, billing } = mails(false);
  await billing.stop();
  expect(openPool).not.toHaveBeenCalled();
  expect(order).toEqual([]);
});
