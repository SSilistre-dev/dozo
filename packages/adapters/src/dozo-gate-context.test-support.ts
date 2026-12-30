/* biome-ignore-all lint/suspicious/noExplicitAny: fills in the hand-built run contexts of upstream's tests. */

/** A normal file on a test computer. The target resolver finds no symlink or git hook. */
export const fileWriteSandbox = {
  async *execute(_computer: unknown, command: { argv: string[] }) {
    yield { type: "stdout", data: command.argv.at(-1) };
    yield { type: "exit", code: 0 };
  },
};

/**
 * What the fork's gates read from a run, for upstream's tests of the tool gate, whose contexts hold
 * only what upstream reads. It answers a clean run in an ordinary space: no command rule, no
 * token's text, no outside content and a first send of the day. Whatever the test set stays.
 */
export function dozoGateContext(ctx: any): any {
  const defaults = (target: any, values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) target[key] ??= value;
    return target;
  };
  defaults(ctx, { deps: {}, tools: {}, task: { prompt: "" }, computer: {}, state: {}, trust: {} });
  ctx.deps.prisma ??= {};
  defaults(ctx.deps.prisma, {
    $queryRaw: async (sql: unknown) =>
      String(sql).includes("INSERT INTO dozo_daily_sends") ? [{ count: 1 }] : [],
    $executeRaw: async () => 0,
    attempt: { count: async () => 1 },
    space: {
      findUniqueOrThrow: async () => ({ organization: { allowPermanentApprovals: true } }),
    },
  });
  if (ctx.deps.userDevices) defaults(ctx.deps.userDevices, { pairedSince: async () => undefined });
  defaults(ctx.state, { tainted: false, outsideText: "" });
  defaults(ctx.tools, { disabled: new Set() });
  const sites = new Set<string>();
  const connectors = new Set<string>();
  defaults(ctx.trust, {
    loadTrustedSites: async () => sites,
    loadTrustedConnectors: async () => connectors,
    routineNamesNewSite: async () => false,
    receivedOutsideMessage: async () => false,
    searchResultUrls: new Set(),
  });
  return ctx;
}
