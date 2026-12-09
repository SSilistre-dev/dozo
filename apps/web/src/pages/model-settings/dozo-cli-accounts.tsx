import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoCliTool } from "@rakazo/contracts";
import { DOZO_CUSTOM_AGENT_LIMITS, DozoCustomAgentInputSchema } from "@rakazo/contracts";
import {
  Button,
  Checkbox,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  Input,
  Textarea,
} from "@rakazo/ui-web";
import { Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { toastError } from "../../lib/dozo-error-text";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { TOOLS_KEY, useCliTools } from "./dozo-cli-providers";

export { dozoCliAccountsChanged, useDozoCliProviders } from "./dozo-cli-providers";

/** One action on a tool, saved through the server; a failure says what it could not do. */
function useToolAction<Input = string>(
  save: (input: Input, rpc: RpcClient) => Promise<unknown>,
  failed: string,
  onSaved?: () => void,
) {
  const queries = useSpaceQueries();
  return useSave({
    save,
    stale: [TOOLS_KEY, queries.models.credentials.queryKey(), queries.models.list.queryKey()],
    ...(onSaved ? { onSaved } : {}),
    onFailed: (error) => toastError(failed, error),
  });
}

/** The tool's own sign-in of another account: its address, a code it asks for, or why it ended. */
function LoginSteps({ tool }: { tool: DozoCliTool }) {
  const { t } = useLingui();
  const [code, setCode] = useState("");
  const send = useToolAction(
    (provider, rpc) => rpc.dozoCliAccounts.sendCode({ provider, code }),
    t`Could not send the code`,
  );
  const cancel = useToolAction(
    (provider, rpc) => rpc.dozoCliAccounts.cancelLogin({ provider }),
    t`Could not cancel`,
  );
  if (tool.login?.status === "failed")
    return <p className="mt-2 text-body-sm text-muted-foreground">{tool.login.error}</p>;
  return (
    <form
      className="mt-2 flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        send.run(tool.provider);
      }}
    >
      {tool.login?.url ? (
        <a
          className="text-body-sm text-foreground underline underline-offset-4"
          href={tool.login.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <Trans>Open sign-in page</Trans>
        </a>
      ) : null}
      <Input
        aria-label={t`Code`}
        placeholder={t`Code`}
        className="w-40"
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      <Button size="sm" variant="outline" type="submit" disabled={send.pending || !code.trim()}>
        <Trans>Send</Trans>
      </Button>
      <Button
        size="sm"
        variant="text"
        disabled={cancel.pending}
        onClick={() => cancel.run(tool.provider)}
      >
        <Trans>Cancel</Trans>
      </Button>
    </form>
  );
}

/**
 * What agent mode means, said once before an agent is connected: the person agrees to it, or the
 * agent is not connected.
 */
function AgentConsent({
  termsRisk,
  onAgree,
  onCancel,
  pending,
}: {
  termsRisk: boolean;
  onAgree: () => void;
  onCancel: () => void;
  pending: boolean;
}) {
  const { t } = useLingui();
  const [riskAccepted, setRiskAccepted] = useState(false);
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="dozo-agent-consent">
      <p className="text-body-sm text-muted-foreground">
        <Trans>
          In agent mode the bot works as you, with everything you can reach. Dozo can show and stop
          only what the agent asks about or runs through Dozo; reading files and the agent's own web
          access can happen without asking.
        </Trans>
      </p>
      {termsRisk ? (
        <div className="flex items-start gap-2 text-body-sm text-foreground">
          <Checkbox
            checked={riskAccepted}
            aria-label={t`I accept this risk`}
            onCheckedChange={(checked) => setRiskAccepted(checked === true)}
          />
          <Trans>
            Its maker's terms count using this sign-in outside their own products as a reason to
            close your account. I accept this risk.
          </Trans>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending || (termsRisk && !riskAccepted)}
          onClick={onAgree}
        >
          <Trans>I agree, connect</Trans>
        </Button>
        <Button size="sm" variant="text" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </div>
  );
}

/** The maker's own page for an agent that is not installed: the one thing the row can do. */
function DownloadLink({ href }: { href: string }) {
  return (
    <a
      className="text-body-sm text-muted-foreground underline underline-offset-2"
      href={href}
      target="_blank"
      rel="noreferrer noopener"
    >
      <Trans>Download</Trans>
    </a>
  );
}

/**
 * A program on this computer that the person runs as an agent of their own: added without `tool`,
 * edited or removed with it. Arguments go one per line because one may hold spaces; the variables
 * are names only, their values read from the person's login shell each time the agent starts.
 */
function CustomAgentForm({ tool, onDone }: { tool?: DozoCliTool; onDone: () => void }) {
  const { t } = useLingui();
  const id = useId();
  const custom = tool?.custom;
  const [name, setName] = useState(tool?.name ?? "");
  const [command, setCommand] = useState(custom?.command ?? "");
  const [args, setArgs] = useState(custom?.args.join("\n") ?? "");
  const [envNames, setEnvNames] = useState(custom?.envNames.join(" ") ?? "");
  const [removing, setRemoving] = useState(false);
  const parsed = DozoCustomAgentInputSchema.safeParse({
    name,
    command,
    // An argument may hold spaces of its own: only empty lines are dropped.
    args: args.split(/\r?\n/).filter(Boolean),
    envNames: [...new Set(envNames.split(/[\s,]+/).filter(Boolean))],
  });
  const invalid = new Set(parsed.error?.issues.map((issue) => issue.path[0]));
  const save = useToolAction(
    (agent: NonNullable<typeof parsed.data>, rpc) =>
      rpc.dozoCliAccounts.saveAgent({ ...agent, ...(custom ? { id: custom.id } : {}) }),
    t`Could not save the agent`,
    onDone,
  );
  const remove = useToolAction(
    (agentId: string, rpc) => rpc.dozoCliAccounts.removeAgent({ id: agentId }),
    t`Could not remove the agent`,
    onDone,
  );
  // Only a name change keeps the connection; the server drops it for anything the agent runs with.
  const reconnects =
    tool?.connected === true &&
    custom !== undefined &&
    parsed.data !== undefined &&
    (parsed.data.command !== custom.command ||
      parsed.data.args.join("\n") !== custom.args.join("\n") ||
      parsed.data.envNames.join(" ") !== custom.envNames.join(" "));
  return (
    <>
      <form
        className="mt-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed.data) save.run(parsed.data);
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor={`${id}-name`}>
              <Trans>Name</Trans>
            </FieldLabel>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={DOZO_CUSTOM_AGENT_LIMITS.name}
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-command`}>
              <Trans>Command</Trans>
            </FieldLabel>
            <Input
              id={`${id}-command`}
              value={command}
              placeholder="my-agent"
              maxLength={DOZO_CUSTOM_AGENT_LIMITS.command}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => setCommand(event.target.value)}
            />
          </Field>
          <Field data-invalid={invalid.has("args") || undefined}>
            <FieldLabel htmlFor={`${id}-args`}>
              <Trans>Arguments, one per line</Trans>
            </FieldLabel>
            <Textarea
              id={`${id}-args`}
              value={args}
              placeholder="--acp"
              rows={2}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              aria-invalid={invalid.has("args") || undefined}
              onChange={(event) => setArgs(event.target.value)}
            />
            {invalid.has("args") ? (
              <FieldError>
                {t`Up to ${DOZO_CUSTOM_AGENT_LIMITS.args} arguments of up to ${DOZO_CUSTOM_AGENT_LIMITS.arg} characters each.`}
              </FieldError>
            ) : null}
          </Field>
          <Field data-invalid={invalid.has("envNames") || undefined}>
            <FieldLabel htmlFor={`${id}-env`}>
              <Trans>Environment variable names</Trans>
            </FieldLabel>
            <Input
              id={`${id}-env`}
              value={envNames}
              placeholder="MY_AGENT_API_KEY"
              spellCheck={false}
              autoCapitalize="characters"
              autoCorrect="off"
              aria-invalid={invalid.has("envNames") || undefined}
              onChange={(event) => setEnvNames(event.target.value)}
            />
            {invalid.has("envNames") ? (
              <FieldError>
                {t`Up to ${DOZO_CUSTOM_AGENT_LIMITS.envNames} names of capital letters, digits and _.`}
              </FieldError>
            ) : (
              <FieldDescription>
                <Trans>Values come from your login shell.</Trans>
              </FieldDescription>
            )}
          </Field>
          {reconnects ? (
            <p className="text-body-sm text-muted-foreground">
              <Trans>Changing the command, arguments or variables means connecting again.</Trans>
            </p>
          ) : null}
          <Field orientation="horizontal">
            <Button type="submit" size="sm" disabled={save.pending || !parsed.success}>
              {custom ? <Trans>Save</Trans> : <Trans>Add</Trans>}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onDone}>
              <Trans>Cancel</Trans>
            </Button>
            {custom ? (
              <Button
                type="button"
                variant="destructive-secondary"
                size="sm"
                className="ms-auto"
                onClick={() => setRemoving(true)}
              >
                <Trash2 aria-hidden data-icon="inline-start" />
                <Trans>Remove</Trans>
              </Button>
            ) : null}
          </Field>
        </FieldGroup>
      </form>
      {removing && tool && custom ? (
        <ConfirmDialog
          title={t`Remove ${tool.name}?`}
          onCancel={() => setRemoving(false)}
          busy={remove.pending}
          confirmLabel={<Trans>Remove</Trans>}
          onConfirm={() => remove.run(custom.id)}
        />
      ) : null}
    </>
  );
}

function CliToolRow({ tool }: { tool: DozoCliTool }) {
  const { t } = useLingui();
  const agent = tool.mode === "agent";
  // An agent on one of the person's computers was turned on in that computer's app: nothing to agree to here.
  const asksConsent = agent && !tool.deviceId;
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  const connect = useToolAction(
    (provider, rpc) =>
      rpc.dozoCliAccounts.connect({
        provider,
        ...(tool.deviceId ? { deviceId: tool.deviceId } : {}),
        ...(asksConsent ? { consent: true } : {}),
        ...(tool.termsRisk ? { termsConsent: true } : {}),
      }),
    t`Could not connect`,
  );
  const add = useToolAction(
    (provider, rpc) => rpc.dozoCliAccounts.addAccount({ provider }),
    t`Could not add the account`,
  );
  return (
    <SettingsRow
      label={
        agent ? (
          <span className="flex items-center gap-2">
            {tool.name}
            <span className="rounded-full border border-border px-2 text-body-sm text-muted-foreground">
              <Trans>Agent</Trans>
            </span>
          </span>
        ) : (
          tool.name
        )
      }
      control={
        <>
          {tool.downloadUrl ? <DownloadLink href={tool.downloadUrl} /> : null}
          {tool.custom && !tool.found ? (
            <span className="text-body-sm text-muted-foreground">
              <Trans>Command not found</Trans>
            </span>
          ) : null}
          {tool.connected || asking || editing || !tool.found ? null : tool.signedIn === false ? (
            <span className="text-body-sm text-muted-foreground">
              <Trans>Not signed in</Trans>
            </span>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={connect.pending}
              onClick={() => (asksConsent ? setAsking(true) : connect.run(tool.provider))}
            >
              <Trans>Connect</Trans>
            </Button>
          )}
          {tool.canAdd && tool.login?.status !== "waiting" ? (
            <Button
              size="sm"
              variant="text"
              disabled={add.pending}
              onClick={() => add.run(tool.provider)}
            >
              <Trans>Add account</Trans>
            </Button>
          ) : null}
          {tool.custom && !editing ? (
            <Button
              size="sm"
              variant="text"
              onClick={() => {
                setAsking(false);
                setEditing(true);
              }}
            >
              <Trans>Edit</Trans>
            </Button>
          ) : null}
        </>
      }
    >
      {editing ? <CustomAgentForm tool={tool} onDone={() => setEditing(false)} /> : null}
      {asking && !tool.connected ? (
        <AgentConsent
          termsRisk={tool.termsRisk === true}
          pending={connect.pending}
          onAgree={() => connect.run(tool.provider)}
          onCancel={() => setAsking(false)}
        />
      ) : null}
      {tool.login ? <LoginSteps tool={tool} /> : null}
    </SettingsRow>
  );
}

/**
 * One row per installed tool with something to do, one per agent that is not installed, with its
 * maker's page, and one per agent of the person's own, which stays to be edited; nothing at all
 * where there is none and no agent may be added.
 */
export function DozoCliAccounts() {
  const { tools: all, canAddAgent } = useCliTools();
  const [adding, setAdding] = useState(false);
  const tools = all.filter(
    (tool) =>
      tool.custom || (tool.found ? !tool.connected || tool.canAdd || tool.login : tool.downloadUrl),
  );
  const add =
    canAddAgent && !adding ? (
      <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
        <Plus aria-hidden data-icon="inline-start" />
        <Trans>Add agent</Trans>
      </Button>
    ) : null;
  // An empty group would draw an empty bordered box under the button.
  if (!tools.length && !adding)
    return add ? (
      <div className="mt-3 flex justify-end" data-testid="dozo-cli-accounts">
        {add}
      </div>
    ) : null;
  return (
    <SettingsGroup className="mt-3" action={add} data-testid="dozo-cli-accounts">
      {tools.map((tool) => (
        <CliToolRow key={`${tool.provider}:${tool.deviceId ?? ""}`} tool={tool} />
      ))}
      {adding ? (
        <SettingsRow label={<Trans>New agent</Trans>}>
          <CustomAgentForm onDone={() => setAdding(false)} />
        </SettingsRow>
      ) : null}
    </SettingsGroup>
  );
}
