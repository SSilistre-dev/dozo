import { RELAY_MAX_MESSAGE_BYTES, RelayRecordType } from "@rakazo/contracts";
import { concat, nonce, TAG } from "./dozo-relay-channel-bytes.js";
import type {
  RelayAead,
  RelayChannel,
  RelayCrypto,
  RelayDuplex,
  RelayReceiver,
} from "./dozo-relay-channel-types.js";
import { RelayChannelError } from "./dozo-relay-channel-types.js";

// One end of the sealed channel: the handshake's frames, then the counted, sealed records
// (see dozo-relay-channel.ts).

const DATA_HEADER = 9;
const APP_TO_HOST = 1;
const HOST_TO_APP = 2;

export type SessionOptions = {
  crypto: RelayCrypto;
  /** The relay socket of this connection; a new connection needs a new channel. */
  transport: RelayDuplex;
  /** The channel id from the offer: binds the session to it. */
  channel: string;
  /** The pairing offer's key while pairing, the stored pairing key afterwards. */
  psk: Uint8Array;
};

type Established = {
  th2: Uint8Array;
  pairingKey: Uint8Array;
  peerKey: Uint8Array;
  sendKey: Uint8Array;
  receiveKey: Uint8Array;
};

export class Session implements RelayChannel {
  peerKey: Uint8Array = new Uint8Array(0);
  pairingKey: Uint8Array = new Uint8Array(0);
  private readonly sendDirection: number;
  private readonly receiveDirection: number;
  private handshake: ((data: Uint8Array) => void) | null = null;
  private early: Uint8Array[] = [];
  private sealer: { aead: RelayAead; aad: Uint8Array } | null = null;
  private opener: { aead: RelayAead; aad: Uint8Array } | null = null;
  private sent = 0;
  private received = 0;
  private outbound = Promise.resolve();
  private inbound = Promise.resolve();
  private receiver: RelayReceiver | null = null;
  private pending: Uint8Array[] = [];
  private failure: Error | null = null;
  private fail: (error: Error) => void = () => {};

  constructor(
    private readonly options: SessionOptions,
    role: "app" | "host",
  ) {
    this.sendDirection = role === "app" ? APP_TO_HOST : HOST_TO_APP;
    this.receiveDirection = role === "app" ? HOST_TO_APP : APP_TO_HOST;
    options.transport.attach({
      receive: (data) => this.onTransport(data),
      closed: (error) =>
        this.shut(new RelayChannelError(`relay connection closed: ${error.message}`)),
    });
  }

  async start(
    run: (first: () => Promise<Uint8Array>) => Promise<Established>,
  ): Promise<RelayChannel> {
    // The transport may have closed while it was attached, before `fail` existed.
    if (this.failure) throw this.failure;
    const failed = new Promise<never>((_, reject) => {
      this.fail = reject;
    });
    const first = () =>
      Promise.race([
        failed,
        new Promise<Uint8Array>((resolve) => {
          const early = this.early.shift();
          if (early) resolve(early);
          else this.handshake = resolve;
        }),
      ]);
    try {
      const established = await Promise.race([failed, run(first)]);
      const { crypto } = this.options;
      this.sealer = {
        aead: await crypto.aead(established.sendKey),
        aad: concat([this.sendDirection], established.th2),
      };
      this.opener = {
        aead: await crypto.aead(established.receiveKey),
        aad: concat([this.receiveDirection], established.th2),
      };
      this.peerKey = established.peerKey;
      this.pairingKey = established.pairingKey;
      if (this.failure) throw this.failure;
      for (const data of this.early.splice(0)) this.onTransport(data);
      return this;
    } catch (error) {
      this.shut(error as Error);
      throw error;
    }
  }

  sendRaw(data: Uint8Array) {
    this.options.transport.send(data);
  }

  send(plaintext: Uint8Array) {
    const sealer = this.sealer;
    if (!sealer || this.failure) return;
    if (plaintext.length + DATA_HEADER + TAG > RELAY_MAX_MESSAGE_BYTES) {
      throw new RelayChannelError("record too large");
    }
    this.sent += 1;
    const header = new Uint8Array(DATA_HEADER);
    header[0] = RelayRecordType.data;
    new DataView(header.buffer).setBigUint64(1, BigInt(this.sent));
    const sealing = sealer.aead.seal(nonce(this.sent), sealer.aad, plaintext);
    // Sealing runs at once; records leave in counter order.
    this.outbound = this.outbound.then(async () => {
      const sealed = await sealing;
      if (!this.failure) this.options.transport.send(concat(header, sealed));
    });
  }

  close(reason: string) {
    this.shut(new RelayChannelError(reason));
  }

  attach(receiver: RelayReceiver) {
    this.receiver = receiver;
    for (const data of this.pending.splice(0)) receiver.receive(data);
    if (this.failure) receiver.closed(this.failure);
  }

  private onTransport(data: Uint8Array) {
    if (this.failure) return;
    const opener = this.opener;
    if (!opener) {
      const waiting = this.handshake;
      this.handshake = null;
      if (waiting) waiting(data);
      else this.early.push(data);
      return;
    }
    if (data.length > RELAY_MAX_MESSAGE_BYTES)
      return this.shut(new RelayChannelError("record too large"));
    if (data.length < DATA_HEADER + TAG || data[0] !== RelayRecordType.data) {
      return this.shut(new RelayChannelError("malformed record"));
    }
    const counter = Number(new DataView(data.buffer, data.byteOffset).getBigUint64(1));
    if (counter !== this.received + 1)
      return this.shut(new RelayChannelError("record out of order or replayed"));
    this.received = counter;
    const opening = opener.aead
      .open(nonce(counter), opener.aad, data.subarray(DATA_HEADER))
      .catch(() => null);
    // Opening runs at once; messages are delivered in counter order.
    this.inbound = this.inbound.then(async () => {
      const plaintext = await opening;
      if (this.failure) return;
      if (!plaintext) return this.shut(new RelayChannelError("record failed authentication"));
      if (!this.receiver) return void this.pending.push(plaintext);
      try {
        this.receiver.receive(plaintext);
      } catch (error) {
        this.shut(new RelayChannelError(`receiver failed: ${(error as Error).message}`));
      }
    });
  }

  private shut(error: Error) {
    if (this.failure) return;
    this.failure = error;
    this.fail(error);
    this.options.transport.close(error.message);
    this.receiver?.closed(error);
  }
}
