import { Trans, useLingui } from "@lingui/react/macro";
import { useTimeout } from "@rakazo/chat-ui/hooks";
import type { ComputerStatus } from "@rakazo/contracts";
import { dozoSignInSite } from "@rakazo/core/egress";
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, X } from "lucide-react";
import type { FormEvent } from "react";
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { errorText } from "../../lib/dozo-error-text";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useSave, useSpaceQueries } from "../../lib/query/query";

/**
 * The browser saves new cookies to disk about every 30 seconds, and only the disk knows their
 * times: a list read right after a sign-in shows "just now" and is read once more after this.
 */
const UNSAVED_REREAD_MS = 35_000;

/** One site, or every site when null. */
type Ending = { site: string | null };
type BrowserChange = { name: string; deviceId: string; site: string } | { name: string };

function focusFeedback(node: HTMLElement | null) {
  node?.focus();
}

/**
 * The sites this bot's browser holds cookies for, from the computer's header: open one to sign in
 * with control, or sign the bot out of one or all. Shown only on a running computer whose
 * provider can read its browser's sessions.
 */
export function SiteSessionsControl({
  botId,
  computer,
}: {
  botId: string;
  computer: ComputerStatus | null;
}) {
  const queries = useSpaceQueries();
  if (computer?.botId !== botId || computer.state !== "running" || !computer.siteSessions)
    return null;
  // Close even an unfinished review when the user, space or bot changes.
  return (
    <SiteSessionsButton
      key={JSON.stringify(queries.dozoSiteSessions.list.key({ input: { botId } }))}
      botId={botId}
      shared={Boolean(computer.shared)}
    />
  );
}

function SiteSessionsButton({ botId, shared }: { botId: string; shared: boolean }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={t`Sites with cookies`}
        title={t`Sign in`}
        data-testid="computer-site-sessions"
        onClick={() => setOpen(true)}
      >
        <KeyRound size={16} strokeWidth={1.8} />
      </Button>
      {open ? (
        <SiteSessionsDialog botId={botId} shared={shared} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function SiteSessionsDialog({
  botId,
  shared,
  onClose,
}: {
  botId: string;
  shared: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const id = useId();
  const close = useRef<HTMLButtonElement>(null);
  const [address, setAddress] = useState("");
  const [target, setTarget] = useState("cloud");
  const [change, setChange] = useState<BrowserChange | null>(null);
  const [ending, setEnding] = useState<Ending | null>(null);
  const sites = useQuery({
    ...queries.dozoSiteSessions.list.queryOptions({ input: { botId } }),
    refetchOnWindowFocus: "always",
  });
  const stale = [queries.dozoSiteSessions.list.key({ input: { botId } })];
  const signIn = useSave({
    sensitive: true,
    save: (url: string, rpc) => rpc.dozoSiteSessions.signIn({ botId, url }),
    // The server's grant shows the screen. A second take would end its single-use screen.
    onSaved: onClose,
  });
  const signOut = useSave({
    save: ({ site }: Ending, rpc) =>
      rpc.dozoSiteSessions.signOut({ botId, ...(site ? { site } : {}) }),
    stale,
    onSaved: () => setEnding(null),
    // Some sites may be gone even so: the list read again shows which are left.
    onFailed: () => void sites.refetch(),
  });
  const browser = useSave({
    save: async (choice: BrowserChange, rpc) => {
      if ("site" in choice) {
        const { deviceId, site } = choice;
        const result = await rpc.dozoSiteSessions.signInOnDevice({ botId, deviceId, site });
        return result.signedIn;
      }
      await rpc.dozoSiteSessions.restoreDefault({ botId });
      return true;
    },
    stale,
    onSaved: (changed, choice) => {
      setChange(null);
      if (!changed) return;
      setAddress("");
      if (!("site" in choice)) setTarget("cloud");
    },
  });
  const devices = sites.data?.paired?.devices ?? [];
  const selected = sites.data?.paired?.selected;
  // A refresh may remove the chosen computer. Never reinterpret its draft as a cloud sign-in.
  const local = target !== "cloud";
  const device = devices.find((item) => `device:${item.deviceId}` === target);
  const showTarget = local || devices.length > 0 || !!selected;
  // The active button or picker can disappear after a save or a change of available devices.
  useEffect(() => {
    if (!change && document.activeElement === document.body) close.current?.focus();
  }, [change, showTarget]);
  const cloud = t`Cloud computer`;
  const options = [
    { value: "cloud", label: cloud },
    ...devices.map(({ deviceId, name }) => ({ value: `device:${deviceId}`, label: name })),
  ];
  const url = address.trim();
  const site = local && url ? dozoSignInSite(url) : undefined;
  const invalid = local && !!url && !site;
  const busy = browser.pending || signIn.pending;
  const ready = sites.isSuccess && sites.fetchStatus === "idle";
  const allowed = !busy && (local ? ready && !!device && !!site : !!url);
  const host = change && "site" in change ? change.site : null;
  const canConfirm =
    ready &&
    change &&
    ("site" in change
      ? device?.deviceId === change.deviceId && device.name === change.name && site === change.site
      : selected?.name === change.name);
  const error = change && !browser.pending ? (browser.error ?? sites.error) : null;
  const failure = error
    ? errorText(error, host ? t`Could not sign in` : t`Could not change browser`)
    : change && !canConfirm && !sites.isFetching && !browser.pending
      ? t`Unavailable`
      : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!allowed || change) return;
    if (!local) signIn.run(url);
    else if (device && site) setChange({ deviceId: device.deviceId, name: device.name, site });
  };
  const list = sites.data?.sites ?? [];
  // One read again, never a poll: the times are on disk by then.
  const [reread, setReread] = useState(false);
  useTimeout(
    () => {
      setReread(true);
      void sites.refetch();
    },
    !reread && list.some(({ lastUsedAt }) => lastUsedAt === null) ? UNSAVED_REREAD_MS : null,
  );
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !browser.pending) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {local ? <Trans>Sign in</Trans> : <Trans>Sites with cookies</Trans>}
          </DialogTitle>
        </DialogHeader>
        {/* The dialog's own close button names itself in English only. */}
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute top-4.5 right-4.5"
          ref={close}
          aria-label={t`Close`}
          disabled={browser.pending}
          onClick={onClose}
        >
          <X />
        </Button>
        {selected ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="status" className="min-w-0 text-body">
              <div className="text-label text-muted-foreground">
                <Trans>Main chat browser</Trans>
              </div>
              <bdi className="wrap-anywhere">{selected.name || t`Paired computer`}</bdi>
              {!selected.connected ? (
                <span className="ms-2 text-body-sm text-muted-foreground">
                  <Trans>Offline</Trans>
                </span>
              ) : null}
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !ready}
              onClick={() => setChange({ name: selected.name })}
            >
              <Trans>Use default browser</Trans>
            </Button>
          </div>
        ) : null}
        {showTarget ? (
          <Field className="min-w-0">
            <FieldLabel htmlFor={id}>
              <Trans>Sign in on</Trans>
            </FieldLabel>
            <Select
              items={options}
              disabled={busy || (!devices.length && !local)}
              value={local && !device ? null : target}
              onValueChange={(next) => {
                if (next === null || next === target) return;
                if (local) setAddress("");
                signIn.reset();
                setTarget(next);
              }}
            >
              <SelectTrigger id={id} className="w-full min-w-0">
                <SelectValue>
                  <bdi className="truncate">{local ? (device?.name ?? t`Offline`) : cloud}</bdi>
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {options.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    <bdi className="min-w-0 wrap-anywhere whitespace-normal">{label}</bdi>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        <form onSubmit={submit}>
          <Field>
            {showTarget ? (
              <FieldLabel htmlFor={`${id}-site`}>
                <Trans>Site to sign in to</Trans>
              </FieldLabel>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Input
                key={target}
                id={`${id}-site`}
                className="flex-[1_1_9rem]"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="example.com"
                aria-label={t`Site to sign in to`}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid || site ? `${id}-hint` : undefined}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
              <Button type="submit" disabled={!allowed}>
                {local ? <Trans>Continue</Trans> : <Trans>Sign in</Trans>}
              </Button>
            </div>
            {invalid ? (
              <FieldError id={`${id}-hint`}>
                <Trans>Enter a public HTTPS site without a username or password.</Trans>
              </FieldError>
            ) : site ? (
              <span
                id={`${id}-hint`}
                role="status"
                className="wrap-anywhere text-body-sm text-muted-foreground"
              >
                <bdi dir="ltr">{site}</bdi>
              </span>
            ) : null}
          </Field>
        </form>
        {!local ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>The bot can act as you on these sites, and a page it reads can steer it.</Trans>
          </p>
        ) : null}
        {!local && shared ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>Sites you sign in to stay signed in for everyone in this space</Trans>
          </p>
        ) : null}
        {!local && signIn.error ? (
          <p role="alert" className="text-body-sm text-destructive">
            {errorText(signIn.error, t`Could not take control`)}
          </p>
        ) : null}
        {sites.isPending ? (
          <div className="grid place-items-center py-6">
            <Spinner className="size-5 text-muted-foreground" aria-label={t`Loading…`} />
          </div>
        ) : sites.isError ? (
          <div role="alert" className="flex items-center gap-3 text-body-sm text-destructive">
            {errorText(sites.error)}
            <Button variant="outline" size="sm" onClick={() => void sites.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </div>
        ) : local ? null : list.length ? (
          <ul className="max-h-80 overflow-y-auto" data-testid="site-sessions-list">
            {list.map((entry) => (
              <li
                key={entry.site}
                className="flex min-h-11 items-center justify-between gap-3 border-b last:border-b-0"
              >
                <span className="min-w-0 truncate text-body">{entry.site}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-body-sm text-muted-foreground">
                    {entry.lastUsedAt ? formatRelativeTime(entry.lastUsedAt) : t`just now`}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t`Sign out of ${entry.site}`}
                    onClick={() => setEnding({ site: entry.site })}
                  >
                    <Trans>Sign out</Trans>
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="py-4 text-center text-body-sm text-muted-foreground">
            <Trans>No sites yet</Trans>
          </p>
        )}
        {!local && list.length > 1 ? (
          <Button variant="outline" className="self-end" onClick={() => setEnding({ site: null })}>
            <Trans>Sign out of all</Trans>
          </Button>
        ) : null}
      </DialogContent>
      {change ? (
        <ConfirmDialog
          variant="default"
          title={
            host ? (
              <span className="wrap-anywhere">{t`Sign in at ${host}`}</span>
            ) : (
              <Trans>Use default browser</Trans>
            )
          }
          description={
            <>
              <bdi className="block wrap-anywhere font-medium text-foreground">
                {change.name || t`Paired computer`}
              </bdi>
              {host ? (
                <Trans>
                  Choose Done in the desktop app to use the bot’s separate browser only in your main
                  chat. The bot still needs permission to open, read or act on pages.
                </Trans>
              ) : (
                <Trans>
                  The bot will use its default browser in your main chat. You’ll stay signed in on
                  the paired computer.
                </Trans>
              )}
            </>
          }
          confirmLabel={host ? <Trans>Sign in</Trans> : <Trans>Continue</Trans>}
          busy={browser.pending}
          confirmDisabled={!canConfirm}
          error={
            failure ? (
              <span tabIndex={-1} ref={focusFeedback}>
                {failure}
              </span>
            ) : null
          }
          onCancel={() => {
            browser.reset();
            setChange(null);
          }}
          onConfirm={() => {
            if (canConfirm) browser.run(change);
          }}
        >
          {browser.pending ? (
            <p role="status" tabIndex={-1} ref={focusFeedback} className="text-body-sm">
              {host ? <Trans>Waiting for the desktop app…</Trans> : <Trans>Loading…</Trans>}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
      {ending ? (
        <ConfirmDialog
          title={
            ending.site ? (
              <Trans>Sign out of {ending.site}?</Trans>
            ) : (
              <Trans>Sign out of all sites?</Trans>
            )
          }
          confirmLabel={<Trans>Sign out</Trans>}
          busy={signOut.pending}
          error={signOut.error ? errorText(signOut.error) : null}
          onCancel={() => {
            signOut.reset();
            setEnding(null);
          }}
          onConfirm={() => signOut.run(ending)}
        />
      ) : null}
    </Dialog>
  );
}
