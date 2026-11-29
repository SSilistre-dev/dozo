import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import { formatCalendarSummary, isCalendarMimeType, parseCalendarSummary } from "@rakazo/core";
import { CalendarDays } from "lucide-react";
import type { ComponentProps } from "react";
import { useEffect, useState } from "react";
import { downloadArtifact, fetchArtifactBytes } from "../lib/pages/artifact-open";
import { ArtifactFileCard as UpstreamArtifactFileCard } from "./messages/ArtifactFileCard";

type Props = ComponentProps<typeof UpstreamArtifactFileCard>;

/** The chat's file card, with a calendar file shown as its event and a tap that downloads it. */
export function ArtifactFileCard(props: Props) {
  return isCalendarMimeType(props.mimeType) ? (
    <CalendarFileCard {...props} />
  ) : (
    <UpstreamArtifactFileCard {...props} />
  );
}

function CalendarFileCard({ target, artifactId, name, mimeType }: Props) {
  const { t } = useLingui();
  const [summary, setSummary] = useState("");
  const [failed, setFailed] = useState(false);
  const targetBotId = "botId" in target ? target.botId : undefined;
  const targetGroupId = "groupId" in target ? target.groupId : undefined;

  useEffect(() => {
    let cancelled = false;
    const artifactTarget =
      targetBotId !== undefined ? { botId: targetBotId } : { groupId: targetGroupId! };
    void fetchArtifactBytes(artifactTarget, artifactId)
      .then((bytes) => {
        const parsed = parseCalendarSummary(new TextDecoder().decode(bytes));
        if (!cancelled && parsed) setSummary(formatCalendarSummary(parsed, i18n.locale || "en"));
      })
      .catch(() => {
        // The card still downloads; only its event line is missing.
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId, targetBotId, targetGroupId]);

  return (
    <div>
      <button
        type="button"
        aria-label={t`Download ${name}`}
        onClick={() => {
          setFailed(false);
          void downloadArtifact(target, artifactId, name, mimeType).catch(() => setFailed(true));
        }}
        className="flex min-w-[280px] max-w-full items-center gap-3 rounded-2xl bg-card px-4 py-3 text-start text-foreground hover:bg-accent"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-muted text-foreground">
          <CalendarDays size={21} strokeWidth={1.8} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-body font-medium">{name}</span>
          {summary ? (
            <span className="mt-0.5 block truncate text-body-sm text-muted-foreground">
              {summary}
            </span>
          ) : null}
        </span>
      </button>
      {failed ? (
        <div role="alert" className="mt-2 text-start text-body-sm text-destructive">
          {t`Could not download ${name}. Try again.`}
        </div>
      ) : null}
    </div>
  );
}
