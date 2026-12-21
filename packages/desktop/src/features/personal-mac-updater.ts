import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream, existsSync, type WriteStream } from "node:fs";
import { access, chmod, mkdir, rm, writeFile } from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import https from "node:https";
import path from "node:path";
import { app } from "electron";
import log from "electron-log/main";
import type {
  AppUpdateCheckResult,
  AppUpdateDownloadProgress,
  AppUpdateInstallResult,
} from "./app-update-service.js";
import { broadcastDownloadProgress } from "./auto-updater.js";
import {
  buildMacUpdateInstallerScript,
  lipoArchForNodeArch,
  resolveMacBundlePath,
} from "./personal-mac-install.js";
import { checkPersonalMacRelease, type PersonalMacUpdate } from "./personal-mac-release.js";

export { isPersonalMacVersion } from "./personal-mac-release.js";

const DOWNLOAD_TIMEOUT_MS = 120_000;
let activeDownloadController: AbortController | null = null;

export function cancelPersonalMacAppUpdateDownload(): boolean {
  const controller = activeDownloadController;
  if (!controller || controller.signal.aborted) return false;
  controller.abort();
  return true;
}

export async function checkPersonalMacAppUpdate(
  currentVersion: string,
): Promise<AppUpdateCheckResult> {
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new Error(`Unsupported macOS architecture: ${process.arch}`);
  }
  const update = await checkPersonalMacRelease({ currentVersion, arch: process.arch });
  return {
    hasUpdate: update !== null,
    readyToInstall: false,
    downloading: false,
    currentVersion,
    latestVersion: update?.version ?? currentVersion,
    body: update?.body ?? null,
    date: update?.publishedAt ?? null,
    errorMessage: null,
  };
}

function resolveDownloadTimeout(): number {
  return DOWNLOAD_TIMEOUT_MS;
}

function createAbortError(): Error {
  const error = new Error("Update download cancelled");
  error.name = "AbortError";
  return error;
}

function downloadFile({
  url,
  destination,
  expectedSize,
  version,
  signal,
}: {
  url: string;
  destination: string;
  expectedSize: number;
  version: string;
  signal?: AbortSignal;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const startedAt = Date.now();
    let transferred = 0;
    let settled = false;
    let activeRequest: ClientRequest | null = null;
    let activeResponse: IncomingMessage | null = null;
    let activeOutput: WriteStream | null = null;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      activeResponse?.destroy();
      activeOutput?.destroy();
      activeRequest?.destroy();
      reject(error);
    };

    const onAbort = () => fail(createAbortError());

    if (signal?.aborted) {
      fail(createAbortError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    const request = (target: string, redirects = 0) => {
      if (settled) return;
      const req = https.get(
        target,
        { headers: { "User-Agent": "Paseo-Personal-Mac-Updater" } },
        (response) => {
          if (settled) {
            response.destroy();
            return;
          }
          activeRequest = null;
          activeResponse = response;
          const status = response.statusCode ?? 0;
          const location = response.headers.location;
          if (status >= 300 && status < 400 && location) {
            response.resume();
            activeResponse = null;
            if (redirects >= 5) {
              fail(new Error("Too many redirects while downloading the update"));
              return;
            }
            request(new URL(location, target).toString(), redirects + 1);
            return;
          }
          if (status !== 200) {
            response.resume();
            activeResponse = null;
            fail(new Error(`Update download failed: ${status}`));
            return;
          }

          const total = Number(response.headers["content-length"]) || expectedSize;
          const output = createWriteStream(destination, { mode: 0o600 });
          activeOutput = output;
          output.on("error", fail);
          response.on("error", fail);
          response.on("data", (chunk: Buffer) => {
            if (settled) return;
            transferred += chunk.length;
            hash.update(chunk);
            const elapsedSeconds = Math.max((Date.now() - startedAt) / 1000, 0.001);
            const progress: AppUpdateDownloadProgress = {
              version,
              percent: Math.min(100, Math.floor((transferred / total) * 100)),
              transferred,
              total,
              bytesPerSecond: Math.round(transferred / elapsedSeconds),
            };
            broadcastDownloadProgress(progress);
          });
          output.on("finish", () => {
            if (settled) return;
            if (transferred !== expectedSize) {
              fail(
                new Error(
                  `Update size mismatch: received ${transferred} bytes, expected ${expectedSize}`,
                ),
              );
              return;
            }
            settled = true;
            cleanup();
            activeResponse = null;
            activeOutput = null;
            resolve(hash.digest("hex"));
          });
          response.pipe(output);
        },
      );
      activeRequest = req;
      req.setTimeout(resolveDownloadTimeout(), () => {
        req.destroy(new Error("Timed out while downloading the update"));
      });
      req.on("error", fail);
    };

    request(url);
  });
}

function runCommand(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve(stdout.trim());
        return;
      }
      reject(
        new Error(
          `${path.basename(command)} failed with code ${code}: ${stderr.trim() || stdout.trim()}`,
        ),
      );
    });
  });
}

async function verifyStagedApp({
  appPath,
  expectedVersion,
}: {
  appPath: string;
  expectedVersion: string;
}): Promise<void> {
  const infoPlist = path.join(appPath, "Contents", "Info.plist");
  const bundleId = await runCommand("/usr/bin/plutil", [
    "-extract",
    "CFBundleIdentifier",
    "raw",
    "-o",
    "-",
    infoPlist,
  ]);
  if (bundleId !== "sh.paseo.desktop") {
    throw new Error(`Unexpected update bundle identifier: ${bundleId}`);
  }
  const version = await runCommand("/usr/bin/plutil", [
    "-extract",
    "CFBundleShortVersionString",
    "raw",
    "-o",
    "-",
    infoPlist,
  ]);
  if (version !== expectedVersion) {
    throw new Error(`Unexpected update version: ${version}`);
  }
  const lipo = await runCommand("/usr/bin/lipo", [
    "-archs",
    path.join(appPath, "Contents", "MacOS", "Paseo"),
  ]);
  const expectedArch = lipoArchForNodeArch(process.arch);
  if (!lipo.split(/\s+/).includes(expectedArch)) {
    throw new Error(`Update architecture mismatch: expected ${expectedArch}, found ${lipo}`);
  }
  await runCommand("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
}

async function stageDownloadedUpdate(
  update: PersonalMacUpdate,
  signal?: AbortSignal,
): Promise<{
  stageRoot: string;
  stagedApp: string;
}> {
  const stageRoot = path.join(
    app.getPath("temp"),
    `paseo-personal-update-${update.build}-${Date.now()}`,
  );
  const archivePath = path.join(stageRoot, update.assetName);
  const extractDir = path.join(stageRoot, "extracted");
  await mkdir(extractDir, { recursive: true, mode: 0o700 });

  try {
    const sha256 = await downloadFile({
      url: update.downloadUrl,
      destination: archivePath,
      expectedSize: update.size,
      version: update.version,
      signal,
    });
    if (sha256 !== update.sha256) {
      throw new Error("Downloaded update failed SHA-256 verification");
    }
    await runCommand("/usr/bin/ditto", ["-x", "-k", archivePath, extractDir]);
    const stagedApp = path.join(extractDir, "Paseo.app");
    if (!existsSync(stagedApp)) {
      throw new Error("Downloaded update does not contain Paseo.app");
    }
    await verifyStagedApp({ appPath: stagedApp, expectedVersion: update.version });
    await rm(archivePath, { force: true });
    return { stageRoot, stagedApp };
  } catch (error) {
    await rm(stageRoot, { force: true, recursive: true });
    throw error;
  }
}

export async function downloadAndInstallPersonalMacAppUpdate({
  currentVersion,
  onBeforeQuit,
  signal,
}: {
  currentVersion: string;
  onBeforeQuit?: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<AppUpdateInstallResult> {
  if (!app.isPackaged) {
    return {
      installed: false,
      version: currentVersion,
      message: "Auto-update is not available in development mode.",
    };
  }
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new Error(`Unsupported macOS architecture: ${process.arch}`);
  }

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  activeDownloadController?.abort();
  activeDownloadController = controller;
  const isCancelled = () => controller.signal.aborted || (signal?.aborted ?? false);

  let pendingStageRoot: string | null = null;
  try {
    if (isCancelled()) throw createAbortError();
    const update = await checkPersonalMacRelease({ currentVersion, arch: process.arch });
    if (isCancelled()) throw createAbortError();
    if (!update) {
      return { installed: false, version: currentVersion, message: "No update available." };
    }

    broadcastDownloadProgress({
      version: update.version,
      percent: 0,
      transferred: 0,
      total: update.size,
      bytesPerSecond: 0,
    });
    const { stageRoot, stagedApp } = await stageDownloadedUpdate(update, controller.signal);
    pendingStageRoot = stageRoot;
    // Cancellation only applies to downloading and verifying the archive.
    if (activeDownloadController === controller) activeDownloadController = null;
    if (isCancelled()) throw createAbortError();

    const targetApp = resolveMacBundlePath(process.execPath);
    await access(path.dirname(targetApp), constants.W_OK);

    const installerPath = path.join(stageRoot, "install-update.sh");
    await writeFile(installerPath, buildMacUpdateInstallerScript(), { mode: 0o700 });
    await chmod(installerPath, 0o700);

    if (onBeforeQuit) await onBeforeQuit();
    const helper = spawn(
      "/bin/bash",
      [installerPath, String(process.pid), targetApp, stagedApp, stageRoot],
      { detached: true, stdio: "ignore" },
    );
    helper.unref();
    pendingStageRoot = null;

    log.info("[personal-mac-updater] handing off update install", {
      currentVersion,
      version: update.version,
      targetApp,
    });
    setTimeout(() => {
      app.quit();
      setTimeout(() => app.exit(0), 5_000).unref();
    }, 500).unref();

    return {
      installed: true,
      version: update.version,
      message: "Update downloaded. Paseo will restart to finish installing it.",
    };
  } catch (error) {
    if (pendingStageRoot) {
      await rm(pendingStageRoot, { force: true, recursive: true }).catch(() => undefined);
    }
    broadcastDownloadProgress(null);
    if (isCancelled()) {
      return {
        installed: false,
        version: currentVersion,
        message: "Update download cancelled.",
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    log.error("[personal-mac-updater] update failed", { error: message });
    return {
      installed: false,
      version: currentVersion,
      message,
      errorMessage: message,
    };
  } finally {
    signal?.removeEventListener("abort", abortFromCaller);
    if (activeDownloadController === controller) activeDownloadController = null;
  }
}
