/**
 * HTTP requests and streamed responses over one relay channel: `relayClient` on the phone gives a
 * `fetch` that returns streaming `Response`s, `serveRelay` on the computer forwards each request to
 * a loopback server. Frames, flow control and limits: `dozo/relay/PROTOCOL.md`.
 */

export type { RelayClient, RelayWebTypes } from "./dozo-relay-mux-client.js";
export { relayClient } from "./dozo-relay-mux-client.js";
export type { RelayServeOptions } from "./dozo-relay-mux-server.js";
export { serveRelay } from "./dozo-relay-mux-server.js";
export { decodeRelayFrames, encodeRelayFrame, RelayMuxError } from "./dozo-relay-mux-stream.js";
