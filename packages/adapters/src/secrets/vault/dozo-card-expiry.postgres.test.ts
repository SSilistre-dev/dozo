import { randomUUID } from "node:crypto";
import type { BotSecretDestination } from "@rakazo/contracts";
import { encodeCardSecret } from "@rakazo/contracts";
import {
  asSystem,
  createDb,
  provisionMessagingIdentity,
  runAsSystem,
  runAsTenant,
} from "@rakazo/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { revealBotSecret, storeBotSecret } from "../bot-secrets.js";
import { EncryptedSecretStore } from "../secrets.js";
import { DOZO_CARD_EXPIRED } from "./dozo-card-expiry.js";

// Runs on the branded tree against a migrated database only (dozo/docker/postgres-tests.sh): it
// proves the anchored rule in vault-save.ts calls the check on every card save.
const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;

const destination = (name: string) =>
  ({ name, origin: "", auth: { type: "card" } }) as BotSecretDestination;
const card = (expMonth: number, expYear: number) =>
  encodeCardSecret({ number: "4242424242424242", expMonth, expYear, cvc: "123" });

describePostgres("saving a card whose month has passed (PostgreSQL)", () => {
  const address = `card-expiry-${randomUUID()}@example.test`;
  const secretStore = new EncryptedSecretStore("test-only-encryption-key");
  let db: ReturnType<typeof createDb>;
  let scope: { userId: string; spaceId: string };

  beforeAll(async () => {
    db = createDb(url!);
    scope = await runAsSystem("card expiry fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
  });

  afterEach(() => vi.useRealTimers());

  afterAll(async () => {
    if (scope) {
      const system = asSystem(db.prisma);
      await system.messagingIdentity.deleteMany({ where: { address } });
      await system.organization.deleteMany({ where: { id: scope.spaceId } });
      await system.user.deleteMany({ where: { id: scope.userId } });
    }
    await db?.pool.end();
  });

  const save = (name: string, plaintext: string, title?: string) =>
    runAsTenant(scope, () =>
      storeBotSecret({
        prisma: db.prisma,
        secretStore,
        scope,
        destination: destination(name),
        plaintext,
        ...(title ? { title } : {}),
      }),
    );
  const saved = async (name: string) => {
    const value = await runAsTenant(scope, () =>
      revealBotSecret({ prisma: db.prisma, secretStore, scope, name }),
    );
    if (!value || !("card" in value)) throw new Error(`${name} is not a saved card`);
    return value.card;
  };

  it("refuses a new card that has expired and saves one in date", async () => {
    await expect(save("old-card", card(1, 2020))).rejects.toThrow(DOZO_CARD_EXPIRED);
    await save("new-card", card(12, 2099));
    expect((await saved("new-card")).expYear).toBe(2099);
  });

  it("keeps a card saved before it expired editable, but not moved to another past month", async () => {
    // Saved while it was still in date.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2019-06-15T12:00:00Z") });
    await save("kept-card", card(1, 2020));
    vi.useRealTimers();
    // Read as a bot's use reads it, and edited with its own expiry.
    expect((await saved("kept-card")).expMonth).toBe(1);
    await save("kept-card", card(1, 2020), "Travel");
    await expect(save("kept-card", card(2, 2020))).rejects.toThrow(DOZO_CARD_EXPIRED);
  });
});
