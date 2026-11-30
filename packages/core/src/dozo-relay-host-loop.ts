import type { RelayDuplex, RelayKeyPair } from "./dozo-relay-channel.js";
import { acceptHostChannel, decodeRelayBytes } from "./dozo-relay-channel.js";
import { revokePhoneSession } from "./dozo-relay-host-agent.js";
import { message } from "./dozo-relay-host-http.js";
import { ChannelPairing } from "./dozo-relay-host-pairing.js";
import type { RelayHostChannel, RelayHostOptions } from "./dozo-relay-host-types.js";
import { RelayHttpError } from "./dozo-relay-host-types.js";
import { serveRelay } from "./dozo-relay-mux.js";
import type { RelaySocketClosedError, RelayWebSocket } from "./dozo-relay-ws.js";
import { wsDuplex } from "./dozo-relay-ws.js";
import { abortableDelay } from "./primitives/async.js";
import { retry } from "./primitives/retry.js";
import { reconnectDelayMs } from "./primitives/retry-policy.js";

// One stored channel's life on the computer: its relay socket, reconnects and the sessions on it
// (dozo-relay-host.ts).

/** Thrown when the relay no longer knows the channel: its keys are useless now. */
class ChannelGone extends Error {}
/** A socket that was open closed; the next connect starts its backoff again. */
class ConnectionLost extends Error {}

export class ChannelLoop extends ChannelPairing {
  private done: Promise<void> = Promise.resolve();

  constructor(
    options: RelayHostOptions,
    private readonly hostKey: RelayKeyPair,
    entry: RelayHostChannel,
    private readonly onEnd: () => void,
  ) {
    super(options, entry);
  }

  start() {
    this.done = Promise.all([this.connectLoop(), this.expiry(), this.approvalExpiry()]).then(() =>
      this.onEnd(),
    );
  }

  stop() {
    this.controller.abort();
    return this.done;
  }

  private async connectLoop() {
    const { signal } = this.controller;
    while (!signal.aborted) {
      try {
        await retry(() => this.connectOnce(), {
          attempts: Number.POSITIVE_INFINITY,
          signal,
          random: this.options.random,
          retryable: (error) =>
            !signal.aborted &&
            !(error instanceof ChannelGone) &&
            !(error instanceof ConnectionLost),
          onRetry: (error, _attempt, retryInMs) => this.disconnected(error, retryInMs),
        });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ChannelGone) {
          await this.options.store.remove(this.id);
          // The phone was removed: its sign-in on the local server goes with it.
          const { sessionKey, origin } = this.options;
          if (
            sessionKey &&
            !(await revokePhoneSession({
              origin,
              sessionKey,
              channel: this.id,
              fetch: this.options.fetch,
            }))
          ) {
            this.options.onEvent({
              event: "error",
              channel: this.id,
              reason: "the phone's sign-in could not be ended",
            });
          }
          this.options.onEvent({ event: "revoked", channel: this.id });
          return;
        }
        // The socket had been open: spread the reconnects of every host a relay restart cut off.
        const retryInMs = reconnectDelayMs(error, this.options.random);
        this.disconnected(error, retryInMs);
        await abortableDelay(retryInMs, signal);
      }
    }
  }

  private disconnected(error: unknown, retryInMs: number) {
    this.options.onEvent({
      event: "disconnected",
      channel: this.id,
      reason: message(error),
      retryInMs,
    });
  }

  /** One socket's life: resolves when stopped, rejects when it could not open or closed. */
  private async connectOnce() {
    const { signal } = this.controller;
    if (this.entry.app && !this.entry.app.verifierSet) await this.setAppVerifier();
    let socket: RelayWebSocket;
    try {
      socket = await this.options.connect(
        `${this.entry.relay.replace(/^http/, "ws")}/v1/channels/${this.id}/host`,
        this.entry.hostToken,
        signal,
      );
    } catch (error) {
      if (error instanceof RelayHttpError && error.status === 404) throw new ChannelGone();
      throw error;
    }
    this.options.onEvent({ event: "connected", channel: this.id });
    await new Promise<void>((resolve, reject) => {
      const relay = wsDuplex(socket, {
        role: "host",
        onSession: (session) => this.accept(session, () => relay.close("session failed")),
        onPeer: (present) => this.options.onEvent({ event: "peer", channel: this.id, present }),
        onClose: (error: RelaySocketClosedError) => {
          signal.removeEventListener("abort", stop);
          if (signal.aborted) resolve();
          else reject(new ConnectionLost(error.message));
        },
      });
      const stop = () => relay.close("stopping");
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
  }

  /**
   * Answers one session. When an established session fails on this end (a record out of order,
   * replayed or failing its tag), the phone's own end of it is still open and would wait on it:
   * `cut` closes the socket, so the relay tells the phone this end left and it starts a new one.
   */
  private accept(raw: RelayDuplex, cut: () => void) {
    let established = false;
    let ended = false;
    const session: RelayDuplex = {
      send: (data) => raw.send(data),
      close: (reason) => {
        // Read before closing: closing the session ends it, which would look like the relay's end.
        const failedHere = established && !ended;
        raw.close(reason);
        if (failedHere) cut();
      },
      attach: (receiver) =>
        raw.attach({
          receive: (data) => receiver.receive(data),
          closed: (error) => {
            ended = true;
            receiver.closed(error);
          },
        }),
    };
    const { app, pairing } = this.entry;
    if (!app && pairing && pairing.expiresAt <= this.now()) {
      session.close("pairing offer expired");
      this.options.onEvent({ event: "refused", channel: this.id, reason: "pairing offer expired" });
      return;
    }
    const psk = app?.pairingKey ?? pairing?.psk;
    if (!psk) return session.close("not paired");
    acceptHostChannel({
      crypto: this.options.crypto,
      transport: session,
      channel: this.id,
      psk: decodeRelayBytes(psk),
      hostKey: this.hostKey,
      appKey: app ? decodeRelayBytes(app.key) : null,
    }).then(
      (channel) => {
        established = true;
        const transport = app ? channel : this.firstRecord(channel);
        serveRelay(transport, {
          origin: this.options.origin,
          forward: (request) => this.forwardPhone(request),
        });
      },
      (error: unknown) =>
        this.options.onEvent({ event: "refused", channel: this.id, reason: message(error) }),
    );
  }
}
