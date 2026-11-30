import { useLingui } from "@lingui/react/macro";
import type { SettingsScope } from "@rakazo/contracts";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import { Disclosure, Input } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { LOCAL_HARDWARE, LOCAL_MODELS, LOCAL_RUNTIME } from "../lib/dozo-local-model-catalog";
import type { HardwareEntry, LocalModelEntry } from "../lib/dozo-local-model-fit";
import {
  hardwareProfile,
  LOCAL_MODEL_CONTEXT_TOKENS,
  matchHardware,
  rankLocalModels,
} from "../lib/dozo-local-model-fit";
import { useSave, useSpaceQueries } from "../lib/query/query";
import { connectionKey, LocalModelRows } from "./dozo-local-model-rows";
import { HardwarePickers, pickMemory, readGpuRenderer } from "./dozo-local-models-hardware";
import { LocalServers } from "./dozo-local-models-servers";

export { readGpuRenderer } from "./dozo-local-models-hardware";

const MAX_ROWS = 3;

function LocalModelsBody({
  onConnected,
  scope,
  makeDefault,
  renderer,
  hardware,
  models,
}: {
  onConnected?: () => void;
  scope?: SettingsScope;
  makeDefault?: boolean;
  renderer?: string | null;
  hardware: readonly HardwareEntry[];
  models: readonly LocalModelEntry[];
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [matched] = useState(() =>
    matchHardware(renderer === undefined ? readGpuRenderer() : renderer, hardware),
  );
  const [hardwareId, setHardwareId] = useState<string | null>(matched?.id ?? null);
  const [memoryChoice, setMemoryChoice] = useState<number | null>(null);
  const [baseUrl, setBaseUrl] = useState(LOCAL_RUNTIME.baseUrl);
  // Server and model pairs connected from this panel, so a second click cannot add the same
  // connection again while the same model on another address stays connectable.
  const [connectedKeys, setConnectedKeys] = useState<readonly string[]>([]);

  const save = useSave({
    save: (input: { modelId: string; baseUrl: string }, rpc) =>
      rpc.models.connect({
        provider: OPENAI_COMPATIBLE_PROVIDER_ID,
        baseUrl: input.baseUrl,
        modelId: input.modelId,
        contextWindow: LOCAL_MODEL_CONTEXT_TOKENS,
        // A new connection, so a hosted one already saved is never overwritten.
        credentialId: null,
        // Omitted, the server picks the scope and makes the model the main one.
        ...(scope === undefined ? {} : { scope }),
        ...(makeDefault === undefined ? {} : { makeDefault }),
      }),
    stale: [
      queries.models.list.queryKey(),
      queries.models.credentials.queryKey(),
      queries.me.queryKey(),
    ],
    onSaved: (_saved, input) => {
      setConnectedKeys((keys) => [...keys, connectionKey(input.baseUrl, input.modelId)]);
      onConnected?.();
    },
  });

  const entry = hardware.find((item) => item.id === hardwareId) ?? null;
  const memoryGB = pickMemory(entry, memoryChoice);
  const rows = useMemo(() => {
    if (!entry || memoryGB === null) return [];
    const profile = hardwareProfile(entry, memoryGB, entry === matched ? "detected" : "chosen");
    return rankLocalModels(profile, models)
      .filter((fit) => fit.tier === "comfortable" || fit.tier === "usable")
      .slice(0, MAX_ROWS);
  }, [entry, memoryGB, matched, models]);

  let suggestions = null;
  if (rows.length > 0) {
    suggestions = (
      <>
        <LocalModelRows
          rows={rows}
          baseUrl={baseUrl}
          connectedKeys={connectedKeys}
          pending={save.pending}
          error={save.error}
          errorModelId={save.input?.modelId}
          onConnect={(modelId) => save.run({ modelId, baseUrl: baseUrl.trim() })}
        />
        <Input
          aria-label={t`Address`}
          className="rounded-full"
          value={baseUrl}
          onChange={(event) => {
            setBaseUrl(event.target.value);
            save.reset();
          }}
        />
      </>
    );
  } else if (entry && memoryGB !== null) {
    suggestions = <p className="text-body text-muted-foreground">{t`Nothing fits`}</p>;
  }

  return (
    <div className="mt-3 flex flex-col gap-3">
      <HardwarePickers
        hardware={hardware}
        hardwareId={hardwareId}
        entry={entry}
        memoryGB={memoryGB}
        onHardware={(id) => {
          setHardwareId(id);
          setMemoryChoice(null);
          save.reset();
        }}
        onMemory={(gb) => {
          setMemoryChoice(gb);
          save.reset();
        }}
      />
      {suggestions}
    </div>
  );
}

/**
 * The models on this computer: the model servers running here, and open-weight models that would
 * fit it. Only a server that may reach this computer's addresses shows it; a hosted one never does.
 */
export function DozoLocalModels({
  onConnected,
  scope,
  makeDefault,
  renderer,
  hardware = LOCAL_HARDWARE,
  models = LOCAL_MODELS,
}: {
  onConnected?: () => void;
  /** Where a connected model becomes the main one; omitted, the server decides. */
  scope?: SettingsScope;
  /** False keeps the current main model; omitted, the connected model becomes it. */
  makeDefault?: boolean;
  /** `renderer`, `hardware` and `models` are the seam for tests and screenshots; the app passes none. */
  renderer?: string | null;
  hardware?: readonly HardwareEntry[];
  models?: readonly LocalModelEntry[];
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  // Read again on focus: a server started in another window shows when the person comes back.
  const found = useQuery({
    ...queries.dozoLocalModels.servers.queryOptions(),
    refetchOnWindowFocus: "always",
  });
  // The estimator detects nothing until the first open; after that it keeps its state while folded.
  const [opened, setOpened] = useState(false);
  if (!found.data?.available) return null;
  return (
    <Disclosure
      className="text-body text-foreground"
      summary={t`Run on this computer`}
      onOpenChange={(open) => {
        if (open) setOpened(true);
      }}
    >
      <LocalServers
        servers={found.data.servers}
        onConnected={onConnected}
        scope={scope}
        makeDefault={makeDefault}
      />
      {/* Until a person has recorded a tool-calling check there is nothing to suggest. */}
      {opened && models.length > 0 ? (
        <LocalModelsBody
          onConnected={onConnected}
          scope={scope}
          makeDefault={makeDefault}
          renderer={renderer}
          hardware={hardware}
          models={models}
        />
      ) : null}
    </Disclosure>
  );
}
