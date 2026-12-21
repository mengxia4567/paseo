import type { AppUpdateCheckResult, AppUpdateInstallResult } from "./app-update-service.js";
import type { AppReleaseChannel, AppUpdateCheckIntent } from "./app-update-types.js";
import { isPersonalMacVersion } from "./personal-mac-release.js";

/**
 * Chooses the updater for the running build. Personal Mac builds use the
 * personal release manifest and installer; every other build stays on the
 * official electron-updater path and its result/error contract.
 */
export async function checkDesktopAppUpdate({
  currentVersion,
  getReleaseChannel,
  intent,
}: {
  currentVersion: string;
  getReleaseChannel: () => Promise<AppReleaseChannel>;
  intent: AppUpdateCheckIntent;
}): Promise<AppUpdateCheckResult> {
  if (isPersonalMacVersion(currentVersion)) {
    const { checkPersonalMacAppUpdate } = await import("./personal-mac-updater.js");
    return checkPersonalMacAppUpdate(currentVersion);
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
  if (isPersonalMacVersion(currentVersion)) {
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
  if (!isPersonalMacVersion(currentVersion)) {
    return { cancelled: false };
  }
  const { cancelPersonalMacAppUpdateDownload } = await import("./personal-mac-updater.js");
  return { cancelled: cancelPersonalMacAppUpdateDownload() };
}
