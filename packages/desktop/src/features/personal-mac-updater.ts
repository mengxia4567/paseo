import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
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
  MAC_UPDATE_DEFAULT_QUIT_TIMEOUT_SECONDS,
  MAC_UPDATE_DEFAULT_RECEIPT_TIMEOUT_SECONDS,
  buildMacUpdateInstallerScript,
  cleanupMacUpdateArtifacts,
  lipoArchForNodeArch,
  macUpdateStageRoot,
  resolveMacBundlePath,
} from "./personal-mac-install.js";
import {
  PERSONAL_MAC_MANIFEST_TIMEOUT_MS,
  checkPersonalMacRelease,
  createPersonalUpdateAbortError,
  isPersonalUpdateAbortError,
  type PersonalMacUpdate,
} from "./personal-mac-release.js";
import { personalMacUpdateReceiptFileName } from "./personal-mac-update-receipt.js";

export { isPersonalMacVersion } from "./personal-mac-release.js";

const DOWNLOAD_INACTIVITY_TIMEOUT_MS = 120_000;
export const PERSONAL_MAC_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
let activeDownloadController: AbortController | null = null;

export function cancelPersonalMacAppUpdateDownload(): boolean {
  const controller = activeDownloadController;
  if (!controller || controller.signal.aborted) return false;
  controller.abort();
  return true;
}

export async function checkPersonalMacAppUpdate(
  currentVersion: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<AppUpdateCheckResult> {
  if (process.arch !== "arm64" && process.arch !== "x64") {
    throw new Error(`Unsupported macOS architecture: ${process.arch}`);
  }
  const release = await checkPersonalMacRelease({
    currentVersion,
    arch: process.arch,
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? PERSONAL_MAC_MANIFEST_TIMEOUT_MS,
  });
  if (!release) {
    return {
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion,
      latestVersion: currentVersion,
      body: null,
      date: null,
      errorMessage: null,
    };
  }
  if (release.status !== "ready" || !release.update) {
    return {
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion,
      latestVersion: release.version,
      body: null,
      date: null,
      errorMessage: null,
      macStatus: release.status,
    };
  }
  return {
    hasUpdate: true,
    readyToInstall: false,
    downloading: false,
    currentVersion,
    latestVersion: release.update.version,
    body: release.update.body,
    date: release.update.publishedAt,
    errorMessage: null,
    macStatus: "ready",
  };
}

function downloadFile({
  url,
  destination,
  expectedSize,
  version,
  signal,
  timeoutMs,
}: {
  url: string;
  destination: string;
  expectedSize: number;
  version: string;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const startedAt = Date.now();
    let transferred = 0;
    let settled = false;
    let activeRequest: ClientRequest | null = null;
    let activeResponse: IncomingMessage | null = null;
    let activeOutput: WriteStream | null = null;
    let overallTimeout: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      if (overallTimeout !== undefined) {
        clearTimeout(overallTimeout);
        overallTimeout = undefined;
      }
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

    const onAbort = () => fail(createPersonalUpdateAbortError());

    if (signal?.aborted) {
      fail(createPersonalUpdateAbortError());
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    overallTimeout = setTimeout(() => {
      fail(new Error("Timed out while downloading the update"));
    }, timeoutMs);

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
      req.setTimeout(DOWNLOAD_INACTIVITY_TIMEOUT_MS, () => {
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
  signal: AbortSignal | undefined,
  downloadTimeoutMs: number,
): Promise<{
  tempRoot: string;
  stagedApp: string;
}> {
  const tempRoot = path.join(
    app.getPath("temp"),
    `paseo-personal-update-${update.build}-${Date.now()}-${randomBytes(4).toString("hex")}`,
  );
  const archivePath = path.join(tempRoot, update.assetName);
  const extractDir = path.join(tempRoot, "extracted");
  await mkdir(extractDir, { recursive: true, mode: 0o700 });

  try {
    const sha256 = await downloadFile({
      url: update.downloadUrl,
      destination: archivePath,
      expectedSize: update.size,
      version: update.version,
      signal,
      timeoutMs: downloadTimeoutMs,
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
    return { tempRoot, stagedApp };
  } catch (error) {
    await rm(tempRoot, { force: true, recursive: true });
    throw error;
  }
}

interface PreparedMacInstall {
  targetApp: string;
  stageRoot: string;
  stagedApp: string;
  receiptPath: string;
  installerPath: string;
}

async function prepareSameVolumeInstall({
  targetApp,
  stagedApp,
  update,
  nonce,
}: {
  targetApp: string;
  stagedApp: string;
  update: PersonalMacUpdate;
  nonce: string;
}): Promise<PreparedMacInstall> {
  await cleanupMacUpdateArtifacts({ targetApp });
  await access(path.dirname(targetApp), constants.W_OK);
  const stageRoot = macUpdateStageRoot(targetApp, update.build, nonce);
  const sameVolumeApp = path.join(stageRoot, "Paseo.app");
  await mkdir(stageRoot, { recursive: false, mode: 0o700 });
  try {
    await runCommand("/usr/bin/ditto", [stagedApp, sameVolumeApp]);
    await verifyStagedApp({ appPath: sameVolumeApp, expectedVersion: update.version });
    const receiptPath = path.join(stageRoot, personalMacUpdateReceiptFileName(nonce));
    const installerPath = path.join(stageRoot, "install-update.sh");
    await writeFile(installerPath, buildMacUpdateInstallerScript(), { mode: 0o700 });
    await chmod(installerPath, 0o700);
    return {
      targetApp,
      stageRoot,
      stagedApp: sameVolumeApp,
      receiptPath,
      installerPath,
    };
  } catch (error) {
    await rm(stageRoot, { force: true, recursive: true }).catch(() => undefined);
    throw error;
  }
}

type ResolvedPersonalMacInstall =
  | { kind: "none" }
  | { kind: "not-ready"; status: "pending" | "failed" }
  | { kind: "ready"; update: PersonalMacUpdate };

async function resolvePersonalMacInstall({
  currentVersion,
  signal,
  manifestTimeoutMs,
}: {
  currentVersion: string;
  signal: AbortSignal;
  manifestTimeoutMs: number;
}): Promise<ResolvedPersonalMacInstall> {
  const release = await checkPersonalMacRelease({
    currentVersion,
    arch: process.arch === "x64" ? "x64" : "arm64",
    signal,
    timeoutMs: manifestTimeoutMs,
  });
  if (!release) return { kind: "none" };
  if (release.status === "ready") {
    if (!release.update) {
      throw new Error("Personal Mac update is marked ready without a download asset");
    }
    return { kind: "ready", update: release.update };
  }
  return { kind: "not-ready", status: release.status };
}

function notReadyInstallResult(
  status: "pending" | "failed",
  currentVersion: string,
): AppUpdateInstallResult {
  if (status === "failed") {
    return {
      installed: false,
      version: currentVersion,
      message: "The Mac update could not be prepared. Check again to retry.",
      errorMessage: "Mac update preparation failed",
    };
  }
  return {
    installed: false,
    version: currentVersion,
    message: "The Mac update is still being prepared.",
  };
}

function launchInstallerHelper({
  prepared,
  nonce,
  appPid,
  tempRoot,
  quitTimeoutSeconds,
  receiptTimeoutSeconds,
}: {
  prepared: PreparedMacInstall;
  nonce: string;
  appPid: number;
  tempRoot: string;
  quitTimeoutSeconds: number;
  receiptTimeoutSeconds: number;
}): void {
  const helper = spawn(
    "/bin/bash",
    [
      prepared.installerPath,
      String(appPid),
      prepared.targetApp,
      prepared.stagedApp,
      prepared.stageRoot,
      nonce,
      prepared.receiptPath,
      String(quitTimeoutSeconds),
      String(receiptTimeoutSeconds),
      tempRoot,
    ],
    { detached: true, stdio: "ignore" },
  );
  helper.unref();
}

type StagedPersonalMacInstall =
  | { kind: "result"; result: AppUpdateInstallResult }
  | {
      kind: "staged";
      update: PersonalMacUpdate;
      prepared: PreparedMacInstall;
      tempRoot: string;
    };

async function stagePersonalMacInstall({
  currentVersion,
  controller,
  isCancelled,
  manifestTimeoutMs,
  downloadTimeoutMs,
  nonce,
}: {
  currentVersion: string;
  controller: AbortController;
  isCancelled: () => boolean;
  manifestTimeoutMs: number;
  downloadTimeoutMs: number;
  nonce: string;
}): Promise<StagedPersonalMacInstall> {
  if (isCancelled()) throw createPersonalUpdateAbortError();
  const resolved = await resolvePersonalMacInstall({
    currentVersion,
    signal: controller.signal,
    manifestTimeoutMs,
  });
  if (isCancelled()) throw createPersonalUpdateAbortError();
  if (resolved.kind === "none") {
    return {
      kind: "result",
      result: { installed: false, version: currentVersion, message: "No update available." },
    };
  }
  if (resolved.kind === "not-ready") {
    return { kind: "result", result: notReadyInstallResult(resolved.status, currentVersion) };
  }

  const update = resolved.update;
  broadcastDownloadProgress({
    version: update.version,
    percent: 0,
    transferred: 0,
    total: update.size,
    bytesPerSecond: 0,
  });
  const staged = await stageDownloadedUpdate(update, controller.signal, downloadTimeoutMs);
  try {
    if (isCancelled()) throw createPersonalUpdateAbortError();
    const prepared = await prepareSameVolumeInstall({
      targetApp: resolveMacBundlePath(process.execPath),
      stagedApp: staged.stagedApp,
      update,
      nonce,
    });
    return { kind: "staged", update, prepared, tempRoot: staged.tempRoot };
  } catch (error) {
    await rm(staged.tempRoot, { force: true, recursive: true }).catch(() => undefined);
    throw error;
  }
}

function linkAbortSignal(controller: AbortController, signal?: AbortSignal): () => void {
  if (signal?.aborted) {
    controller.abort();
    return () => {};
  }
  const abortFromCaller = () => controller.abort();
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  return () => signal?.removeEventListener("abort", abortFromCaller);
}

async function cleanupInstallArtifacts(paths: Array<string | null>): Promise<void> {
  for (const target of paths) {
    if (target) {
      await rm(target, { force: true, recursive: true }).catch(() => undefined);
    }
  }
}

function buildInstallFailureResult(
  error: unknown,
  currentVersion: string,
  cancelled: boolean,
): AppUpdateInstallResult {
  if (cancelled || isPersonalUpdateAbortError(error)) {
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
}

function schedulePersonalMacQuit(): void {
  setTimeout(() => {
    app.quit();
    setTimeout(() => app.exit(0), 5_000).unref();
  }, 500).unref();
}

export async function downloadAndInstallPersonalMacAppUpdate({
  currentVersion,
  onBeforeQuit,
  signal,
  downloadTimeoutMs = PERSONAL_MAC_DOWNLOAD_TIMEOUT_MS,
  manifestTimeoutMs = PERSONAL_MAC_MANIFEST_TIMEOUT_MS,
  quitTimeoutSeconds = MAC_UPDATE_DEFAULT_QUIT_TIMEOUT_SECONDS,
  receiptTimeoutSeconds = MAC_UPDATE_DEFAULT_RECEIPT_TIMEOUT_SECONDS,
}: {
  currentVersion: string;
  onBeforeQuit?: () => Promise<void>;
  signal?: AbortSignal;
  downloadTimeoutMs?: number;
  manifestTimeoutMs?: number;
  quitTimeoutSeconds?: number;
  receiptTimeoutSeconds?: number;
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
  const unlinkAbortSignal = linkAbortSignal(controller, signal);
  activeDownloadController?.abort();
  activeDownloadController = controller;
  const isCancelled = () => controller.signal.aborted || (signal?.aborted ?? false);
  const nonce = randomBytes(16).toString("hex");
  let stageRoot: string | null = null;
  let tempRoot: string | null = null;
  let handedOff = false;

  try {
    const staged = await stagePersonalMacInstall({
      currentVersion,
      controller,
      isCancelled,
      manifestTimeoutMs,
      downloadTimeoutMs,
      nonce,
    });
    if (staged.kind === "result") return staged.result;
    stageRoot = staged.prepared.stageRoot;
    tempRoot = staged.tempRoot;

    if (isCancelled()) throw createPersonalUpdateAbortError();
    if (onBeforeQuit) await onBeforeQuit();
    if (isCancelled()) throw createPersonalUpdateAbortError();

    launchInstallerHelper({
      prepared: staged.prepared,
      nonce,
      appPid: process.pid,
      tempRoot: staged.tempRoot,
      quitTimeoutSeconds,
      receiptTimeoutSeconds,
    });
    handedOff = true;
    if (activeDownloadController === controller) activeDownloadController = null;

    log.info("[personal-mac-updater] handing off update install", {
      currentVersion,
      version: staged.update.version,
      targetApp: staged.prepared.targetApp,
    });
    schedulePersonalMacQuit();
    return {
      installed: true,
      version: staged.update.version,
      message: "Update downloaded. Paseo will restart to finish installing it.",
    };
  } catch (error) {
    if (!handedOff) {
      await cleanupInstallArtifacts([stageRoot, tempRoot]);
    }
    broadcastDownloadProgress(null);
    return buildInstallFailureResult(error, currentVersion, isCancelled());
  } finally {
    unlinkAbortSignal();
    if (activeDownloadController === controller) activeDownloadController = null;
  }
}
