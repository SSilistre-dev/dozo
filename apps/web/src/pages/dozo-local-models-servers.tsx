/** The model servers running on this computer, listed with a Connect button per model. */

import { useLingui } from "@lingui/react/macro";
import type { DozoLocalModelServer, SettingsScope } from "@rakazo/contracts";
import { OPENAI_COMPATIBLE_PROVIDER_ID } from "@rakazo/contracts";
import { errorText } from "@rakazo/i18n/user-error";
import { Button } from "@rakazo/ui-web";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../lib/query/query";
import { connectionKey } from "./dozo-local-model-rows";

/** The model servers running on this computer, each model connected in one click. */
export function LocalServers({
  servers,
  onConnected,
  scope,
  makeDefault,
}: {
  servers: readonly DozoLocalModelServer[];
  onConnected?: () => void;
  scope?: SettingsScope;
  makeDefault?: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [connectedKeys, setConnectedKeys] = useState<readonly string[]>([]);
  const save = useSave({
    save: (input: { server: DozoLocalModelServer; modelId: string }, rpc) =>
      rpc.models.connect({
        provider: OPENAI_COMPATIBLE_PROVIDER_ID,
        baseUrl: input.server.baseUrl,
        modelId: input.modelId,
        label: input.server.name,
        // A new connection, so one already saved is never overwritten.
        credentialId: null,
        ...(scope === undefined ? {} : { scope }),
        ...(makeDefault === undefined ? {} : { makeDefault }),
      }),
    stale: [
      queries.models.list.queryKey(),
      queries.models.credentials.queryKey(),
      queries.me.queryKey(),
    ],
    onSaved: (_saved, input) => {
      setConnectedKeys((keys) => [...keys, connectionKey(input.server.baseUrl, input.modelId)]);
      onConnected?.();
    },
  });

  if (servers.length === 0) {
    return <p className="mt-3 text-body text-muted-foreground">{t`No model server is running`}</p>;
  }
  return (
    <div className="mt-3 flex flex-col gap-3">
      {servers.map((server) => (
        <section key={server.baseUrl} aria-label={server.name} className="flex flex-col gap-2">
          <p className="text-body text-muted-foreground">{server.name}</p>
          {server.models.length === 0 ? (
            <p className="text-body text-muted-foreground">{t`No models listed.`}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {server.models.map((modelId) => {
                // Named as the estimator's rows name it, so both share their translated copy.
                const label = modelId;
                const connected = connectedKeys.includes(connectionKey(server.baseUrl, modelId));
                const failed =
                  Boolean(save.error) &&
                  save.input?.server.baseUrl === server.baseUrl &&
                  save.input.modelId === modelId;
                return (
                  <li key={modelId} className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 truncate text-body text-foreground">{label}</span>
                      <Button
                        size="sm"
                        className="ml-auto rounded-full"
                        aria-label={connected ? t`Connected ${label}` : t`Connect ${label}`}
                        disabled={connected || save.pending}
                        onClick={() => save.run({ server, modelId })}
                      >
                        {connected ? t`Connected` : t`Connect`}
                      </Button>
                    </div>
                    {failed ? (
                      <p className="text-body text-destructive" role="alert">
                        {errorText(save.error, t`Could not connect this provider`)}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
