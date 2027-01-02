import { useLingui } from "@lingui/react/macro";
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
import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { NativeSymbol } from "../components/native/native-symbol";
import { SettingsFooter, SettingsGroup, SettingsRow } from "../components/settings/settings-group";
import { errorText } from "../lib/api/user-error";
import { shareLocalFile } from "../lib/artifacts/artifact-open";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { rpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

/** A picked file's cache copy and the computer state it is sent under. */
type Upload = { uri: string; name: string; status: ComputerStatus };

/** Writes downloaded bytes to a cache file and opens the share sheet to save or send it. */
async function shareDownload(name: string, mimeType: string, contentBase64: string) {
  const downloads = new Directory(Paths.cache, "computer-files");
  downloads.create({ intermediates: true, idempotent: true });
  // Only the latest download is kept: an earlier share is done.
  const file = new File(downloads, "download");
  file.create({ overwrite: true });
  file.writeSync(contentBase64, { encoding: "base64" });
  await shareLocalFile(file.uri, mimeType, name);
}

/**
 * A bot's computer files: one folder, or one file's preview, per screen. Read when shown, on pull
 * to refresh and on return to the app. A stopped computer still lists and shows text from its
 * saved home; download, upload and pictures need it running.
 */
export default function DozoComputerFiles() {
  const params = useLocalSearchParams<{ botId: string; path?: string; file?: string }>();
  const { botId, file } = params;
  const path = params.path ?? COMPUTER_FILES_ROOT;
  const { t } = useLingui();
  const router = useRouter();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const statusRead = rpcQuery("computer/status", { botId });
  const statusQuery = useScreenQuery(statusRead);
  const status = statusQuery.data;
  const listRead = rpcQuery("computer/files", { botId, path });
  const list = useScreenQuery(listRead, { enabled: !file });
  const running = status?.state === "running";
  const upload = useSave({
    // The server takes an upload only from the person controlling the computer. Someone already
    // in control uploads under it; anyone else takes control for it and hands that back after.
    save: async ({ uri, name, status: shown }: Upload, send) => {
      const copy = new File(uri);
      const input = {
        botId,
        path: computerFileChild(path, name),
        contentBase64: await copy.base64(),
      };
      // The picker's copy goes once read; the cache is the system's to clear if this fails.
      await bestEffort("remove the picked file's copy", (async () => copy.delete())());
      if (shown.controlLeaseId) return send("computer/uploadFile", input);
      const { leaseId } = await send("computer/takeover", { botId });
      try {
        return await send("computer/uploadFile", input);
      } finally {
        await bestEffort(
          "hand back control after an upload",
          send("computer/release", { botId, leaseId }),
        );
      }
    },
    stale: [listRead.queryKey, statusRead.queryKey],
    onFailed: (error, { name }) => {
      Alert.alert(t`Could not upload ${name}. Try again.`, errorText(error, ""));
    },
  });
  const download = useSave({
    save: (target: string, send) => send("computer/downloadFile", { botId, path: target }),
    onSaved: ({ contentBase64 }, target) =>
      shareDownload(
        computerFileName(target),
        computerFileImageType(target) ?? "application/octet-stream",
        contentBase64,
      ),
    onFailed: (error, target) => {
      const name = computerFileName(target);
      Alert.alert(t`Could not download ${name}. Try again.`, errorText(error, ""));
    },
  });

  async function chooseUpload(shown: ComputerStatus) {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
    if (picked.canceled) return;
    // Not canceled means one file: the picker allows no more.
    const asset = picked.assets[0]!;
    const run = () => upload.run({ uri: asset.uri, name: asset.name, status: shown });
    // A bot at work on the computer loses it for the upload, so the person agrees first.
    if (shown.controlLeaseId || !shown.busyBotName) return run();
    const name = shown.busyBotName;
    Alert.alert(t`${name} is working`, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Take control`, onPress: run },
    ]);
  }

  useScreenHeader({
    title: file
      ? computerFileName(file)
      : path === COMPUTER_FILES_ROOT
        ? t`Computer files`
        : computerFileName(path),
    action:
      file && running
        ? { label: t`Download`, busy: download.pending, onPress: () => download.run(file) }
        : !file && status?.state === "running" && !status.controlledByOther
          ? { label: t`Upload`, busy: upload.pending, onPress: () => void chooseUpload(status) }
          : null,
  });

  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={
          file ? undefined : (
            <RefreshControl
              refreshing={list.isRefetching}
              onRefresh={() => {
                void list.refetch();
                void statusQuery.refetch();
              }}
            />
          )
        }
      >
        {file ? (
          <Preview botId={botId} path={file} status={status} />
        ) : list.isError ? (
          <SettingsFooter>{errorText(list.error, t`Could not load`)}</SettingsFooter>
        ) : !list.data ? null : !list.data.length ? (
          <SettingsFooter>{t`No files`}</SettingsFooter>
        ) : (
          <SettingsGroup>
            {computerFileRows(list.data).map((entry) => {
              const folder = entry.kind === "dir";
              return (
                <SettingsRow
                  key={entry.path}
                  accessibilityRole="button"
                  title={computerFileName(entry.path)}
                  value={folder ? undefined : formatFileSize(entry.size)}
                  chevron={folder ? "right" : undefined}
                  leading={
                    <NativeSymbol
                      ios={folder ? "folder" : "doc"}
                      android={folder ? "folder-outline" : "document-outline"}
                      color={native.secondaryLabel}
                    />
                  }
                  onPress={() =>
                    router.push({
                      pathname: "/dozo-computer-files",
                      params: folder ? { botId, path: entry.path } : { botId, file: entry.path },
                    })
                  }
                />
              );
            })}
          </SettingsGroup>
        )}
      </ScrollView>
    </SafeAreaView>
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
  const styles = useThemedStyles(createStyles);
  const imageType = computerFileImageType(path);
  const running = status?.state === "running";
  const image = useScreenQuery(rpcQuery("computer/downloadFile", { botId, path }), {
    enabled: Boolean(imageType) && running,
    onFocus: false,
  });
  const text = useScreenQuery(rpcQuery("computer/readFile", { botId, path }), {
    enabled: !imageType,
  });
  if (!imageType) {
    if (text.data)
      return (
        <Text selectable style={styles.text}>
          {text.data.content}
        </Text>
      );
    if (!text.isError) return null;
    return (
      <SettingsFooter>
        {errorCode(text.error) === "BAD_REQUEST"
          ? t`No preview for this file type.`
          : errorText(text.error, t`Could not load`)}
      </SettingsFooter>
    );
  }
  if (!status) return null;
  if (!running)
    return (
      <SettingsFooter>
        {status.state === "suspended" ? t`Computer is asleep` : t`Computer is stopped`}
      </SettingsFooter>
    );
  if (image.data)
    return (
      <Image
        accessibilityLabel={computerFileName(path)}
        source={{ uri: `data:${imageType};base64,${image.data.contentBase64}` }}
        contentFit="contain"
        cachePolicy="none"
        style={styles.image}
      />
    );
  if (!image.isError) return null;
  return <SettingsFooter>{errorText(image.error, t`Could not load`)}</SettingsFooter>;
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { width: "100%", padding: 20, paddingBottom: 40 },
    image: { width: "100%", aspectRatio: 1 },
    text: {
      color: native.label,
      fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
      fontSize: 13,
    },
  });
}
