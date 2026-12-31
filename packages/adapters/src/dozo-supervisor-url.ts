/** The runtime and host probes must address the same supervisor. */
export function supervisorUrlFromEnv(source: NodeJS.ProcessEnv): string {
  return source.SANDBOX_SUPERVISOR_URL ?? "http://127.0.0.1:7091";
}
