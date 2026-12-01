import { readFileAsBase64 as readAsDataUrl } from "./pending-attachments";

type Base64Bytes = Uint8Array & { toBase64?: () => string };

/**
 * A file's bytes as base64. Where the browser encodes bytes natively, the page skips the data URL
 * and its copy, which held the main thread several times longer for a large file.
 */
export async function readFileAsBase64(file: File): Promise<string> {
  if (typeof (Uint8Array.prototype as Base64Bytes).toBase64 !== "function")
    return readAsDataUrl(file);
  return (new Uint8Array(await file.arrayBuffer()) as Base64Bytes).toBase64!();
}
