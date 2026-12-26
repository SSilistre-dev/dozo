import { encodeCardSecret } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import { DOZO_CARD_EXPIRED, dozoRefuseExpiredCard } from "./dozo-card-expiry.js";
import { VaultItemRefusedError } from "./vault-access.js";

const card = (expMonth: number, expYear: number) =>
  encodeCardSecret({ number: "4242424242424242", expMonth, expYear, cvc: "123" });
const now = new Date("2026-12-15T12:00:00Z");

describe("dozoRefuseExpiredCard", () => {
  it("saves a card still in date without reading the saved one", async () => {
    const saved = vi.fn();
    await expect(dozoRefuseExpiredCard(card(12, 2026), saved, now)).resolves.toBeUndefined();
    expect(saved).not.toHaveBeenCalled();
  });

  it("refuses a new card whose month has passed", async () => {
    const refused = dozoRefuseExpiredCard(card(1, 2020), null, now);
    await expect(refused).rejects.toBeInstanceOf(VaultItemRefusedError);
    await expect(refused).rejects.toThrow(DOZO_CARD_EXPIRED);
  });

  it("lets a card saved earlier be edited while it keeps its own expiry", async () => {
    await expect(
      dozoRefuseExpiredCard(card(1, 2020), async () => card(1, 2020), now),
    ).resolves.toBeUndefined();
  });

  it("refuses changing a saved card to another expiry that has passed", async () => {
    await expect(
      dozoRefuseExpiredCard(card(1, 2020), async () => card(12, 2026), now),
    ).rejects.toThrow(DOZO_CARD_EXPIRED);
  });

  it("refuses when the saved value cannot be read as a card", async () => {
    await expect(dozoRefuseExpiredCard(card(1, 2020), async () => undefined, now)).rejects.toThrow(
      DOZO_CARD_EXPIRED,
    );
    await expect(dozoRefuseExpiredCard(card(1, 2020), async () => "not json", now)).rejects.toThrow(
      DOZO_CARD_EXPIRED,
    );
  });
});
