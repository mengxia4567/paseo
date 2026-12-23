import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AndroidUpdate } from "./personal-release";

const verifyAndInstall = vi.fn();
const deleteAsync = vi.fn();
const readDirectoryAsync = vi.fn();
const pauseAsync = vi.fn();
const cancelAsync = vi.fn();
const downloadAsync = vi.fn();
const createDownloadResumable = vi.fn();

vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: () => ({ verifyAndInstall }),
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  deleteAsync: (...args: unknown[]) => deleteAsync(...args),
  readDirectoryAsync: (...args: unknown[]) => readDirectoryAsync(...args),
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
    verifyAndInstall.mockReset().mockResolvedValue(true);
    deleteAsync.mockReset().mockResolvedValue(undefined);
    readDirectoryAsync.mockReset().mockResolvedValue([]);
    pauseAsync.mockReset().mockResolvedValue({});
    cancelAsync.mockReset().mockResolvedValue(undefined);
    downloadAsync.mockReset().mockResolvedValue({ status: 200 });
    createDownloadResumable.mockReset().mockReturnValue({
      pauseAsync,
      cancelAsync,
      downloadAsync,
    });
  });

  afterEach(() => {
    vi.resetModules();
  });

  it("downloads to a unique cache file and prunes only stale personal update APKs", async () => {
    readDirectoryAsync.mockResolvedValue([
      "paseo-personal-update-9-old.apk",
      "paseo-personal-update-8-older.apk",
      "unrelated.apk",
    ]);
    const { downloadAndroidUpdate } = await import("./android-install");

    const firstUri = await downloadAndroidUpdate(update, () => {});
    const secondUri = await downloadAndroidUpdate(update, () => {});

    expect(firstUri).toMatch(/^file:\/\/\/cache\/paseo-personal-update-12-.+\.apk$/);
    expect(secondUri).toMatch(/^file:\/\/\/cache\/paseo-personal-update-12-.+\.apk$/);
    expect(secondUri).not.toBe(firstUri);
    expect(deleteAsync).toHaveBeenCalledWith("file:///cache/paseo-personal-update-9-old.apk", {
      idempotent: true,
    });
    expect(deleteAsync).toHaveBeenCalledWith("file:///cache/paseo-personal-update-8-older.apk", {
      idempotent: true,
    });
    expect(deleteAsync).not.toHaveBeenCalledWith("file:///cache/unrelated.apk", expect.anything());
    expect(verifyAndInstall).not.toHaveBeenCalled();
    expect(createDownloadResumable).toHaveBeenCalledWith(
      update.url,
      firstUri,
      {},
      expect.any(Function),
    );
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
    const uri = createDownloadResumable.mock.calls[0]?.[1];
    expect(typeof uri).toBe("string");
    await cancelAndroidUpdate();
    finish({ status: 200 });

    await expect(pending).rejects.toBeInstanceOf(AndroidUpdateCancelledError);
    expect(pauseAsync).toHaveBeenCalled();
    expect(cancelAsync).toHaveBeenCalled();
    expect(deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
    expect(deleteAsync).not.toHaveBeenCalledWith("file:///cache/paseo-personal-update.apk", {
      idempotent: true,
    });
    expect(verifyAndInstall).not.toHaveBeenCalled();
  });

  it("keeps a retryable failure sanitized when the download itself fails", async () => {
    downloadAsync.mockRejectedValue(new Error("network /tmp/secret.apk failed"));
    const { downloadAndroidUpdate } = await import("./android-install");

    await expect(downloadAndroidUpdate(update, () => {})).rejects.toThrow(
      "network /tmp/secret.apk failed",
    );
    const uri = createDownloadResumable.mock.calls[0]?.[1];
    expect(deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
    expect(deleteAsync).not.toHaveBeenCalledWith("file:///cache/paseo-personal-update.apk", {
      idempotent: true,
    });
    expect(verifyAndInstall).not.toHaveBeenCalled();
  });

  it("verifies and opens the installer in one native call, then removes the cache copy", async () => {
    const { downloadAndroidUpdate, installAndroidUpdate } = await import("./android-install");
    const uri = await downloadAndroidUpdate(update, () => {});
    deleteAsync.mockClear();

    await expect(installAndroidUpdate(update, uri)).resolves.toBe(true);

    expect(verifyAndInstall).toHaveBeenCalledTimes(1);
    expect(verifyAndInstall).toHaveBeenCalledWith(uri, update.sha256, 100_000_012);
    expect(deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
  });

  it("keeps the verified input file when install permission is still missing", async () => {
    verifyAndInstall.mockResolvedValue(false);
    const { downloadAndroidUpdate, installAndroidUpdate } = await import("./android-install");
    const uri = await downloadAndroidUpdate(update, () => {});
    deleteAsync.mockClear();

    await expect(installAndroidUpdate(update, uri)).resolves.toBe(false);

    expect(verifyAndInstall).toHaveBeenCalledWith(uri, update.sha256, 100_000_012);
    expect(deleteAsync).not.toHaveBeenCalledWith(uri, expect.anything());
  });

  it("deletes only this unique cache file when native verification fails", async () => {
    verifyAndInstall.mockRejectedValue(new Error("APK checksum does not match"));
    const { downloadAndroidUpdate, installAndroidUpdate } = await import("./android-install");
    const uri = await downloadAndroidUpdate(update, () => {});
    deleteAsync.mockClear();

    await expect(installAndroidUpdate(update, uri)).rejects.toThrow("APK checksum does not match");
    expect(deleteAsync).toHaveBeenCalledWith(uri, { idempotent: true });
    expect(deleteAsync).toHaveBeenCalledTimes(1);
  });
});
