/** A saved session or a cached billing approval cannot override an explicit server refusal. */
export function accessRefused(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("status" in error)) return false;
  return error.status === 401 || error.status === 402 || error.status === 403;
}
