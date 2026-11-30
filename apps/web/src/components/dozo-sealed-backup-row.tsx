import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { queryClient } from "../lib/query/query";
import { SuccessPop } from "./ai/primitives";
import { SealDialog } from "./dozo-sealed-backup-dialog";
import { SettingsRow } from "./settings/SettingsRows";

/**
 * Settings > Data: the account as one file sealed with a password, and back. The password never
 * leaves the page: the backup is the account export sealed here, the restore opens the file here
 * and sends the zip inside it to the account import, both unchanged on the server.
 */
export function DozoSealedBackupRow({ onImported }: { onImported?: () => Promise<void> }) {
  const { t } = useLingui();
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<{ restore: File | null } | null>(null);
  const [done, setDone] = useState(false);
  // The last download's URL stays readable until the next one or until settings close: WebKit
  // reads it after the click returns.
  const lastUrl = useRef<string | null>(null);
  useEffect(() => () => forget(lastUrl), []);
  const download = (blob: Blob, name: string) => {
    forget(lastUrl);
    lastUrl.current = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = lastUrl.current;
    link.download = name;
    link.click();
  };
  const start = (restore: File | null) => {
    setDone(false);
    setOpen({ restore });
  };
  return (
    <>
      <SettingsRow
        label={<Trans>Backup</Trans>}
        control={
          <>
            {done ? <SuccessPop label={t`Done`} /> : null}
            <Button
              variant="secondary"
              size="sm"
              aria-label={t`Back up`}
              data-testid="dozo-backup-create"
              onClick={() => start(null)}
            >
              <Trans>Back up</Trans>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              aria-label={t`Restore`}
              data-testid="dozo-backup-restore"
              onClick={() => fileInput.current?.click()}
            >
              <Trans>Restore</Trans>
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".dozobackup"
              hidden
              data-testid="dozo-backup-file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) start(file);
              }}
            />
          </>
        }
      />
      {open ? (
        // Its own provider, so the row also works where settings are shown without one.
        <QueryClientProvider client={queryClient}>
          <SealDialog
            restore={open.restore}
            download={download}
            onClose={() => setOpen(null)}
            onDone={async () => {
              // The import is done; a list that did not refresh shows it on the next read.
              if (open.restore) {
                await onImported?.().catch((error: unknown) => {
                  console.warn("Restored, but the refresh after it failed:", error);
                });
              }
              setOpen(null);
              setDone(true);
            }}
          />
        </QueryClientProvider>
      ) : null}
    </>
  );
}

function forget(url: { current: string | null }) {
  if (url.current) URL.revokeObjectURL(url.current);
  url.current = null;
}
