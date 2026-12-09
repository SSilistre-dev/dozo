import type { MessagingOutbound } from "@rakazo/adapter-kit";
import { z } from "zod";
import type { MessagingPlatform } from "../../../messaging/chat-sdk-surface.js";
import type { DeploymentMessagingProviderCodec } from "../../../messaging/deployment-messaging-settings.js";
import { lazyChatAdapter } from "../../../messaging/lazy-chat-adapter.js";
import { splitMarkdown } from "../../../messaging/markdown-split.js";
import type { MessagingMountContext } from "../../../messaging/messaging-platform-descriptor.js";
import type { DozoDiscordAdapter } from "./dozo-discord-adapter.js";

interface DiscordConnectionConfig {
  provider: "discord";
  enabled: boolean;
  botToken: string;
}

const DiscordConnectionConfigSchema = z.object({
  provider: z.literal("discord"),
  enabled: z.boolean().default(true),
  botToken: z.string().trim().min(1).max(16_384),
});

/** Discord caps a message at 2000 characters and a bot's upload at 10 MiB. */
const DISCORD_TEXT_LIMIT = 2_000;
const DISCORD_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** Discord renders the reply's Markdown as written. */
export const discordOutbound: MessagingOutbound = {
  markdown: true,
  split: (body) => splitMarkdown(body, { limit: DISCORD_TEXT_LIMIT, sent: (part) => [part] }),
  attachmentLimitBytes: DISCORD_UPLOAD_MAX_BYTES,
  photo: {
    maxBytes: DISCORD_UPLOAD_MAX_BYTES,
    types: new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  },
};

/** The deployment's Discord bot, stored encrypted in `integration_provider_configs`. */
export const discordDeploymentCodec: DeploymentMessagingProviderCodec<DiscordConnectionConfig> = {
  provider: "discord",
  parse: (raw) => DiscordConnectionConfigSchema.parse(raw),
  summarize: (config) => ({ provider: config.provider, enabled: config.enabled }),
  mount: (config, context) => discordPlatform(config, context),
};

/**
 * Unknown Channel, Unknown User, Missing Access, Cannot send messages to this user (DMs closed or
 * no shared server), Missing Permissions.
 */
const PERMANENT_DISCORD_CODES = new Set([10003, 10013, 50001, 50007, 50013]);

/** Duck-typed so this module never loads the adapter's. 429 and 5xx stay retryable. */
function isPermanentDiscordSendError(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== "DiscordApiError") return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  if (typeof code === "number" && PERMANENT_DISCORD_CODES.has(code)) return true;
  return status === 401 || status === 403 || status === 404;
}

function discordPlatform(
  config: DiscordConnectionConfig,
  context: MessagingMountContext,
): MessagingPlatform {
  let loaded: DozoDiscordAdapter | undefined;
  let loading: Promise<DozoDiscordAdapter> | undefined;
  const load = () => {
    loading ??= import("./dozo-discord-adapter.js").then(
      ({ DozoDiscordAdapter }) => {
        loaded = new DozoDiscordAdapter({
          botToken: config.botToken,
          receive: context.pollInboundMessages === true,
        });
        return loaded;
      },
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    );
    return loading;
  };
  return {
    provider: "discord",
    adapter: lazyChatAdapter("discord", load),
    get address() {
      return loaded?.verifiedLinkAddress;
    },
    resolveAddress: async (signal) => (await load()).resolveLinkAddress(signal),
    fetchChannelName: async (threadId) => (await load()).fetchChannelName(threadId),
    outbound: discordOutbound,
    capabilities: { direct: true, groups: true, receipt: "typing", files: true },
    isPermanentSendError: isPermanentDiscordSendError,
  };
}
