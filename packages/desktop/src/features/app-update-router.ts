import { isPersonalReleaseVersion } from "@getpaseo/protocol/personal-release-version";
import type { AppUpdateCheckResult, AppUpdateInstallResult } from "./app-update-service.js";
import type { AppReleaseChannel, AppUpdateCheckIntent } from "./app-update-types.js";

function isPersonalMacBuild(currentVersion: string): boolean {
  return process.platform === "darwin" && isPersonalReleaseVersion(currentVersion);
}

/**
 * Chooses the updater for the running build. Personal Mac builds use the
 * personal release manifest and installer; every other build stays on the
 * official electron-updater path and its result/error contract.
 */
export async function checkDesktopAppUpdate({
  currentVersion,
  getReleaseChannel,
  intent,
  signal,
}: {
  currentVersion: string;
  getReleaseChannel: () => Promise<AppReleaseChannel>;
  intent: AppUpdateCheckIntent;
  signal?: AbortSignal;
}): Promise<AppUpdateCheckResult> {
  if (isPersonalMacBuild(currentVersion)) {
    const { checkPersonalMacAppUpdate } = await import("./personal-mac-updater.js");
    return signal
      ? checkPersonalMacAppUpdate(currentVersion, { signal })
      : checkPersonalMacAppUpdate(currentVersion);
  }
  const { checkForAppUpdate } = await import("./auto-updater.js");
  return checkForAppUpdate({
    currentVersion,
    releaseChannel: await getReleaseChannel(),
    intent,
  });
}

export async function installDesktopAppUpdate({
  currentVersion,
  getReleaseChannel,
  onBeforeQuit,
}: {
  currentVersion: string;
  getReleaseChannel: () => Promise<AppReleaseChannel>;
  onBeforeQuit?: () => Promise<void>;
}): Promise<AppUpdateInstallResult> {
  if (isPersonalMacBuild(currentVersion)) {
    const { downloadAndInstallPersonalMacAppUpdate } = await import("./personal-mac-updater.js");
    return downloadAndInstallPersonalMacAppUpdate({ currentVersion, onBeforeQuit });
  }
  const { downloadAndInstallUpdate } = await import("./auto-updater.js");
  return downloadAndInstallUpdate(
    { currentVersion, releaseChannel: await getReleaseChannel() },
    onBeforeQuit,
  );
}

export async function cancelDesktopAppUpdateDownload(
  currentVersion: string,
): Promise<{ cancelled: boolean }> {
  if (!isPersonalMacBuild(currentVersion)) {
    return { cancelled: false };
  }
  const { cancelPersonalMacAppUpdateDownload } = await import("./personal-mac-updater.js");
  return { cancelled: cancelPersonalMacAppUpdateDownload() };
}
