import { uploadSizeFromEnv } from "@rakazo/core";
import { bufferedCommandOutputLimit } from "@rakazo/core/dozo-sandbox-output-limit";
import { getLogger } from "@rakazo/logging";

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

/** Keep the caller's byte budget even when the deployment accepts much larger uploads. */
export function commandOutputLimit(requestedBytes: number): number {
  return Math.min(requestedBytes, configuredLimit());
}
