/** The computer's end of the multiplexer: forwards each relayed request to a loopback server. */

import type { RelayResponseHead } from "@rakazo/contracts";
import {
  RELAY_MAX_FRAME_PAYLOAD,
  RELAY_MAX_REQUEST_BODY,
  RELAY_MAX_STREAMS,
  RelayFrameType,
  RelayRequestHeadSchema,
} from "@rakazo/contracts";
import type { RelayDuplex } from "./dozo-relay-channel.js";
import { Mux } from "./dozo-relay-mux-base.js";
import type { Frame, Stream } from "./dozo-relay-mux-stream.js";
import {
  Credit,
  encodeRelayFrame,
  message,
  parseJson,
  RelayMuxError,
} from "./dozo-relay-mux-stream.js";
import { cancelResponseBody } from "./primitives/http-response.js";

/** Headers about one hop's connection, never carried across the channel. */
const HOP_HEADERS = /* @__PURE__ */ new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "host",
]);
/** The loopback client already decoded and re-chunked the body, so these no longer describe it. */
const BODY_HEADERS = /* @__PURE__ */ new Set(["content-encoding", "content-length"]);

/** Runs after the current event-loop turn: `setImmediate` where the runtime has it (Node). */
const nextTurn: (callback: () => void) => unknown =
  (globalThis as { setImmediate?: (callback: () => void) => unknown }).setImmediate ??
  ((callback) => setTimeout(callback, 0));

export type RelayServeOptions = {
  /** The loopback origin requests are forwarded to, such as `http://127.0.0.1:3000`. */
  origin: string;
  /** Sends one request to that origin; normally `fetch`. */
  forward: (request: Request) => Promise<Response>;
  maxRequestBody?: number;
};

/** The computer's end of the multiplexer. */
export function serveRelay(duplex: RelayDuplex, options: RelayServeOptions) {
  const server = new ServerMux(duplex, options);
  return { close: (reason?: string) => server.close(reason) };
}

class ServerMux extends Mux {
  private readonly origin: string;

  constructor(
    duplex: RelayDuplex,
    private readonly options: RelayServeOptions,
  ) {
    super(duplex);
    this.origin = new URL(options.origin).origin;
  }

  /**
   * After the whole event-loop turn instead: the loopback client hands over a small response's
   * head, body and end in one turn but through several promise hops, so they share one record
   * (one relay message instead of three). Nothing waits on a timer, so a stream's events still go
   * out as soon as they are read.
   */
  protected override schedule(flush: () => void) {
    nextTurn(flush);
  }

  protected onHead(stream: Stream) {
    stream.finish(new RelayMuxError("unexpected response frame"), true);
  }

  /** The path on the loopback origin, or null when it would leave it or does not parse. */
  private resolve(path: string) {
    try {
      const url = new URL(path, this.origin);
      return url.origin === this.origin ? url : null;
    } catch {
      return null;
    }
  }

  protected onOpen(frame: Frame) {
    const id = frame.stream;
    if (this.streams.has(id) || id === 0) return this.close(`stream ${id} reused`);
    if (this.streams.size >= RELAY_MAX_STREAMS) return this.cancel(id, "too many open requests");
    const head = parseJson(RelayRequestHeadSchema, frame.payload);
    const url = head && this.resolve(head.path);
    if (!head || !url) return this.cancel(id, "bad request");

    const abort = new AbortController();
    const stream: Stream = {
      credit: new Credit(),
      inbox: null,
      reader: null,
      limit: this.options.maxRequestBody ?? RELAY_MAX_REQUEST_BODY,
      ended: () => undefined,
      finish: (error, notify) => {
        if (!this.release(id, stream)) return;
        // A response may finish before its request body did: that body is not read any more.
        const reason = error ?? new RelayMuxError("response finished");
        stream.credit.fail(reason);
        stream.inbox?.fail(reason);
        if (!error) return;
        if (notify) this.cancel(id, error.message);
        abort.abort(error);
        void stream.reader?.cancel(error).catch(() => undefined);
      },
    };
    this.streams.set(id, stream);
    const inbox = head.body ? this.inbox(id, stream) : null;
    stream.inbox = inbox;

    let request: Request;
    try {
      request = new Request(url, {
        method: head.method,
        // The body is streamed again on this side, so its length is the loopback client's to set.
        headers: head.headers.filter(
          ([name]) =>
            !HOP_HEADERS.has(name.toLowerCase()) && name.toLowerCase() !== "content-length",
        ),
        body: inbox?.body ?? null,
        signal: abort.signal,
        // A redirect goes back to the phone as it is: following it here could leave the origin.
        redirect: "manual",
        duplex: "half",
      } as RequestInit);
    } catch {
      return stream.finish(new RelayMuxError("bad request"), true);
    }
    Promise.resolve()
      .then(() => this.options.forward(request))
      .then(
        (response) => {
          if (this.streams.get(id) !== stream) return cancelResponseBody(response);
          const head: RelayResponseHead = {
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers].filter(
              ([name]) => !HOP_HEADERS.has(name) && !BODY_HEADERS.has(name),
            ),
          };
          const payload = new TextEncoder().encode(JSON.stringify(head));
          if (payload.length > RELAY_MAX_FRAME_PAYLOAD) {
            cancelResponseBody(response);
            return stream.finish(new RelayMuxError("response head too large"), true);
          }
          this.write(encodeRelayFrame(RelayFrameType.response, id, payload));
          const done = () => stream.finish(null, false);
          if (response.body) void this.pump(id, stream, response.body, done);
          else {
            this.write(encodeRelayFrame(RelayFrameType.end, id));
            done();
          }
        },
        (error) => stream.finish(new RelayMuxError(`forward failed: ${message(error)}`), true),
      );
  }
}
