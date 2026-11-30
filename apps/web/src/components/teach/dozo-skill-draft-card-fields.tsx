// The draft card's text fields: the ones above the pictures, and the notes below them.
import { Trans } from "@lingui/react/macro";
import type { DozoTeachValue, SkillPlaybook } from "@rakazo/contracts";
import { Input, Label, Textarea } from "@rakazo/ui-web";
import type { Choice } from "./dozo-skill-draft-card-support";
import { TeachValueRow } from "./dozo-teach-value-row";

function fieldLabel(id: string, title: React.ReactNode) {
  return (
    <Label htmlFor={id} className="mt-3 mb-1 text-body-sm font-normal text-muted-foreground">
      {title}
    </Label>
  );
}

export function SkillDraftFields({
  id,
  busy,
  name,
  setName,
  playbook,
  setPlaybook,
  values,
  choiceOf,
  setChoice,
}: {
  id: string;
  busy: boolean;
  name: string;
  setName: (name: string) => void;
  playbook: SkillPlaybook;
  setPlaybook: (playbook: SkillPlaybook) => void;
  values: DozoTeachValue[];
  choiceOf: (value: DozoTeachValue) => Choice;
  setChoice: (placeholder: string, choice: Choice) => void;
}) {
  return (
    <>
      {fieldLabel(`${id}-name`, <Trans>Name</Trans>)}
      <Input
        id={`${id}-name`}
        disabled={busy}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      {fieldLabel(`${id}-when`, <Trans>When to use</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-when`}
        value={playbook.whenToUse}
        onChange={(event) => setPlaybook({ ...playbook, whenToUse: event.target.value })}
        rows={2}
      />
      {fieldLabel(`${id}-inputs`, <Trans>Inputs</Trans>)}
      {values.length ? (
        <div id={`${id}-inputs`} className="flex flex-col gap-2">
          {values.map((value) => (
            <TeachValueRow
              key={value.placeholder}
              value={value}
              choice={choiceOf(value)}
              busy={busy}
              onChange={(choice) => setChoice(value.placeholder, choice)}
            />
          ))}
        </div>
      ) : (
        <Textarea
          disabled={busy}
          id={`${id}-inputs`}
          value={playbook.inputs.join("\n")}
          onChange={(event) =>
            setPlaybook({
              ...playbook,
              inputs: event.target.value.split("\n"),
            })
          }
          rows={2}
        />
      )}
      {fieldLabel(`${id}-steps`, <Trans>Steps</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-steps`}
        value={playbook.steps.join("\n")}
        onChange={(event) =>
          setPlaybook({
            ...playbook,
            steps: event.target.value.split("\n"),
          })
        }
        rows={5}
      />
    </>
  );
}

export function SkillDraftNotes({
  id,
  busy,
  playbook,
  setPlaybook,
}: {
  id: string;
  busy: boolean;
  playbook: SkillPlaybook;
  setPlaybook: (playbook: SkillPlaybook) => void;
}) {
  return (
    <>
      {fieldLabel(`${id}-check`, <Trans>How to check</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-check`}
        value={playbook.howToCheck}
        onChange={(event) => setPlaybook({ ...playbook, howToCheck: event.target.value })}
        rows={2}
      />
      {fieldLabel(`${id}-return`, <Trans>What to return</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-return`}
        value={playbook.whatToReturn}
        onChange={(event) => setPlaybook({ ...playbook, whatToReturn: event.target.value })}
        rows={2}
      />
      {fieldLabel(`${id}-approval`, <Trans>Approval boundaries</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-approval`}
        value={playbook.approvalBoundaries}
        onChange={(event) => setPlaybook({ ...playbook, approvalBoundaries: event.target.value })}
        rows={2}
      />
      {fieldLabel(`${id}-failure`, <Trans>Failure handling</Trans>)}
      <Textarea
        disabled={busy}
        id={`${id}-failure`}
        value={playbook.failureHandling}
        onChange={(event) => setPlaybook({ ...playbook, failureHandling: event.target.value })}
        rows={2}
      />
    </>
  );
}
