import { AttachmentValidationError, validateAttachmentContent } from "@rakazo/core";

/**
 * An artifact in an account export is stored only when its bytes are its type, as an upload is:
 * `refuse` makes the import's own error for a file that is not.
 */
export function validateImportedArtifact(
  mimeType: string,
  name: string,
  bytes: Uint8Array,
  refuse: () => Error,
): void {
  try {
    validateAttachmentContent(mimeType, bytes, name);
  } catch (error) {
    if (error instanceof AttachmentValidationError) throw refuse();
    throw error;
  }
}
