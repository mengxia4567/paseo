import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AndroidUpdate } from "./personal-release";

const verify = vi.fn();
const install = vi.fn();
const deleteAsync = vi.fn();
const pauseAsync = vi.fn();
const cancelAsync = vi.fn();
const downloadAsync = vi.fn();
const createDownloadResumable = vi.fn();

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => ({ verify, install }),
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  deleteAsync: (...args: unknown[]) => deleteAsync(...args),
  createDownloadResumable: (...args: unknown[]) => createDownloadResumable(...args),
}));

const update: AndroidUpdate = {
  version: "0.22.1-mx.12",
  build: 12,
  sha256: "a".repeat(64),
  size: 4096,
  url: "https://example.test/Paseo-android.apk",
};

describe("personal Android update download", () => {
  beforeEach(() => {
    verify.mockReset().mockResolvedValue(undefined);
    install.mockReset().mockResolvedValue(true);
    deleteAsync.mockReset().mockResolvedValue(undefined);
    pauseAsync.mockReset().mockResolvedValue({});
    cancelAsync.mockReset().mockResolvedValue(undefined);
    downloadAsync.mockReset();
    createDownloadResumable.mockReset().mockReturnValue({
      pauseAsync,
      cancelAsync,
      downloadAsync,
    });
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("cancels the active download, deletes the partial APK, and ignores late completion", async () => {
    let finish: (value: { status: number }) => void = () => {};
    downloadAsync.mockImplementation(
      () =>
        new Promise<{ status: number }>((resolve) => {
          finish = resolve;
        }),
    );
    const { cancelAndroidUpdate, downloadAndroidUpdate, AndroidUpdateCancelledError } =
      await import("./android-install");

    const pending = downloadAndroidUpdate(update, () => {});
    await vi.waitFor(() => expect(downloadAsync).toHaveBeenCalled());
    await cancelAndroidUpdate();
    finish({ status: 200 });

    await expect(pending).rejects.toBeInstanceOf(AndroidUpdateCancelledError);
    expect(pauseAsync).toHaveBeenCalled();
    expect(cancelAsync).toHaveBeenCalled();
    expect(deleteAsync).toHaveBeenCalledWith("file:///cache/paseo-personal-update.apk", {
      idempotent: true,
    });
    expect(verify).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it("keeps a retryable failure sanitized when the download itself fails", async () => {
    downloadAsync.mockRejectedValue(new Error("network /tmp/secret.apk failed"));
    const { downloadAndroidUpdate } = await import("./android-install");

    await expect(downloadAndroidUpdate(update, () => {})).rejects.toThrow(
      "network /tmp/secret.apk failed",
    );
    expect(deleteAsync).toHaveBeenCalledWith("file:///cache/paseo-personal-update.apk", {
      idempotent: true,
    });
    expect(verify).not.toHaveBeenCalled();
  });
});
