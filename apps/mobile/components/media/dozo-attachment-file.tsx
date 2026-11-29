import { useLingui } from "@lingui/react/macro";
import {
  formatCalendarSummary,
  isCalendarMimeType,
  parseCalendarSummary,
  stripBidiControls,
} from "@rakazo/core";
import type { ComponentProps } from "react";
import { useEffect, useState } from "react";
import { Alert, Pressable, Text } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { openMobileArtifact, textMobileArtifact } from "../../lib/artifacts/artifact-open";
import { AttachmentFile as UpstreamAttachmentFile } from "./attachment-file";

type Props = ComponentProps<typeof UpstreamAttachmentFile>;

/** The chat's file row, with a calendar file shown as its event and opened in the calendar flow. */
export function AttachmentFile(props: Props) {
  return isCalendarMimeType(props.attachment.mimeType ?? "") ? (
    <CalendarAttachmentFile {...props} />
  ) : (
    <UpstreamAttachmentFile {...props} />
  );
}

function CalendarAttachmentFile({
  attachment,
  target,
  color,
  secondaryColor,
  pressableProps,
}: Props) {
  const { i18n, t } = useLingui();
  const { artifactId, name = t`File` } = attachment;
  const [summary, setSummary] = useState("");
  const botId = "botId" in target ? target.botId : undefined;
  const groupId = "groupId" in target ? target.groupId : undefined;

  useEffect(() => {
    if (!artifactId) return;
    let cancelled = false;
    const artifactTarget = botId !== undefined ? { botId } : { groupId: groupId! };
    void textMobileArtifact(artifactTarget, artifactId, "text/calendar")
      .then((text) => {
        const parsed = parseCalendarSummary(text);
        if (!cancelled && parsed) setSummary(formatCalendarSummary(parsed, i18n.locale));
      })
      .catch(() => {
        // The row still opens; only its event line is missing.
      });
    return () => {
      cancelled = true;
    };
  }, [artifactId, botId, groupId, i18n.locale]);

  return (
    <Pressable
      {...pressableProps}
      onPress={() => {
        if (!artifactId) return;
        void openMobileArtifact(target, artifactId, name, "text/calendar").catch((error) =>
          Alert.alert(t`Could not open file`, errorText(error, t`Try again.`)),
        );
      }}
    >
      <Text style={{ color, fontSize: 15 }}>📅 {stripBidiControls(name)}</Text>
      {summary ? (
        <Text style={{ color: secondaryColor, marginTop: 4, fontSize: 13 }}>{summary}</Text>
      ) : null}
    </Pressable>
  );
}
