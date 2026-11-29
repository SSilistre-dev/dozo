/** The largest JSON answer the server reads from a computer's supervisor in one call. */
export const MAX_SANDBOX_SUCCESS_RESPONSE_BYTES = 16 * 1024 * 1024;

/** Room above the server's limit for the JSON envelope and Docker's 8-byte frame headers. */
const OUTPUT_LIMIT_SLACK_BYTES = 1024 * 1024;

/**
 * The most output the supervisor keeps from one command that is not streamed. A file read sends
 * the file's base64 through this path, so the limit sits just above what the server accepts for
 * that answer: the whole generic limit, or the base64 form of an upload at its largest. A command
 * past it fails with an error; its output is never cut, because a cut file read is a corrupt file.
 */
export function bufferedCommandOutputLimit(maxUploadSizeBytes: number): number {
  return (
    Math.max(MAX_SANDBOX_SUCCESS_RESPONSE_BYTES, Math.ceil(maxUploadSizeBytes / 3) * 4) +
    OUTPUT_LIMIT_SLACK_BYTES
  );
}
