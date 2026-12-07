import { uploadSizeFromEnv } from "@rakazo/core";
import { bufferedCommandOutputLimit } from "@rakazo/core/dozo-sandbox-output-limit";
import { getLogger } from "@rakazo/logging";
import { demuxDockerStream } from "./supervisor-logic.js";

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

/**
 * Where the raw Docker output of a command that is not streamed goes (upstream caps what it keeps
 * of a streamed one). It is kept whole up to `limitBytes` and then fails, never cut, because a cut
 * file read is a corrupt file: the bytes past the limit are dropped as they arrive, so memory stays
 * bounded, and `result` throws.
 */
export function commandOutputSink(limitBytes = configuredLimit()) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let exceeded = false;
  return {
    push(bytes: Buffer) {
      if (exceeded || kept + bytes.length > limitBytes) {
        exceeded = true;
        chunks.length = 0;
        return;
      }
      kept += bytes.length;
      chunks.push(bytes);
    },
    result(): { stdout: string; stderr: string } {
      if (exceeded) throw new CommandOutputTooLargeError(limitBytes);
      return demuxDockerStream(Buffer.concat(chunks));
    },
  };
}
