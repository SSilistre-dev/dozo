import type { RelayKeyPair } from "./dozo-relay-channel.js";
import { message } from "./dozo-relay-host-http.js";
import { ChannelLoop } from "./dozo-relay-host-loop.js";
import type { RelayHostOptions } from "./dozo-relay-host-types.js";
import { abortableDelay } from "./primitives/async.js";

export { phoneRequest, relayAgentProof, revokePhoneSession } from "./dozo-relay-host-agent.js";
export {
  approveRelayChannel,
  listRelayChannels,
  pairRelayHost,
  revokeRelayChannel,
} from "./dozo-relay-host-channels.js";
export type {
  RelayConnect,
  RelayHostChannel,
  RelayHostEvent,
  RelayHostOptions,
  RelayHostStore,
} from "./dozo-relay-host-types.js";
export { RELAY_APPROVAL_MS, RelayHostError, RelayHttpError } from "./dozo-relay-host-types.js";

/**
 * The computer's end of the relay: makes pairing offers, keeps one relay socket per channel and
 * forwards each sealed request to the user's loopback server. Storage, sockets and HTTP are passed
 * in, so the same code runs wherever the host agent runs. Pairing: `dozo/relay/PROTOCOL.md`.
 */

/** Stays connected for every stored channel, following the store, until the signal aborts. */
export async function runRelayHost(options: RelayHostOptions) {
  const { signal } = options;
  if (signal.aborted) return;
  const loops = new Map<string, ChannelLoop>();
  let hostKey: RelayKeyPair | null = null;
  let syncing = Promise.resolve();

  const sync = () => {
    syncing = syncing.then(async () => {
      if (signal.aborted) return;
      try {
        hostKey ??= await options.store.hostKey(() => options.crypto.generateKeyPair());
        const entries = await options.store.list();
        const ids = new Set(entries.map((entry) => entry.channel));
        for (const [id, loop] of loops) {
          if (!ids.has(id)) {
            loop.stop();
            loops.delete(id);
          }
        }
        // A channel's file changes through its own loop after it starts (pair adds files, revoke
        // removes them), so a running loop keeps its own copy; the one outside change it takes up
        // is the user's approval (`approve`).
        for (const entry of entries) {
          loops.get(entry.channel)?.refresh(entry);
          if (!loops.has(entry.channel)) {
            const started = new ChannelLoop(options, hostKey, entry, () => {
              if (loops.get(entry.channel) === started) loops.delete(entry.channel);
            });
            loops.set(entry.channel, started);
            started.start();
          }
        }
      } catch (error) {
        options.onEvent({ event: "error", reason: message(error) });
        await abortableDelay(1000, signal);
        sync();
      }
    });
  };

  const unwatch = options.store.watch?.(sync);
  sync();
  await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
  unwatch?.();
  await syncing;
  await Promise.all([...loops.values()].map((loop) => loop.stop()));
}
