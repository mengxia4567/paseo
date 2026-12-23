import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import {
  checkAndroidUpdate,
  checkWebUpdate,
  type AndroidUpdate,
  type PersonalUpdate,
} from "./personal-release";

type Update = (PersonalUpdate & { platform: "web" }) | (AndroidUpdate & { platform: "android" });

type UpdateState =
  | { status: "idle" | "checking" | "current" | "checkError" }
  | { status: "available"; update: Update }
  | { status: "downloading"; percent: number; update: AndroidUpdate }
  | { status: "downloadError" | "installError"; update: AndroidUpdate }
  | { status: "ready" | "permission" | "installing"; update: AndroidUpdate; apkUri: string }
  | { status: "opened"; update: AndroidUpdate };

export function PersonalUpdateRow({
  platform,
  build,
}: {
  platform: "web" | "android";
  build: number;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  const busy = useRef(false);
  const downloadGeneration = useRef(0);

  const check = useCallback(async () => {
    setState({ status: "checking" });
    try {
      const update: Update | null =
        platform === "web"
          ? await checkWebUpdate(build).then((value) => value && { ...value, platform })
          : await checkAndroidUpdate(build).then((value) => value && { ...value, platform });
      setState(update ? { status: "available", update } : { status: "current" });
    } catch {
      setState({ status: "checkError" });
    }
  }, [build, platform]);

  const download = useCallback(async (update: AndroidUpdate) => {
    const generation = ++downloadGeneration.current;
    setState({ status: "downloading", percent: 0, update });
    try {
      const { downloadAndroidUpdate } = await import("./android-install");
      const apkUri = await downloadAndroidUpdate(update, (percent) => {
        if (downloadGeneration.current !== generation) return;
        setState({ status: "downloading", percent, update });
      });
      if (downloadGeneration.current !== generation) return;
      setState({ status: "ready", update, apkUri });
    } catch (error) {
      if (downloadGeneration.current !== generation) return;
      if (error instanceof Error && error.name === "AndroidUpdateCancelledError") {
        setState({ status: "available", update: { ...update, platform: "android" } });
        return;
      }
      setState({ status: "downloadError", update });
    }
  }, []);

  const cancelDownload = useCallback(async () => {
    downloadGeneration.current += 1;
    const { cancelAndroidUpdate } = await import("./android-install");
    await cancelAndroidUpdate();
    setState((current) =>
      current.status === "downloading"
        ? { status: "available", update: { ...current.update, platform: "android" } }
        : current,
    );
  }, []);

  const install = useCallback(async (update: AndroidUpdate, apkUri: string) => {
    setState({ status: "installing", update, apkUri });
    try {
      const { installAndroidUpdate } = await import("./android-install");
      const openedInstaller = await installAndroidUpdate(update, apkUri);
      setState(
        openedInstaller ? { status: "opened", update } : { status: "permission", update, apkUri },
      );
    } catch {
      setState({ status: "installError", update });
    }
  }, []);

  const pressAction = useCallback(async () => {
    if (state.status === "downloading") {
      await cancelDownload();
      return;
    }
    if (busy.current) return;
    busy.current = true;
    try {
      switch (state.status) {
        case "available":
          if (state.update.platform === "web") {
            window.location.reload();
          } else {
            await download(state.update);
          }
          break;
        case "downloadError":
        case "installError":
          await download(state.update);
          break;
        case "ready":
        case "permission":
          await install(state.update, state.apkUri);
          break;
        case "opened":
          await check();
          break;
        default:
          await check();
      }
    } finally {
      busy.current = false;
    }
  }, [cancelDownload, check, download, install, state]);

  let hint: string | undefined;
  let label = t("settings.about.personalUpdates.check");
  let disabled = false;
  let failed = false;
  switch (state.status) {
    case "checking":
      label = t("settings.about.updates.checking");
      disabled = true;
      break;
    case "current":
      hint = t("settings.about.personalUpdates.current");
      break;
    case "checkError":
      hint = t("settings.about.personalUpdates.checkError");
      failed = true;
      break;
    case "available":
      hint = t("settings.about.personalUpdates.available", { version: state.update.version });
      label =
        state.update.platform === "web"
          ? t("settings.about.personalUpdates.reload")
          : t("settings.about.updates.download");
      break;
    case "downloading":
      hint = t("settings.about.personalUpdates.progress", { percent: state.percent });
      label = t("settings.about.updates.downloading");
      disabled = true;
      break;
    case "downloadError":
    case "installError":
      hint = t(`settings.about.personalUpdates.${state.status}`);
      label = t("settings.about.updates.download");
      failed = true;
      break;
    case "permission":
      hint = t("settings.about.personalUpdates.permission");
      label = t("settings.about.updates.installConfirm");
      break;
    case "opened":
      hint = t("settings.about.personalUpdates.installerOpened");
      label = t("settings.about.personalUpdates.check");
      break;
    case "ready":
      hint = t("settings.about.updates.readyToInstall", { version: state.update.version });
      label = t("settings.about.updates.installConfirm");
      break;
    case "installing":
      label = t("settings.about.updates.installing");
      disabled = true;
      break;
  }

  return (
    <SettingsRow
      label={t("settings.about.updates.label")}
      hint={failed ? undefined : hint}
      error={failed ? hint : undefined}
      testID="personal-update-row"
    >
      <View style={styles.actions}>
        {state.status === "downloading" ? (
          <Button variant="secondary" onPress={cancelDownload} testID="personal-update-cancel">
            {t("settings.about.personalUpdates.cancel")}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          disabled={disabled}
          onPress={pressAction}
          testID="personal-update-action"
        >
          {label}
        </Button>
      </View>
    </SettingsRow>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: "row",
    gap: 8,
  },
});
