import { RELAY_SESSION_PATH, RelaySessionRequestSchema } from "@rakazo/contracts";
import type { RelayChannel, RelayDuplex } from "./dozo-relay-channel.js";
import {
  decodeRelayBytes,
  encodeRelayBytes,
  relayApprovalCode,
  relayAppToken,
  relayVerifier,
} from "./dozo-relay-channel.js";
import { agentRequest, phoneRequest } from "./dozo-relay-host-agent.js";
import { message, relayHttp } from "./dozo-relay-host-http.js";
import type { RelayHostChannel, RelayHostOptions } from "./dozo-relay-host-types.js";
import { HTTP_ATTEMPTS, RELAY_APPROVAL_MS } from "./dozo-relay-host-types.js";
import { abortableDelay } from "./primitives/async.js";
import { createListeners } from "./primitives/listeners.js";
import { retry } from "./primitives/retry.js";

// What one channel's loop keeps about its pairing and the user's approval of the phone, apart from
// the socket (dozo-relay-host-loop.ts).

export class ChannelPairing {
  protected readonly controller = new AbortController();
  private pairingDone = false;
  /** Whether the pairing reached the store: `approve` reads it there. */
  private pairingStored: Promise<boolean> = Promise.resolve(true);

  constructor(
    protected readonly options: RelayHostOptions,
    protected entry: RelayHostChannel,
  ) {
    options.signal.addEventListener("abort", () => this.controller.abort(), { once: true });
  }

  protected get id() {
    return this.entry.channel;
  }

  protected now() {
    return (this.options.now ?? Date.now)();
  }

  /** Takes up an approval given from outside (`approve`), the one change not made by this loop. */
  refresh(stored: RelayHostChannel) {
    const approvedAt = stored.app?.approvedAt;
    if (!approvedAt || !this.entry.app || this.entry.app.approvedAt) return;
    this.entry = { ...this.entry, app: { ...this.entry.app, approvedAt } };
    this.options.onEvent({ event: "approved", channel: this.id });
    this.approvalWaiters.emit();
  }

  private readonly approvalWaiters = createListeners();

  /**
   * Drops a pairing made on this agent that the user did not approve within five minutes: its
   * channel goes too. Only where phones get a sign-in (the key is set), since only there is the
   * user asked; a pairing stored before approvals existed is kept, and still asks before a sign-in.
   */
  protected async approvalExpiry() {
    const { signal } = this.controller;
    if (!this.options.sessionKey) return;
    while (!signal.aborted && !this.entry.app?.approvedAt) {
      const app = this.entry.app;
      if (app && app.approvedAt === undefined) return;
      const left = app ? app.pairedAt + RELAY_APPROVAL_MS - this.now() : 1000;
      if (left <= 0) {
        this.controller.abort();
        try {
          await relayHttp(
            this.options,
            this.entry.relay,
            "DELETE",
            `/v1/channels/${this.id}`,
            this.entry.hostToken,
          );
        } catch (error) {
          // The relay drops a channel nobody uses on its own; the keys go here either way.
          this.options.onEvent({ event: "error", channel: this.id, reason: message(error) });
        }
        await this.options.store.remove(this.id);
        this.options.onEvent({ event: "expired", channel: this.id });
        return;
      }
      await abortableDelay(Math.min(left, 1000), signal);
    }
  }

  /**
   * A phone's request to the local server. Its sign-in request waits for the user's approval on
   * the computer, then goes with the agent's proof; every other request goes as the phone sent it,
   * less the agent's headers.
   */
  protected async forwardPhone(request: Request) {
    const forward = this.options.forward ?? fetch;
    const clean = phoneRequest(request);
    const { sessionKey } = this.options;
    const signIn = clean.method === "POST" && new URL(clean.url).pathname === RELAY_SESSION_PATH;
    if (!sessionKey || !signIn) return forward(clean);
    const body = await clean.text();
    if (!(await this.approved(body))) {
      return Response.json({ reason: "not-approved" }, { status: 403 });
    }
    const signed = await agentRequest(
      new Request(clean, { body }),
      this.id,
      sessionKey,
      this.now(),
    );
    return forward(signed);
  }

  /** Whether the user approved this phone, asking them (an `approval` event) and waiting if not. */
  private async approved(body: string) {
    const app = this.entry.app;
    if (!app) return false;
    if (app.approvedAt) return true;
    // The question goes out once the pairing is stored, so the answer (`approve`) finds it.
    if (!(await this.pairingStored)) return false;
    let platform: string | null = null;
    try {
      const parsed = RelaySessionRequestSchema.safeParse(JSON.parse(body));
      platform = parsed.success ? (parsed.data.platform ?? null) : null;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    const code = await relayApprovalCode(this.options.crypto, decodeRelayBytes(app.pairingKey));
    this.options.onEvent({ event: "approval", channel: this.id, code, platform });
    // Until the user answers, the agent stops, or five minutes pass (a new pairing is dropped by
    // then; an older one just gets no sign-in this time).
    const waited = new AbortController();
    const stop = () => waited.abort();
    this.controller.signal.addEventListener("abort", stop, { once: true });
    const unsubscribe = this.approvalWaiters.subscribe(stop);
    try {
      await abortableDelay(RELAY_APPROVAL_MS, waited.signal);
    } finally {
      unsubscribe();
      this.controller.signal.removeEventListener("abort", stop);
    }
    return Boolean(this.entry.app?.approvedAt);
  }

  /** Ends an offer nobody used: the relay refuses its token by then too. */
  protected async expiry() {
    const { signal } = this.controller;
    while (!signal.aborted && !this.entry.app && this.entry.pairing) {
      const left = this.entry.pairing.expiresAt - this.now();
      if (left <= 0) {
        this.controller.abort();
        await this.options.store
          .remove(this.id)
          .catch((error: unknown) =>
            this.options.onEvent({ event: "error", channel: this.id, reason: message(error) }),
          );
        this.options.onEvent({ event: "expired", channel: this.id });
        return;
      }
      await abortableDelay(Math.min(left, 1000), signal);
    }
  }

  /** Completes pairing once the phone's first record opens: it proves the phone has the session. */
  protected firstRecord(channel: RelayChannel): RelayDuplex {
    let seen = false;
    return {
      send: (data) => channel.send(data),
      close: (reason) => channel.close(reason),
      attach: (receiver) =>
        channel.attach({
          receive: (data) => {
            if (!seen) {
              seen = true;
              void this.completePairing(channel);
            }
            receiver.receive(data);
          },
          closed: (error) => receiver.closed(error),
        }),
    };
  }

  private async completePairing(channel: RelayChannel) {
    if (this.pairingDone || this.entry.app) return channel.close("already paired");
    this.pairingDone = true;
    const appKey = encodeRelayBytes(channel.peerKey);
    this.entry = {
      ...this.entry,
      pairing: null,
      app: {
        key: appKey,
        pairingKey: encodeRelayBytes(channel.pairingKey),
        verifierSet: false,
        pairedAt: this.now(),
        // Waiting for the user: unlike a pairing stored before approvals existed (no field).
        approvedAt: null,
      },
    };
    const stored = this.options.store.put(this.entry);
    // A failed write is reported below; the question then never goes out.
    this.pairingStored = stored.then(
      () => true,
      () => false,
    );
    try {
      await stored;
      await this.setAppVerifier();
      this.options.onEvent({ event: "paired", channel: this.id, appKey });
    } catch (error) {
      // Stored but not on the relay yet: the next connect sets the verifier again.
      this.options.onEvent({ event: "error", channel: this.id, reason: message(error) });
    }
  }

  protected async setAppVerifier() {
    const app = this.entry.app as NonNullable<RelayHostChannel["app"]>;
    const { crypto } = this.options;
    const token = await relayAppToken(crypto, decodeRelayBytes(app.pairingKey));
    const body = { appVerifier: await relayVerifier(crypto, token) };
    await retry(
      () =>
        relayHttp(
          this.options,
          this.entry.relay,
          "PUT",
          `/v1/channels/${this.id}/app`,
          this.entry.hostToken,
          body,
        ),
      { attempts: HTTP_ATTEMPTS, signal: this.controller.signal, random: this.options.random },
    );
    // The current app, not the one read before the relay answered: an approval may have come since.
    const current = this.entry.app ?? app;
    this.entry = { ...this.entry, app: { ...current, verifierSet: true } };
    await this.options.store.put(this.entry);
  }
}
