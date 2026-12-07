import { dozoFileCheck } from "@rakazo/contracts";
import { validateAttachmentContent } from "@rakazo/core";

/**
 * An upload's bytes on their way to storage. A file of a type the fork added is held until all of
 * it has arrived and passed the content check (`validateAttachmentContent`), so one whose bytes are
 * not its type fails the stream before storage has any of it. Every other type passes through as
 * it arrives. The stream handed in already stops at the upload size limit, which bounds what is
 * held here.
 */
export async function* dozoCheckedUpload(
  bytes: AsyncIterable<Uint8Array>,
  mimeType: string,
  name: string,
): AsyncGenerator<Uint8Array> {
  if (!dozoFileCheck(mimeType.split(";")[0]?.trim().toLowerCase() ?? "")) {
    yield* bytes;
    return;
  }
  const chunks: Uint8Array[] = [];
  for await (const chunk of bytes) chunks.push(chunk);
  const whole = Buffer.concat(chunks);
  validateAttachmentContent(mimeType, whole, name);
  yield whole;
}
