import type { DozoClientEvent } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";

type Client = {
  me(): Promise<{ productEvents?: boolean }>;
  dozoEvents: { track(event: DozoClientEvent): Promise<unknown> };
};

let accepted: Promise<boolean> | undefined;

/**
 * Sends one product event, only to a server that sends them on (`productEvents`). The server is
 * asked once per page load, on the first event; a failed ask is asked again next time. A failed
 * report is measurement lost, never an error shown.
 */
export function sendEvent(client: Client, event: DozoClientEvent): void {
  accepted ??= askServer(client).catch(() => {
    accepted = undefined;
    return false;
  });
  void bestEffort(
    "send a product event",
    accepted.then((on) => (on ? client.dozoEvents.track(event) : undefined)),
  );
}

/** Async, so a client that throws before it sends is a failed ask too, not a crash of the caller. */
async function askServer(client: Client): Promise<boolean> {
  return (await client.me()).productEvents === true;
}

/** Asks the server again on the next event; for tests. */
export function forgetEventServer(): void {
  accepted = undefined;
}
