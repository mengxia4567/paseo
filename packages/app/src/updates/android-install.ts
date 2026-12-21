import * as FileSystem from "expo-file-system/legacy";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { AndroidUpdate } from "./personal-release";

interface PersonalUpdateInstaller {
  verify(sha256: string, versionCode: number): Promise<void>;
  install(): Promise<boolean>;
}

interface ActiveAndroidDownload {
  build: number;
  cancelled: boolean;
  download: FileSystem.DownloadResumable;
  uri: string;
}

export class AndroidUpdateCancelledError extends Error {
  constructor() {
    super("Update download cancelled");
    this.name = "AndroidUpdateCancelledError";
  }
}

let activeDownload: ActiveAndroidDownload | null = null;

function getInstaller(): PersonalUpdateInstaller {
  const installer = requireOptionalNativeModule<PersonalUpdateInstaller>("PaseoPersonalUpdate");
  if (!installer) throw new Error("Personal update installer is unavailable");
  return installer;
}

function apkUri(): string {
  if (!FileSystem.cacheDirectory) throw new Error("APK cache is unavailable");
  return `${FileSystem.cacheDirectory}paseo-personal-update.apk`;
}

async function deletePartialApk(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true });
}

export async function cancelAndroidUpdate(): Promise<void> {
  const current = activeDownload;
  if (!current) return;
  current.cancelled = true;
  try {
    await current.download.pauseAsync();
  } catch {
    // Pause is best-effort; cancel and delete still run.
  }
  try {
    await current.download.cancelAsync();
  } catch {
    // The download may already have finished; late completion is ignored below.
  }
  await deletePartialApk(current.uri);
}

export async function downloadAndroidUpdate(
  update: AndroidUpdate,
  onProgress: (percent: number) => void,
): Promise<void> {
  const installer = getInstaller();
  const uri = apkUri();
  if (activeDownload) throw new Error("An update is already downloading");
  const download = FileSystem.createDownloadResumable(update.url, uri, {}, (progress) => {
    onProgress(Math.min(100, Math.floor((progress.totalBytesWritten / update.size) * 100)));
  });
  const current: ActiveAndroidDownload = {
    build: update.build,
    cancelled: false,
    download,
    uri,
  };
  activeDownload = current;
  try {
    await deletePartialApk(uri);
    const result = await download.downloadAsync();
    if (current.cancelled) throw new AndroidUpdateCancelledError();
    if (result?.status !== 200) throw new Error("APK download failed");
    await installer.verify(update.sha256, 100_000_000 + update.build);
    if (current.cancelled) throw new AndroidUpdateCancelledError();
  } catch (error) {
    await deletePartialApk(uri);
    if (current.cancelled) throw new AndroidUpdateCancelledError();
    throw error;
  } finally {
    if (activeDownload === current) activeDownload = null;
  }
}

export async function installAndroidUpdate(update: AndroidUpdate): Promise<boolean> {
  const installer = getInstaller();
  await installer.verify(update.sha256, 100_000_000 + update.build);
  return installer.install();
}
