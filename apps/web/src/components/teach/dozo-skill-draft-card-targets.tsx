// The pictures of the clicks a skill was taught with, each removable and optionally named.
import { Trans, useLingui } from "@lingui/react/macro";
import type { DozoTeachTarget, SkillPlaybook } from "@rakazo/contracts";
import { Button, Input, Label, Switch } from "@rakazo/ui-web";
import { XIcon } from "lucide-react";
import { LABEL_MAX, plainLabel } from "./dozo-skill-draft-card-support";

export function SkillDraftTargets({
  targets,
  playbook,
  busy,
  nameSteps,
  naming,
  labels,
  setLabels,
  onRemove,
  turnNameSteps,
}: {
  targets: DozoTeachTarget[];
  playbook: SkillPlaybook;
  busy: boolean;
  nameSteps: boolean;
  naming: boolean;
  labels: Record<string, string>;
  setLabels: (update: (current: Record<string, string>) => Record<string, string>) => void;
  onRemove: (target: string) => void;
  turnNameSteps: (on: boolean) => void;
}) {
  const { t } = useLingui();
  return targets.length ? (
    <>
      <div className="mt-3 flex flex-wrap gap-3">
        {targets.map((target) => {
          // What the button removes: the step the picture belongs to.
          const label = playbook.steps[target.step] ?? "";
          return (
            <figure
              key={target.id}
              data-testid="skill-draft-target"
              className="relative m-0 flex w-40 flex-col gap-1"
            >
              <img
                src={target.image}
                alt=""
                className="block h-auto max-h-24 w-auto max-w-40 rounded-md border border-border object-contain"
              />
              <Button
                variant="secondary"
                size="icon-xs"
                aria-label={t`Remove ${label}`}
                disabled={busy}
                className="absolute -top-2 -right-2 rounded-full border border-border"
                onClick={() => onRemove(target.id)}
              >
                <XIcon className="size-3" />
              </Button>
              {nameSteps && !naming ? (
                <Input
                  aria-label={label}
                  disabled={busy}
                  value={labels[target.id] ?? ""}
                  maxLength={LABEL_MAX}
                  size="sm"
                  className="text-body-sm"
                  onChange={(event) =>
                    setLabels((current) => ({
                      ...current,
                      [target.id]: plainLabel(event.target.value),
                    }))
                  }
                />
              ) : null}
            </figure>
          );
        })}
      </div>
      <Label className="mt-2 flex items-center gap-2 text-body-sm font-normal text-muted-foreground">
        <Switch
          size="sm"
          checked={nameSteps}
          disabled={busy || naming}
          onCheckedChange={turnNameSteps}
        />
        <Trans>Send these images to the model to name the steps</Trans>
      </Label>
    </>
  ) : null;
}
