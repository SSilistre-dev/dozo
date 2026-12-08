import type { VoiceProvider } from "@rakazo/adapter-kit";
import { VoiceAccountError } from "@rakazo/adapter-kit";
import { isTimeoutError } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { findDefaultVoiceCredential } from "@rakazo/db";
import type { Run, SpokenBriefingDeps } from "./dozo-spoken-briefing-work.js";
import { textOnly } from "./dozo-spoken-briefing-work.js";
import { createVoiceProvider, isVoiceProviderId } from "./voice/voice-factory.js";
import { VoiceProviderUnavailableError } from "./voice/voice-http.js";
import { resolveVoiceKey } from "./voice/voice-model-connection.js";
import { knownVoiceProvider } from "./voice/voice-providers.js";

// The owner's own voice connection, which speaks a briefing's lines (dozo-spoken-briefing.ts).

/**
 * The owner's own default voice connection when it can speak, read without opening its secret:
 * the provider it names is available here and declares synthesis. Voice the deployment includes
 * is not used.
 */
async function ownSpeechConnection(
  prisma: PrismaClient,
  owner: { userId: string; spaceId: string },
) {
  const credential = await findDefaultVoiceCredential(prisma, owner);
  if (!credential || !isVoiceProviderId(credential.provider)) return null;
  return createVoiceProvider(credential.provider).describe().capabilities.synthesize
    ? credential
    : null;
}

export async function ownSpeechReady(
  prisma: PrismaClient,
  owner: { userId: string; spaceId: string },
): Promise<boolean> {
  return Boolean(await ownSpeechConnection(prisma, owner));
}

type OwnSpeech = { provider: VoiceProvider; apiKey: string; model?: string };

async function ownSpeech(
  deps: SpokenBriefingDeps,
  owner: { userId: string; spaceId: string },
  signal: AbortSignal,
): Promise<OwnSpeech | null> {
  const credential = await ownSpeechConnection(deps.prisma, owner);
  if (!credential) return null;
  const secret = await deps.prisma.secret.findFirst({
    where: { id: credential.secretId, userId: owner.userId, spaceId: null },
  });
  if (!secret) return null;
  const plaintext = await deps.secretStore.load(secret.ciphertext, { recordId: secret.id, signal });
  const apiKey = await resolveVoiceKey(
    { prisma: deps.prisma, secretStore: deps.secretStore },
    owner,
    credential.provider,
    plaintext,
    signal,
  );
  const provider = createVoiceProvider(credential.provider, {
    allowPrivateEndpoint:
      knownVoiceProvider(credential.provider)?.customEndpoints === true &&
      deps.allowPrivateEndpoint === true,
  });
  return { provider, apiKey, model: credential.speechModel || undefined };
}

/** A speech call worth another try: the provider is down or did not answer in time. */
export const transientSpeech = (error: unknown) =>
  error instanceof VoiceProviderUnavailableError ||
  (error instanceof Error && isTimeoutError(error));

/** The owner's speech; null, logged, when a linked model connection is gone or refused. */
export async function ownSpeechOrRefused(
  deps: SpokenBriefingDeps,
  run: Run,
  signal: AbortSignal,
): Promise<OwnSpeech | null> {
  try {
    return await ownSpeech(deps, run, signal);
  } catch (error) {
    // Lasting until the owner fixes the connection: no retry.
    if (!(error instanceof VoiceAccountError)) throw error;
    textOnly(run.id, "voice account", error);
    return null;
  }
}
