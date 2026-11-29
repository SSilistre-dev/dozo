import type { Api, Model } from "@earendil-works/pi-ai";

/**
 * A model card that declares whether the model calls tools. Catalogs say nothing of it, so a model
 * is taken to call tools unless its provider declared `toolCalls: false` on its card.
 */
export type ToolDeclaringModel = Model<Api> & { toolCalls?: boolean };

export const BACKUP_WITHOUT_TOOLS = "The backup model cannot call the tools this request needs.";

/**
 * Why a backup may not take a request that offers tools: its model declares it calls none, so a
 * bot that uses tools would be left without them. Nothing when it may.
 */
export function backupToolsIncompatibility(
  candidate: { model: ToolDeclaringModel },
  tools: readonly unknown[],
): string | undefined {
  return tools.length > 0 && candidate.model.toolCalls === false ? BACKUP_WITHOUT_TOOLS : undefined;
}
