import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { DozoEachResult } from "@rakazo/core";
import { dozoEachCounts, dozoStillSelected } from "@rakazo/core";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
  toast,
} from "@rakazo/ui-web";
import { Trash2 } from "lucide-react";
import { useState } from "react";

export type DozoBulkRow = { id: string; label: string; detail?: string };

/** One press over the chosen rows; `offered` says whether it can act on the rows chosen. */
export type DozoBulkChoice = {
  id: string;
  label: string;
  offered: (rowIds: readonly string[]) => boolean;
  remove?: true;
};

/**
 * Several rows chosen with a checkbox each, every one at first, and one action for all of them.
 * An action not offered on the chosen rows is disabled.
 */
export function DozoBulkDialog({
  open,
  onOpenChange,
  title,
  rows,
  choices,
  busy,
  onRun,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  rows: readonly DozoBulkRow[];
  choices: readonly DozoBulkChoice[];
  busy: boolean;
  onRun: (choiceId: string, rowIds: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent size="md">
        <DialogHeader className="px-6 pt-6 pe-14 pb-4">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {open ? <Rows rows={rows} choices={choices} busy={busy} onRun={onRun} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Rows({
  rows,
  choices,
  busy,
  onRun,
}: {
  rows: readonly DozoBulkRow[];
  choices: readonly DozoBulkChoice[];
  busy: boolean;
  onRun: (choiceId: string, rowIds: string[]) => void;
}) {
  const { t } = useLingui();
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(rows.map((row) => row.id)),
  );
  const ids = dozoStillSelected(
    rows.map((row) => row.id),
    selected,
  );
  const count = ids.length;
  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <>
      <div className="rk-scroll min-h-0 space-y-1 overflow-y-auto px-6 pb-4">
        <Label className="flex items-center gap-3 py-1.5 font-normal text-muted-foreground">
          <Checkbox
            checked={count === rows.length}
            indeterminate={count > 0 && count < rows.length}
            disabled={busy}
            onCheckedChange={(on) => setSelected(new Set(on ? rows.map((row) => row.id) : []))}
          />
          {t`${plural(count, { one: "# selected", other: "# selected" })}`}
        </Label>
        {rows.map((row) => (
          <Label
            key={row.id}
            className="flex items-start gap-3 py-1.5 font-normal text-foreground"
            data-testid="dozo-bulk-row"
          >
            <Checkbox
              className="mt-[3px]"
              checked={selected.has(row.id)}
              disabled={busy}
              onCheckedChange={(on) => toggle(row.id, on)}
            />
            <span className="min-w-0">
              <span className="block break-words">{row.label}</span>
              {row.detail ? (
                <span className="block truncate text-body-sm text-muted-foreground">
                  {row.detail}
                </span>
              ) : null}
            </span>
          </Label>
        ))}
      </div>
      <DialogFooter className="mx-0 mb-0">
        {choices.map((choice) => (
          <Button
            key={choice.id}
            variant={choice.remove ? "destructive-secondary" : "outline"}
            disabled={busy || !choice.offered(ids)}
            onClick={() => onRun(choice.id, ids)}
          >
            {choice.remove ? <Trash2 aria-hidden data-icon="inline-start" /> : null}
            {choice.label}
          </Button>
        ))}
      </DialogFooter>
    </>
  );
}

/** One toast for a whole batch: what was done, and what was not and why. */
export function dozoBulkToast(results: readonly DozoEachResult[]) {
  const { done, skipped, closed, refused, failed } = dozoEachCounts(results);
  if (done === results.length) return void toast.success(t`Done`);
  const parts = [
    done ? plural(done, { one: "# done", other: "# done" }) : "",
    skipped ? plural(skipped, { one: "# didn't offer this", other: "# didn't offer this" }) : "",
    closed
      ? plural(closed, { one: "# was no longer waiting", other: "# were no longer waiting" })
      : "",
    refused ? plural(refused, { one: "# was refused", other: "# were refused" }) : "",
    failed
      ? plural(failed, { one: "# could not be changed", other: "# could not be changed" })
      : "",
  ].filter(Boolean);
  (failed || refused ? toast.error : toast)(parts.join(", "));
}
