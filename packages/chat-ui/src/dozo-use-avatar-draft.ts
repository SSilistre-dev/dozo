import type { RpcOutput } from "@rakazo/contracts";
import { useState } from "react";

/** The save belongs to the current Space. Only its scoped callbacks may update the draft. */
export function useDozoAvatarDraft(
  available: boolean,
  statusKey: readonly unknown[],
  invalidate: (key: readonly unknown[]) => void,
) {
  const [prompt, setPrompt] = useState("");
  const [image, setImage] = useState<string | null>(null);
  const description = prompt.trim();
  const ready = available && description.length > 0;
  return {
    prompt,
    setPrompt,
    image,
    ready,
    saveOptions: {
      stale: [statusKey],
      onSaved: (result: RpcOutput<"dozoAvatarGenerate/generate">) => setImage(result.image),
      // A refusal can mean the allowance is spent, just like the last successful picture.
      onFailed: () => invalidate(statusKey),
    },
    submit(generate: { pending: boolean; run: (description: string) => void }) {
      if (ready && !generate.pending) generate.run(description);
    },
  };
}
