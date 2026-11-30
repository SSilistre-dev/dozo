/** The phone's end of the multiplexer: a `fetch` over the relay channel. */

import type { RelayRequestHead } from "@rakazo/contracts";
import {
  RELAY_MAX_FRAME_PAYLOAD,
  RELAY_MAX_STREAMS,
  RelayFrameType,
  RelayResponseHeadSchema,
} from "@rakazo/contracts";
import type { RelayDuplex } from "./dozo-relay-channel.js";
import { Mux } from "./dozo-relay-mux-base.js";
import type { Frame, Stream } from "./dozo-relay-mux-stream.js";
import {
  abortReason,
  Credit,
  encodeRelayFrame,
  parseJson,
  RelayMuxError,
} from "./dozo-relay-mux-stream.js";

/** The origin the client's `Request`s are built on; only the path and query cross the channel. */
const CLIENT_BASE = "http://relay.invalid";
const NULL_BODY_STATUSES = /* @__PURE__ */ new Set([204, 205, 304]);

export type RelayClient = {
  /** Works like `fetch`: only the path and query of `input` are sent; the response body streams. */
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
  close(reason?: string): void;
  /** The session under the client ended: no request can start on it any more. */
  readonly failed: boolean;
};

/**
 * The `Request` and `Response` the client builds on. Both must carry stream bodies; React Native's
 * own do not, so the phone passes its own.
 */
export type RelayWebTypes = { Request: typeof Request; Response: typeof Response };

/** The phone's end of the multiplexer. */
export function relayClient(duplex: RelayDuplex, web?: RelayWebTypes): RelayClient {
  const client = new ClientMux(duplex, web ?? { Request, Response });
  return {
    fetch: (input, init) => client.fetch(input, init),
    close: (reason) => client.close(reason),
    get failed() {
      return client.failed;
    },
  };
}

class ClientMux extends Mux {
  constructor(
    duplex: RelayDuplex,
    private readonly web: RelayWebTypes,
  ) {
    super(duplex);
  }

  get failed() {
    return this.failure !== null;
  }

  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { resolve: (response: Response) => void; method: string }
  >();

  async fetch(input: string | URL, init?: RequestInit): Promise<Response> {
    const target = new URL(input, CLIENT_BASE);
    const path = target.pathname + target.search;
    // Request normalizes every body type to a stream and fills in its content type.
    const request = new this.web.Request(CLIENT_BASE + path, {
      ...init,
      duplex: "half",
    } as RequestInit);
    request.signal.throwIfAborted();
    if (this.failure) throw this.failure;
    if (this.streams.size >= RELAY_MAX_STREAMS) throw new RelayMuxError("too many open requests");
    const head: RelayRequestHead = {
      method: request.method,
      path,
      headers: [...request.headers],
      body: Boolean(request.body),
    };
    const payload = new TextEncoder().encode(JSON.stringify(head));
    if (payload.length > RELAY_MAX_FRAME_PAYLOAD) throw new RelayMuxError("request head too large");

    const id = this.nextId++;
    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => stream.finish(abortReason(request.signal), true);
      const stream: Stream = {
        credit: new Credit(),
        inbox: null,
        reader: null,
        limit: Number.POSITIVE_INFINITY,
        // The stream is done once the response body ends; the request body needs no more credit.
        ended: () =>
          stream.finish(stream.inbox ? null : new RelayMuxError("ended before a response"), true),
        finish: (error, notify) => {
          if (!this.release(id, stream)) return;
          this.waiting.delete(id);
          request.signal.removeEventListener("abort", onAbort);
          stream.credit.fail(error ?? new RelayMuxError("stream ended"));
          void stream.reader?.cancel().catch(() => undefined);
          if (error) {
            if (notify) this.cancel(id, error.message);
            stream.inbox?.fail(error);
            reject(error);
          }
        },
      };
      this.streams.set(id, stream);
      this.waiting.set(id, { resolve, method: request.method });
      request.signal.addEventListener("abort", onAbort);
      this.write(encodeRelayFrame(RelayFrameType.request, id, payload));
      if (request.body) void this.pump(id, stream, request.body, () => undefined);
      else this.write(encodeRelayFrame(RelayFrameType.end, id));
    });
  }

  protected onOpen(frame: Frame) {
    this.close(`unexpected request frame on stream ${frame.stream}`);
  }

  protected onHead(stream: Stream, frame: Frame) {
    const waiting = this.waiting.get(frame.stream);
    const head = parseJson(RelayResponseHeadSchema, frame.payload);
    if (!waiting || !head) return stream.finish(new RelayMuxError("bad response head"), true);
    const inbox = this.inbox(frame.stream, stream);
    const nullBody = NULL_BODY_STATUSES.has(head.status) || waiting.method === "HEAD";
    let response: Response;
    try {
      response = new this.web.Response(nullBody ? null : inbox.body, {
        status: head.status,
        statusText: head.statusText,
        headers: head.headers,
      });
    } catch {
      return stream.finish(new RelayMuxError("bad response head"), true);
    }
    this.waiting.delete(frame.stream);
    stream.inbox = inbox;
    waiting.resolve(response);
  }
}
