import { Trans, useLingui } from "@lingui/react/macro";
import type { ComputerStatus } from "@rakazo/contracts";
import {
  COMPUTER_FILES_ROOT,
  computerFileChild,
  computerFileImageType,
  computerFileName,
  computerFileRows,
  errorCode,
  formatFileSize,
} from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, File as FileIcon, Folder, RefreshCw, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Notice } from "../../components/Notice";
import { PageLoading } from "../../components/PageLoading";
import { errorText, toastError } from "../../lib/dozo-error-text";
import { decodeArtifactBase64, downloadArtifactBytes } from "../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import type { DozoSurfaceProps } from "../dozo-surfaces";

/** A picked file and the computer state it is sent under. */
type PickedUpload = { file: File; status: ComputerStatus };

async function readBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

/**
 * A bot's computer files: folders to open, a text or picture preview, download and upload. Read
 * when opened, on Refresh and when the window regains focus. A stopped computer still lists and
 * shows text from its saved home; download, upload and pictures need it running.
 */
export function DozoComputerFiles({ params, onClose }: DozoSurfaceProps) {
  const botId = params.botId ?? "";
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [folders, setFolders] = useState([COMPUTER_FILES_ROOT]);
  const [file, setFile] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<PickedUpload | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const folder = folders.at(-1) ?? COMPUTER_FILES_ROOT;
  const statusRead = queries.computer.status.queryOptions({ input: { botId } });
  const statusQuery = useQuery({ ...statusRead, staleTime: 0, refetchOnWindowFocus: true });
  const status = statusQuery.data;
  const listRead = queries.computer.files.queryOptions({ input: { botId, path: folder } });
  const list = useQuery({ ...listRead, staleTime: 0, refetchOnWindowFocus: true });
  const running = status?.state === "running";
  const upload = useSave({
    // The server takes an upload only from the person controlling the computer. Someone already
    // in control uploads under it; anyone else takes control for it and hands that back after.
    save: async ({ file: picked, status: shown }: PickedUpload, rpc) => {
      const input = {
        botId,
        path: computerFileChild(folder, picked.name),
        contentBase64: await readBase64(picked),
      };
      if (shown.controlLeaseId) return rpc.computer.uploadFile(input);
      const { leaseId } = await rpc.computer.takeover({ botId });
      try {
        return await rpc.computer.uploadFile(input);
      } finally {
        await bestEffort(
          "hand back control after an upload",
          rpc.computer.release({ botId, leaseId }),
        );
      }
    },
    stale: [listRead.queryKey, statusRead.queryKey],
    onFailed: (error, { file: picked }) => {
      const name = picked.name;
      toastError(t`Could not upload ${name}. Try again.`, error);
    },
  });
  const download = useSave({
    save: (path: string, rpc) => rpc.computer.downloadFile({ botId, path }),
    onSaved: ({ contentBase64 }, path) =>
      downloadArtifactBytes(
        computerFileName(path),
        computerFileImageType(path) ?? "application/octet-stream",
        decodeArtifactBase64(contentBase64),
      ),
    onFailed: (error, path) => {
      const name = computerFileName(path);
      toastError(t`Could not download ${name}. Try again.`, error);
    },
  });

  function pick(picked: PickedUpload) {
    // A bot at work on the computer loses it for the upload, so the person agrees first.
    if (!picked.status.controlLeaseId && picked.status.busyBotName) setConfirming(picked);
    else upload.run(picked);
  }

  const back = () => {
    if (file) setFile(null);
    else setFolders(folders.slice(0, -1));
  };
  const title = file
    ? computerFileName(file)
    : folder === COMPUTER_FILES_ROOT
      ? t`Computer files`
      : computerFileName(folder);
  const name = confirming?.status.busyBotName;
  const workingTitle = t`${name} is working`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="md" data-testid="dozo-computer-files">
        <DialogHeader className="flex-row items-center gap-2 px-6 pt-6 pe-14 pb-4">
          {file || folders.length > 1 ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t`Back`}
              onClick={back}
            >
              <ArrowLeft className="size-4 rtl:rotate-180" />
            </Button>
          ) : null}
          <DialogTitle className="min-w-0 flex-1 truncate">{title}</DialogTitle>
          {file && running ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={download.pending}
              onClick={() => download.run(file)}
            >
              <Download />
              <Trans>Download</Trans>
            </Button>
          ) : null}
          {file ? null : (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={t`Refresh`}
              disabled={list.isFetching}
              onClick={() => {
                void list.refetch();
                void statusQuery.refetch();
              }}
            >
              <RefreshCw />
            </Button>
          )}
          {!file && status?.state === "running" && !status.controlledByOther ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={upload.pending}
                onClick={() => picker.current?.click()}
              >
                <Upload />
                <Trans>Upload</Trans>
              </Button>
              <input
                ref={picker}
                type="file"
                hidden
                aria-label={t`Upload`}
                onChange={(event) => {
                  for (const picked of event.target.files as FileList) {
                    pick({ file: picked, status });
                  }
                  event.target.value = "";
                }}
              />
            </>
          ) : null}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto px-6 pb-6">
          {file ? (
            <Preview key={file} botId={botId} path={file} status={status} />
          ) : list.isError ? (
            <Notice tone="error">{errorText(list.error, t`Could not load`)}</Notice>
          ) : !list.data ? (
            <PageLoading />
          ) : !list.data.length ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>
                  <Trans>No files</Trans>
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <ul className="flex flex-col">
              {computerFileRows(list.data).map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    className="flex min-h-10 w-full items-center gap-3 rounded-md px-2 text-start text-body hover:bg-muted"
                    onClick={() =>
                      entry.kind === "dir"
                        ? setFolders([...folders, entry.path])
                        : setFile(entry.path)
                    }
                  >
                    {entry.kind === "dir" ? (
                      <Folder className="size-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <FileIcon className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{computerFileName(entry.path)}</span>
                    {entry.kind === "file" ? (
                      <span className="shrink-0 text-body-sm text-muted-foreground">
                        {formatFileSize(entry.size)}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <ConfirmDialog
          open={confirming !== null}
          title={workingTitle}
          confirmLabel={t`Take control`}
          variant="default"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            upload.run(confirming as PickedUpload);
            setConfirming(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** A picture from the running computer's bytes; anything else as the text the server reads. */
function Preview({
  botId,
  path,
  status,
}: {
  botId: string;
  path: string;
  status: ComputerStatus | undefined;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const imageType = computerFileImageType(path);
  const running = status?.state === "running";
  const image = useQuery({
    ...queries.computer.downloadFile.queryOptions({ input: { botId, path } }),
    enabled: Boolean(imageType) && running,
    staleTime: 0,
    retry: false,
  });
  const text = useQuery({
    ...queries.computer.readFile.queryOptions({ input: { botId, path } }),
    enabled: !imageType,
    staleTime: 0,
    retry: false,
  });
  if (!imageType) {
    if (text.data)
      return (
        <pre className="font-mono text-body-sm break-words whitespace-pre-wrap">
          {text.data.content}
        </pre>
      );
    if (!text.isError) return <PageLoading />;
    return errorCode(text.error) === "BAD_REQUEST" ? (
      <p className="text-muted-foreground">
        <Trans>No preview for this file type.</Trans>
      </p>
    ) : (
      <Notice tone="error">{errorText(text.error, t`Could not load`)}</Notice>
    );
  }
  if (!status) return <PageLoading />;
  if (!running)
    return (
      <p className="text-muted-foreground">
        {status.state === "suspended" ? t`Computer is asleep` : t`Computer is stopped`}
      </p>
    );
  if (image.data)
    return (
      <img
        src={`data:${imageType};base64,${image.data.contentBase64}`}
        alt={computerFileName(path)}
        className="mx-auto max-h-full max-w-full object-contain"
      />
    );
  if (!image.isError) return <PageLoading />;
  return <Notice tone="error">{errorText(image.error, t`Could not load`)}</Notice>;
}
