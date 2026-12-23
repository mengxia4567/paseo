import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkPersonalMacAppUpdate: vi.fn(),
  downloadAndInstallPersonalMacAppUpdate: vi.fn(),
  cancelPersonalMacAppUpdateDownload: vi.fn(),
  checkForAppUpdate: vi.fn(),
  downloadAndInstallUpdate: vi.fn(),
}));

vi.mock("./personal-mac-updater.js", () => ({
  checkPersonalMacAppUpdate: mocks.checkPersonalMacAppUpdate,
  downloadAndInstallPersonalMacAppUpdate: mocks.downloadAndInstallPersonalMacAppUpdate,
  cancelPersonalMacAppUpdateDownload: mocks.cancelPersonalMacAppUpdateDownload,
}));

vi.mock("./auto-updater.js", () => ({
  checkForAppUpdate: mocks.checkForAppUpdate,
  downloadAndInstallUpdate: mocks.downloadAndInstallUpdate,
}));

import {
  cancelDesktopAppUpdateDownload,
  checkDesktopAppUpdate,
  installDesktopAppUpdate,
} from "./app-update-router";

afterEach(() => {
  vi.restoreAllMocks();
  mocks.checkPersonalMacAppUpdate.mockReset();
  mocks.downloadAndInstallPersonalMacAppUpdate.mockReset();
  mocks.cancelPersonalMacAppUpdateDownload.mockReset();
  mocks.checkForAppUpdate.mockReset();
  mocks.downloadAndInstallUpdate.mockReset();
});

describe("desktop app update router", () => {
  it("routes personal Mac builds to the personal updater on darwin", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const controller = new AbortController();
    const pendingResult = {
      hasUpdate: false,
      readyToInstall: false,
      downloading: false,
      currentVersion: "0.22.1-mx.7",
      latestVersion: "0.22.1-mx.8",
      body: null,
      date: null,
      errorMessage: null,
      macStatus: "pending" as const,
    };
    mocks.checkPersonalMacAppUpdate.mockResolvedValue(pendingResult);

    await expect(
      checkDesktopAppUpdate({
        currentVersion: "0.22.1-mx.7",
        getReleaseChannel: async () => "nightly",
        intent: "manual",
        signal: controller.signal,
      }),
    ).resolves.toEqual(pendingResult);

    expect(mocks.checkPersonalMacAppUpdate).toHaveBeenCalledWith("0.22.1-mx.7", {
      signal: controller.signal,
    });
    expect(mocks.checkForAppUpdate).not.toHaveBeenCalled();
  });

  it("keeps official builds on electron-updater and resolves the release channel first", async () => {
    vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const expected = {
      hasUpdate: true,
      readyToInstall: false,
      downloading: true,
      currentVersion: "0.22.1",
      latestVersion: "0.22.2",
      body: null,
      date: null,
      errorMessage: null,
    };
    mocks.checkForAppUpdate.mockResolvedValue(expected);

    await expect(
      checkDesktopAppUpdate({
        currentVersion: "0.22.1",
        getReleaseChannel: async () => "stable",
        intent: "automatic",
      }),
    ).resolves.toEqual(expected);
    expect(mocks.checkForAppUpdate).toHaveBeenCalledWith({
      currentVersion: "0.22.1",
      releaseChannel: "stable",
      intent: "automatic",
    });
    expect(mocks.checkPersonalMacAppUpdate).not.toHaveBeenCalled();
  });

  it("routes installs and download cancellation for personal Mac builds only", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    mocks.downloadAndInstallPersonalMacAppUpdate.mockResolvedValue({
      installed: true,
      version: "0.22.1-mx.8",
      message: "handed off",
    });
    mocks.cancelPersonalMacAppUpdateDownload.mockReturnValue(true);
    const onBeforeQuit = vi.fn(async () => undefined);

    await expect(
      installDesktopAppUpdate({
        currentVersion: "0.22.1-mx.7",
        getReleaseChannel: async () => "stable",
        onBeforeQuit,
      }),
    ).resolves.toMatchObject({ installed: true });
    expect(mocks.downloadAndInstallPersonalMacAppUpdate).toHaveBeenCalledWith({
      currentVersion: "0.22.1-mx.7",
      onBeforeQuit,
    });
    await expect(cancelDesktopAppUpdateDownload("0.22.1-mx.7")).resolves.toEqual({
      cancelled: true,
    });

    mocks.downloadAndInstallUpdate.mockResolvedValue({
      installed: false,
      version: "0.22.1",
      message: "no update",
    });
    await expect(
      installDesktopAppUpdate({
        currentVersion: "0.22.1",
        getReleaseChannel: async () => "stable",
      }),
    ).resolves.toMatchObject({ installed: false });
    expect(mocks.downloadAndInstallUpdate).toHaveBeenCalledWith(
      { currentVersion: "0.22.1", releaseChannel: "stable" },
      undefined,
    );
    await expect(cancelDesktopAppUpdateDownload("0.22.1")).resolves.toEqual({
      cancelled: false,
    });
    expect(mocks.cancelPersonalMacAppUpdateDownload).toHaveBeenCalledTimes(1);

    platform.mockReturnValue("linux");
    await expect(cancelDesktopAppUpdateDownload("0.22.1-mx.7")).resolves.toEqual({
      cancelled: false,
    });
  });
});
