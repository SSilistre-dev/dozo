import { dozoFileCheck } from "@rakazo/contracts";
import { dozoSignatureBytes, validateAttachmentContent } from "@rakazo/core";

/** No bytes reach storage until the file's entire check, including its name, has passed. */
export async function* dozoCheckedUpload(
  bytes: AsyncIterable<Uint8Array>,
  mimeType: string,
  name: string,
): AsyncGenerator<Uint8Array> {
  const check = dozoFileCheck(mimeType.replace(/;.*$/s, "").trim().toLowerCase());
  if (!check) {
    yield* bytes;
    return;
  }

  const length = dozoSignatureBytes(check);
  if (length === undefined) {
    const chunks: Uint8Array[] = [];
    for await (const chunk of bytes) chunks.push(chunk);
    const whole = Buffer.concat(chunks);
    chunks.length = 0;
    validateAttachmentContent(mimeType, whole, name);
    yield whole;
    return;
  }

  const head = new Uint8Array(length);
  let used = 0;
  for await (const chunk of bytes) {
    if (used === length) {
      yield chunk;
      continue;
    }
    const take = Math.min(length - used, chunk.byteLength);
    head.set(chunk.subarray(0, take), used);
    used += take;
    if (used < length) continue;
    validateAttachmentContent(mimeType, head, name);
    yield head;
    if (take < chunk.byteLength) yield chunk.subarray(take);
  }
  // Some signatures allow short files. Never let zero padding complete a truncated signature.
  if (used < length) {
    const short = head.subarray(0, used);
    validateAttachmentContent(mimeType, short, name);
    yield short;
  }
}
