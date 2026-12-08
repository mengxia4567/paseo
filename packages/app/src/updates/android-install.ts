import * as FileSystem from "expo-file-system/legacy";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { AndroidUpdate } from "./personal-release";

interface PersonalUpdateInstaller {
  verify(sha256: string, versionCode: number): Promise<void>;
  install(): Promise<boolean>;
}

let downloadingBuild: number | null = null;

function getInstaller(): PersonalUpdateInstaller {
  const installer = requireOptionalNativeModule<PersonalUpdateInstaller>("PaseoPersonalUpdate");
  if (!installer) throw new Error("Personal update installer is unavailable");
  return installer;
}

export async function downloadAndroidUpdate(
  update: AndroidUpdate,
  onProgress: (percent: number) => void,
): Promise<void> {
  const installer = getInstaller();
  if (!FileSystem.cacheDirectory) throw new Error("APK cache is unavailable");
  if (downloadingBuild !== null) throw new Error("An update is already downloading");
  const uri = `${FileSystem.cacheDirectory}paseo-personal-update.apk`;
  const download = FileSystem.createDownloadResumable(update.url, uri, {}, (progress) => {
    onProgress(Math.min(100, Math.floor((progress.totalBytesWritten / update.size) * 100)));
  });
  downloadingBuild = update.build;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
    const result = await download.downloadAsync();
    if (result?.status !== 200) throw new Error("APK download failed");
    await installer.verify(update.sha256, 100_000_000 + update.build);
  } catch (error) {
    await FileSystem.deleteAsync(uri, { idempotent: true });
    throw error;
  } finally {
    downloadingBuild = null;
  }
}

export async function installAndroidUpdate(update: AndroidUpdate): Promise<boolean> {
  const installer = getInstaller();
  await installer.verify(update.sha256, 100_000_000 + update.build);
  return installer.install();
}
