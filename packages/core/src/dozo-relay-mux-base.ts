/** The two ends' shared half: frames in and out of one relay channel, and the streams on it. */

import {
  RELAY_MAX_FRAME_PAYLOAD,
  RELAY_MAX_RECORD_PLAINTEXT,
  RelayFrameType,
} from "@rakazo/contracts";
import type { RelayDuplex } from "./dozo-relay-channel.js";
import type { Frame, Stream } from "./dozo-relay-mux-stream.js";
import {
  cancelRead,
  decodeRelayFrames,
  encodeRelayFrame,
  failureReason,
  Inbox,
  join,
  RelayMuxError,
} from "./dozo-relay-mux-stream.js";

export abstract class Mux {
  protected readonly streams = new Map<number, Stream>();
  protected failure: Error | null = null;
  private queue: Uint8Array[] = [];
  private flushing = false;

  constructor(protected readonly duplex: RelayDuplex) {
    duplex.attach({
      receive: (record) => this.onRecord(record),
      closed: (error) => this.shutdown(error),
    });
  }

  close(reason = "closed") {
    this.duplex.close(reason);
    this.shutdown(new RelayMuxError(reason));
  }

  protected abstract onOpen(frame: Frame): void;
  protected abstract onHead(stream: Stream, frame: Frame): void;

  /** When frames written now are sent: after the promise callbacks of this turn by default. */
  protected schedule(flush: () => void) {
    queueMicrotask(flush);
  }

  /** Frames written in the same turn share records, up to the record limit. */
  protected write(frame: Uint8Array) {
    this.queue.push(frame);
    if (this.flushing) return;
    this.flushing = true;
    this.schedule(() => {
      this.flushing = false;
      let record: Uint8Array[] = [];
      let size = 0;
      for (const next of this.queue.splice(0)) {
        if (size + next.length > RELAY_MAX_RECORD_PLAINTEXT) {
          this.duplex.send(join(record, size));
          record = [];
          size = 0;
        }
        record.push(next);
        size += next.length;
      }
      this.duplex.send(join(record, size));
    });
  }

  protected cancel(id: number, reason: string) {
    this.write(
      encodeRelayFrame(RelayFrameType.cancel, id, new TextEncoder().encode(reason.slice(0, 256))),
    );
  }

  /** Sends a body as `data` frames within the stream's credit, then `end`; or `cancel` on failure. */
  protected async pump(
    id: number,
    stream: Stream,
    body: ReadableStream<Uint8Array>,
    onEnd: () => void,
  ) {
    const reader = body.getReader();
    stream.reader = reader;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (let offset = 0; offset < value.length; ) {
          const size = await stream.credit.take(
            Math.min(value.length - offset, RELAY_MAX_FRAME_PAYLOAD),
          );
          this.write(
            encodeRelayFrame(RelayFrameType.data, id, value.subarray(offset, offset + size)),
          );
          offset += size;
        }
      }
      this.write(encodeRelayFrame(RelayFrameType.end, id));
      onEnd();
    } catch (error) {
      cancelRead(reader, error);
      stream.finish(new RelayMuxError(`body failed: ${failureReason(error)}`), true);
    }
  }

  /** Forgets a stream; false when it had already ended, so ending it again does nothing. */
  protected release(id: number, stream: Stream) {
    if (this.streams.get(id) !== stream) return false;
    this.streams.delete(id);
    return true;
  }

  protected inbox(id: number, stream: Stream) {
    return new Inbox(
      (bytes) => {
        const payload = new Uint8Array(4);
        new DataView(payload.buffer).setUint32(0, bytes);
        this.write(encodeRelayFrame(RelayFrameType.window, id, payload));
      },
      () => stream.finish(new RelayMuxError("body cancelled"), true),
    );
  }

  private onRecord(record: Uint8Array) {
    if (this.failure) return;
    let frames: Frame[];
    try {
      frames = decodeRelayFrames(record);
    } catch (error) {
      this.close(failureReason(error));
      return;
    }
    for (const frame of frames) this.onFrame(frame);
  }

  private onFrame(frame: Frame) {
    if (frame.type === RelayFrameType.request) return this.onOpen(frame);
    const stream = this.streams.get(frame.stream);
    // A frame for a stream that already ended crossed the end on the way: nothing to do.
    if (!stream) return;
    switch (frame.type) {
      case RelayFrameType.response:
        return this.onHead(stream, frame);
      case RelayFrameType.data:
        stream.limit -= frame.payload.length;
        if (stream.limit < 0) return stream.finish(new RelayMuxError("body too large"), true);
        if (!stream.inbox?.push(frame.payload))
          stream.finish(new RelayMuxError("flow control violated"), true);
        return;
      case RelayFrameType.end:
        stream.inbox?.end();
        return stream.ended();
      case RelayFrameType.cancel:
        return stream.finish(
          new RelayMuxError(`cancelled by peer: ${new TextDecoder().decode(frame.payload)}`),
          false,
        );
      case RelayFrameType.window:
        if (frame.payload.length === 4)
          stream.credit.grant(
            new DataView(frame.payload.buffer, frame.payload.byteOffset).getUint32(0),
          );
        return;
      default:
        return stream.finish(new RelayMuxError(`unknown frame type ${frame.type}`), true);
    }
  }

  private shutdown(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const stream of [...this.streams.values()]) stream.finish(error, false);
  }
}
