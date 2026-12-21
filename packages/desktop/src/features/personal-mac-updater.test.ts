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
  downloadAndInstallPersonalMacAppUpdate,
} from "./personal-mac-updater";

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
    mocks.checkPersonalMacRelease.mockResolvedValue({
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
    });
    mocks.httpsGet.mockImplementation(() => {
      const request = new EventEmitter() as EventEmitter & {
        setTimeout: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      };
      request.setTimeout = vi.fn();
      request.destroy = vi.fn();
      return request;
    });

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
});
