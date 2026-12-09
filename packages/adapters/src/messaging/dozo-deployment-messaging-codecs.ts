import { discordDeploymentCodec } from "../providers/messaging/discord/dozo-discord-messaging.js";
import { deploymentMessagingCodecs as upstreamCodecs } from "./deployment-messaging-codecs.js";
import type { DeploymentMessagingProviderCodec } from "./deployment-messaging-settings.js";

/** Upstream's deployment messaging codecs plus Discord, which is configured only this way. */
export const deploymentMessagingCodecs: readonly DeploymentMessagingProviderCodec[] = [
  ...upstreamCodecs,
  discordDeploymentCodec as unknown as DeploymentMessagingProviderCodec,
];
