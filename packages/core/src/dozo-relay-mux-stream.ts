/** What one stream of the multiplexer is made of: frames, the credit that paces them, the body. */

import {
  RELAY_FRAME_HEADER_BYTES,
  RELAY_MAX_FRAME_PAYLOAD,
  RELAY_STREAM_WINDOW,
} from "@rakazo/contracts";

export class RelayMuxError extends Error {
  override name = "RelayMuxError";
}

export type Frame = { type: number; stream: number; payload: Uint8Array };

/** Writes one frame: type, stream id, payload length, payload. */
export function encodeRelayFrame(
  type: number,
  stream: number,
  payload: Uint8Array = new Uint8Array(0),
) {
  if (payload.length > RELAY_MAX_FRAME_PAYLOAD) throw new RelayMuxError("frame too large");
  const frame = new Uint8Array(RELAY_FRAME_HEADER_BYTES + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint8(0, type);
  view.setUint32(1, stream);
  view.setUint16(5, payload.length);
  frame.set(payload, RELAY_FRAME_HEADER_BYTES);
  return frame;
}

/** Reads every frame of a record; throws on a truncated or oversized one. */
export function decodeRelayFrames(record: Uint8Array): Frame[] {
  const frames: Frame[] = [];
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  let offset = 0;
  while (offset < record.length) {
    if (record.length - offset < RELAY_FRAME_HEADER_BYTES)
      throw new RelayMuxError("truncated frame");
    const length = view.getUint16(offset + 5);
    const end = offset + RELAY_FRAME_HEADER_BYTES + length;
    if (length > RELAY_MAX_FRAME_PAYLOAD || end > record.length)
      throw new RelayMuxError("truncated frame");
    frames.push({
      type: view.getUint8(offset),
      stream: view.getUint32(offset + 1),
      payload: record.subarray(offset + RELAY_FRAME_HEADER_BYTES, end),
    });
    offset = end;
  }
  return frames;
}

/** A stream's sending half: body bytes may go out only while the reader has granted credit. */
export class Credit {
  private credit = RELAY_STREAM_WINDOW;
  private waiting: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private failure: Error | null = null;

  async take(wanted: number) {
    while (this.credit === 0 && !this.failure) {
      await new Promise<void>((resolve, reject) => {
        this.waiting = { resolve, reject };
      });
    }
    if (this.failure) throw this.failure;
    const size = Math.min(wanted, this.credit);
    this.credit -= size;
    return size;
  }

  grant(bytes: number) {
    this.credit += bytes;
    this.waiting?.resolve();
    this.waiting = null;
  }

  fail(error: Error) {
    this.failure ??= error;
    this.waiting?.reject(error);
    this.waiting = null;
  }
}

/** A stream's receiving half: a byte stream that grants credit back as its reader consumes it. */
export class Inbox {
  readonly body: ReadableStream<Uint8Array>;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private granted = RELAY_STREAM_WINDOW;
  private received = 0;
  private done = false;

  constructor(grant: (bytes: number) => void, cancel: () => void) {
    this.body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => {
          // Not called once the stream closed or errored, so the size is a number here.
          const buffered = RELAY_STREAM_WINDOW - (this.controller.desiredSize as number);
          const more = RELAY_STREAM_WINDOW - buffered - (this.granted - this.received);
          if (more < RELAY_STREAM_WINDOW / 4) return;
          this.granted += more;
          grant(more);
        },
        cancel: () => {
          this.done = true;
          cancel();
        },
      },
      { highWaterMark: RELAY_STREAM_WINDOW, size: (chunk) => chunk.byteLength },
    );
  }

  /** False when the sender went past its credit. */
  push(bytes: Uint8Array) {
    if (this.done) return true;
    this.received += bytes.length;
    if (this.received > this.granted) return false;
    this.controller.enqueue(bytes.slice());
    return true;
  }

  end() {
    if (this.done) return;
    this.done = true;
    this.controller.close();
  }

  fail(error: Error) {
    if (this.done) return;
    this.done = true;
    this.controller.error(error);
  }
}

export type Stream = {
  credit: Credit;
  inbox: Inbox | null;
  reader: ReadableStreamDefaultReader<Uint8Array> | null;
  /** Most body bytes the other end may send on this stream. */
  limit: number;
  /** Runs after the incoming body ended. */
  ended: () => void;
  /** Ends the stream locally; `notify` also tells the other end. */
  finish(error: Error | null, notify: boolean): void;
};

export function parseJson<T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  bytes: Uint8Array,
) {
  try {
    const parsed = schema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? (parsed.data as T) : null;
  } catch {
    return null;
  }
}

export function abortReason(signal: AbortSignal) {
  return signal.reason instanceof Error ? signal.reason : new RelayMuxError("aborted");
}

// Both stream readers and unopened bodies can outlive a cancelled relay request.
export function cancelRead(source: Pick<ReadableStream, "cancel"> | null, reason?: unknown) {
  try {
    void source?.cancel(reason).catch(() => undefined);
  } catch {
    // A failed cancel must not interrupt other requests on the same channel.
  }
}

// Only text crosses the relay. Coercing a thrown object can expose request details or throw again.
export function failureReason(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "unknown error";
}

export function join(parts: Uint8Array[], size: number) {
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
