import * as FileSystem from "expo-file-system/legacy";
import { requireOptionalNativeModule } from "expo-modules-core";
import { personalAndroidVersionCode } from "@getpaseo/protocol/personal-release-version";
import type { AndroidUpdate } from "./personal-release";

interface PersonalUpdateInstaller {
  verifyAndInstall(apkPath: string, sha256: string, versionCode: number): Promise<boolean>;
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

const UPDATE_CACHE_PREFIX = "paseo-personal-update-";
let activeDownload: ActiveAndroidDownload | null = null;
let downloadSequence = 0;

function getInstaller(): PersonalUpdateInstaller {
  const installer = requireOptionalNativeModule<PersonalUpdateInstaller>("PaseoPersonalUpdate");
  if (!installer) throw new Error("Personal update installer is unavailable");
  return installer;
}

function createUpdateCacheUri(build: number): string {
  if (!FileSystem.cacheDirectory) throw new Error("APK cache is unavailable");
  downloadSequence += 1;
  const nonce = Math.random().toString(16).slice(2, 10);
  return `${FileSystem.cacheDirectory}${UPDATE_CACHE_PREFIX}${build}-${Date.now()}-${downloadSequence}-${nonce}.apk`;
}

async function deletePartialApk(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true });
}

async function pruneStaleUpdateApks(): Promise<void> {
  if (!FileSystem.cacheDirectory) return;
  try {
    const entries = await FileSystem.readDirectoryAsync(FileSystem.cacheDirectory);
    const stale = entries.filter(
      (entry) => entry.startsWith(UPDATE_CACHE_PREFIX) && entry.endsWith(".apk"),
    );
    await Promise.all(
      stale.map((entry) =>
        deletePartialApk(`${FileSystem.cacheDirectory}${entry}`).catch(() => undefined),
      ),
    );
  } catch {
    // Cache pruning is best-effort; the current download still uses a unique path.
  }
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
  await deletePartialApk(current.uri).catch(() => undefined);
}

export async function downloadAndroidUpdate(
  update: AndroidUpdate,
  onProgress: (percent: number) => void,
): Promise<string> {
  getInstaller();
  if (activeDownload) throw new Error("An update is already downloading");
  await pruneStaleUpdateApks();
  const uri = createUpdateCacheUri(update.build);
  const download = FileSystem.createDownloadResumable(update.url, uri, {}, (progress) => {
    if (activeDownload?.cancelled) return;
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
    const result = await download.downloadAsync();
    if (current.cancelled) throw new AndroidUpdateCancelledError();
    if (result?.status !== 200) throw new Error("APK download failed");
    return uri;
  } catch (error) {
    await deletePartialApk(uri).catch(() => undefined);
    if (current.cancelled) throw new AndroidUpdateCancelledError();
    throw error;
  } finally {
    if (activeDownload === current) activeDownload = null;
  }
}

export async function installAndroidUpdate(
  update: AndroidUpdate,
  apkUri: string,
): Promise<boolean> {
  const installer = getInstaller();
  const versionCode = personalAndroidVersionCode(update.build);
  try {
    // The native side copies and verifies the APK into private storage before
    // opening the installer, so no replaceable path is exposed after validation.
    const installerOpened = await installer.verifyAndInstall(apkUri, update.sha256, versionCode);
    if (installerOpened) {
      await deletePartialApk(apkUri).catch(() => undefined);
    }
    return installerOpened;
  } catch (error) {
    await deletePartialApk(apkUri).catch(() => undefined);
    throw error;
  }
}
