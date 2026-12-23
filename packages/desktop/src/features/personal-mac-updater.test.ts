import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tempDir: "",
  checkPersonalMacRelease: vi.fn(),
  broadcastDownloadProgress: vi.fn(),
  logInfo: vi.fn(),
  logError: vi.fn(),
  httpsGet: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getPath: () => mocks.tempDir,
    quit: vi.fn(),
    exit: vi.fn(),
  },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    error: mocks.logError,
  },
}));

vi.mock("./auto-updater.js", () => ({
  broadcastDownloadProgress: mocks.broadcastDownloadProgress,
}));

vi.mock("./personal-mac-release.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPersonalMacRelease: mocks.checkPersonalMacRelease,
}));

vi.mock("node:https", () => ({
  default: {
    get: (...args: unknown[]) => mocks.httpsGet(...args),
  },
}));

import {
  cancelPersonalMacAppUpdateDownload,
  checkPersonalMacAppUpdate,
  downloadAndInstallPersonalMacAppUpdate,
} from "./personal-mac-updater";

const readyRelease = {
  version: "0.22.1-mx.8",
  coreVersion: "0.22.1",
  build: 8,
  tag: "personal-v0.22.1-mx.8",
  status: "ready" as const,
  update: {
    version: "0.22.1-mx.8",
    coreVersion: "0.22.1",
    build: 8,
    tag: "personal-v0.22.1-mx.8",
    assetName: "Paseo-mac-arm64.zip",
    downloadUrl: "https://example.test/Paseo-mac-arm64.zip",
    sha256: "a".repeat(64),
    size: 128,
    body: null,
    publishedAt: null,
  },
};

function hangingRequest() {
  const request = new EventEmitter() as EventEmitter & {
    setTimeout: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
  };
  request.setTimeout = vi.fn();
  request.destroy = vi.fn();
  return request;
}

describe("personal Mac updater cancellation", () => {
  beforeEach(() => {
    mocks.tempDir = mkdtempSync(path.join(tmpdir(), "paseo-personal-updater-"));
    mocks.checkPersonalMacRelease.mockReset();
    mocks.broadcastDownloadProgress.mockReset();
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
    mocks.httpsGet.mockReset();
  });

  afterEach(() => {
    rmSync(mocks.tempDir, { recursive: true, force: true });
  });

  it("cancels an active download, resets progress and removes staged files", async () => {
    mocks.checkPersonalMacRelease.mockResolvedValue(readyRelease);
    mocks.httpsGet.mockImplementation(() => hangingRequest());

    expect(cancelPersonalMacAppUpdateDownload()).toBe(false);
    const install = downloadAndInstallPersonalMacAppUpdate({
      currentVersion: "0.22.1-mx.7",
    });
    await vi.waitFor(() => expect(mocks.httpsGet).toHaveBeenCalledTimes(1));

    expect(cancelPersonalMacAppUpdateDownload()).toBe(true);
    await expect(install).resolves.toEqual({
      installed: false,
      version: "0.22.1-mx.7",
      message: "Update download cancelled.",
    });
    expect(mocks.broadcastDownloadProgress).toHaveBeenLastCalledWith(null);
    expect(readdirSync(mocks.tempDir)).toEqual([]);
    expect(cancelPersonalMacAppUpdateDownload()).toBe(false);
  });

  it("returns cancelled immediately when the caller signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      downloadAndInstallPersonalMacAppUpdate({
        currentVersion: "0.22.1-mx.7",
        signal: controller.signal,
      }),
    ).resolves.toEqual({
      installed: false,
      version: "0.22.1-mx.7",
      message: "Update download cancelled.",
    });
    expect(mocks.checkPersonalMacRelease).not.toHaveBeenCalled();
    expect(mocks.httpsGet).not.toHaveBeenCalled();
    expect(readdirSync(mocks.tempDir)).toEqual([]);
  });

  it("times out an unresponsive download and cleans up staged files", async () => {
    mocks.checkPersonalMacRelease.mockResolvedValue(readyRelease);
    mocks.httpsGet.mockImplementation(() => hangingRequest());

    const result = await downloadAndInstallPersonalMacAppUpdate({
      currentVersion: "0.22.1-mx.7",
      downloadTimeoutMs: 20,
    });

    expect(result).toMatchObject({
      installed: false,
      version: "0.22.1-mx.7",
      errorMessage: "Timed out while downloading the update",
    });
    expect(mocks.broadcastDownloadProgress).toHaveBeenLastCalledWith(null);
    expect(readdirSync(mocks.tempDir)).toEqual([]);
  });

  it("returns a retryable failure when the manifest check times out", async () => {
    mocks.checkPersonalMacRelease.mockRejectedValue(
      new Error("Timed out while checking for the personal update."),
    );

    const result = await downloadAndInstallPersonalMacAppUpdate({
      currentVersion: "0.22.1-mx.7",
      manifestTimeoutMs: 20,
    });

    expect(result).toMatchObject({
      installed: false,
      version: "0.22.1-mx.7",
      errorMessage: "Timed out while checking for the personal update.",
    });
    expect(mocks.httpsGet).not.toHaveBeenCalled();
    expect(readdirSync(mocks.tempDir)).toEqual([]);
  });

  it("does not download when the release is still pending or failed", async () => {
    for (const status of ["pending", "failed"] as const) {
      mocks.checkPersonalMacRelease.mockResolvedValue({
        version: "0.22.1-mx.8",
        coreVersion: "0.22.1",
        build: 8,
        tag: "personal-v0.22.1-mx.8",
        status,
        update: null,
      });
      const result = await downloadAndInstallPersonalMacAppUpdate({
        currentVersion: "0.22.1-mx.7",
      });
      expect(result.installed).toBe(false);
      expect(result.message).toContain(
        status === "pending" ? "still being prepared" : "could not be prepared",
      );
    }
    expect(mocks.httpsGet).not.toHaveBeenCalled();
    expect(readdirSync(mocks.tempDir)).toEqual([]);
  });
});

describe("personal Mac update check", () => {
  beforeEach(() => {
    mocks.tempDir = mkdtempSync(path.join(tmpdir(), "paseo-personal-check-"));
    mocks.checkPersonalMacRelease.mockReset();
    mocks.broadcastDownloadProgress.mockReset();
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
  });

  afterEach(() => {
    rmSync(mocks.tempDir, { recursive: true, force: true });
  });

  it("maps ready, pending, failed, and no-update manifest states", async () => {
    mocks.checkPersonalMacRelease.mockResolvedValue(readyRelease);
    await expect(checkPersonalMacAppUpdate("0.22.1-mx.7", { timeoutMs: 123 })).resolves.toEqual({
      hasUpdate: true,
      readyToInstall: false,
      downloading: false,
      currentVersion: "0.22.1-mx.7",
      latestVersion: "0.22.1-mx.8",
      body: null,
      date: null,
      errorMessage: null,
      macStatus: "ready",
    });
    expect(mocks.checkPersonalMacRelease).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentVersion: "0.22.1-mx.7", timeoutMs: 123 }),
    );

    for (const status of ["pending", "failed"] as const) {
      mocks.checkPersonalMacRelease.mockResolvedValue({
        version: "0.22.1-mx.8",
        coreVersion: "0.22.1",
        build: 8,
        tag: "personal-v0.22.1-mx.8",
        status,
        update: null,
      });
      await expect(checkPersonalMacAppUpdate("0.22.1-mx.7")).resolves.toMatchObject({
        hasUpdate: false,
        latestVersion: "0.22.1-mx.8",
        errorMessage: null,
        macStatus: status,
      });
    }

    mocks.checkPersonalMacRelease.mockResolvedValue(null);
    await expect(checkPersonalMacAppUpdate("0.22.1-mx.7")).resolves.toEqual({
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "0.22.1-mx.7",
      latestVersion: "0.22.1-mx.7",
      body: null,
      date: null,
      errorMessage: null,
    });
  });
});
