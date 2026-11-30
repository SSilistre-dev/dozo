import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import {
  formatCalendarSummary,
  isCalendarMimeType,
  parseCalendarSummary,
  stripBidiControls,
} from "@rakazo/core";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays } from "lucide-react";
import type { ComponentProps } from "react";
import { useState } from "react";
import { downloadArtifact, fetchArtifactBytes } from "../lib/pages/artifact-open";
import { useQueryUserId } from "../lib/query/query";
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

function CalendarFileCard({ target, artifactId, name: storedName, mimeType }: Props) {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const [failed, setFailed] = useState(false);
  const name = stripBidiControls(storedName);
  // A stored file never changes, so its event is read once and the query cache keeps the answer.
  const event = useQuery({
    queryKey: ["dozo-calendar-event", userId, target, artifactId],
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    queryFn: async () => {
      const bytes = await fetchArtifactBytes(target, artifactId);
      const parsed = parseCalendarSummary(new TextDecoder().decode(bytes));
      return parsed ? formatCalendarSummary(parsed, i18n.locale || "en") : "";
    },
  });
  const summary = event.data ?? "";

  return (
    <div>
      <button
        type="button"
        aria-label={t`Download ${name}`}
        onClick={() => {
          setFailed(false);
          void downloadArtifact(target, artifactId, storedName, mimeType).catch(() =>
            setFailed(true),
          );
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
