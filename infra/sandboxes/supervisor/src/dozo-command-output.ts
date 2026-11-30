import { uploadSizeFromEnv } from "@rakazo/core";
import { bufferedCommandOutputLimit } from "@rakazo/core/dozo-sandbox-output-limit";
import { getLogger } from "@rakazo/logging";
import { createDockerStreamDemuxer, demuxDockerStream } from "./supervisor-logic.js";

export class CommandOutputTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`command output exceeds ${limitBytes} bytes`);
    this.name = "CommandOutputTooLargeError";
  }
}

let warnedAboutUploadSize = false;

/** The limit for the configured upload size; a missing or invalid setting falls back to the server's own floor. */
function configuredLimit(): number {
  try {
    return bufferedCommandOutputLimit(uploadSizeFromEnv(process.env));
  } catch (error) {
    if (!warnedAboutUploadSize) {
      warnedAboutUploadSize = true;
      getLogger().warn("command output limit uses the default: MAX_UPLOAD_SIZE_MB is invalid", {
        error,
      });
    }
    return bufferedCommandOutputLimit(0);
  }
}

interface CommandResult {
  stdout: string;
  stderr: string;
}

/**
 * Where a command's raw Docker output goes. A streamed command has already sent every byte to
 * its caller, so nothing is kept but whether stderr ended on a newline (the timeout note starts a
 * line); its stdout and stderr come back empty. Any other command is kept whole up to `limitBytes`
 * and then fails, never cut: the bytes past the limit are dropped as they arrive, so memory stays
 * bounded, and `result` throws.
 */
export function commandOutputSink(streamed: boolean, limitBytes?: number) {
  const limit = streamed ? 0 : (limitBytes ?? configuredLimit());
  const chunks: Buffer[] = [];
  let kept = 0;
  let exceeded = false;
  const demuxer = streamed ? createDockerStreamDemuxer() : undefined;
  let stderrOpenLine = false;
  return {
    push(bytes: Buffer) {
      if (demuxer) {
        for (const piece of demuxer.push(bytes)) noteStderr(piece);
        return;
      }
      if (exceeded || kept + bytes.length > limit) {
        exceeded = true;
        chunks.length = 0;
        return;
      }
      kept += bytes.length;
      chunks.push(bytes);
    },
    result(timedOutNote?: string): CommandResult {
      if (demuxer) for (const piece of demuxer.finish()) noteStderr(piece);
      if (exceeded) throw new CommandOutputTooLargeError(limit);
      const output = demuxer
        ? { stdout: "", stderr: "" }
        : demuxDockerStream(Buffer.concat(chunks));
      if (timedOutNote === undefined) return output;
      const openLine = demuxer
        ? stderrOpenLine
        : output.stderr !== "" && !output.stderr.endsWith("\n");
      return { ...output, stderr: `${output.stderr}${openLine ? "\n" : ""}${timedOutNote}` };
    },
  };

  function noteStderr(piece: { stream: string; data: string }) {
    if (piece.stream === "stderr" && piece.data) stderrOpenLine = !piece.data.endsWith("\n");
  }
}
