import type { IsolationExemption } from "./dozo-isolation-exemptions.js";

/**
 * Exemptions of the procedures fork features add through the hubs (`dozo-features.ts`), kept apart
 * from the older ones so a feature adds its entries here; the kinds are those of
 * `ISOLATION_EXEMPTIONS`.
 */
export const FEATURE_EXEMPTIONS: readonly IsolationExemption[] = [
  {
    path: "dozoBotShares/publish",
    kind: "reached-409",
    reason:
      'The handler found the caller\'s own bot and built its definition; the generated fingerprint is not the one its preview gave, so the publish is refused as changed ("This bot changed. Look at it again first").',
  },
  {
    path: "dozoShareLinks/create",
    kind: "unreached",
    variant: "bot: all ids",
    verifiedByCode:
      'apps/api/src/dozo-share-links.ts:185 "if (kindOf(kinds, input.kind)?.featureOnly) throw new IsolationError();" — a bot link comes only from its reviewed publish',
    reason:
      "The generic create refuses a bot link to everyone, its owner too, before any target is looked up: only `dozoBotShares/publish`, after the owner's review, makes one. Another member's bot is tried through that publish and the kind's own `canShare`.",
  },
  {
    path: "dozoBotShares/clone",
    kind: "no-target",
    fields: ["requestId"],
    reason:
      "A random id the client makes for one copy, so a retry returns the same bot: it names nothing anyone keeps; the link is named by its token.",
  },
  {
    path: "routines/mcpEventTypes",
    kind: "unreached",
    variant: "all ids",
    verifiedByCode:
      'apps/api/src/routes/routines.ts:162 "mcpEvents.types({ ...context.actor, botId: input.botId }, input.serverId)" \u2014 the bot is looked up for the caller\'s actor first, and the server is read for that actor and bot',
    reason:
      "The world's tool server has no assignment to its bot, so its owner is told the server is unavailable to the bot (400).",
  },
  {
    path: "mcp/assignments/approve",
    kind: "unreached",
    variant: "all ids",
    verifiedByCode:
      "apps/api/src/integrations/mcp-approval.ts:401 \"const threads = await threadsForDecision(deps, actor, input); const committed = await withMcpApprovalTransaction\" \u2014 the server must be the caller's own or its organization's, and the card one of the caller's own threads",
    reason:
      "The world has no open tool-server card in the bot's chat, so its owner is told it is not found (404).",
  },
  {
    path: "mcp/assignments/dismiss",
    kind: "unreached",
    variant: "all ids",
    verifiedByCode:
      "apps/api/src/integrations/mcp-approval.ts:401 \"const threads = await threadsForDecision(deps, actor, input); const committed = await withMcpApprovalTransaction\" \u2014 the server must be the caller's own or its organization's, and the card one of the caller's own threads",
    reason:
      "The world has no open tool-server card in the bot's chat, so its owner is told it is not found (404).",
  },
];
