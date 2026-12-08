import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAndroidUpdate, checkWebUpdate } from "./personal-release";

const sha256 = "a".repeat(64);
const manifest = {
  schema: 1,
  version: "0.20.0-mx.10",
  build: 10,
  android: {
    url: "https://github.com/mengxia4567/paseo/releases/download/personal-v0.20.0-mx.10/Paseo-android.apk",
    sha256,
    size: 4096,
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("personal Android updates", () => {
  it("selects the signed APK from a newer build", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(manifest)));
    await expect(checkAndroidUpdate(9)).resolves.toEqual({
      version: "0.20.0-mx.10",
      build: 10,
      sha256,
      size: 4096,
      url: "https://github.com/mengxia4567/paseo/releases/download/personal-v0.20.0-mx.10/Paseo-android.apk",
    });
  });

  it("does not offer the same build or a downgrade", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(manifest)),
    );
    await expect(checkAndroidUpdate(10)).resolves.toBeNull();
    await expect(checkAndroidUpdate(11)).resolves.toBeNull();
  });

  it("requires the signed asset and its SHA-256 digest", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({
        ...manifest,
        android: { ...manifest.android, sha256: null },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(checkAndroidUpdate(9)).rejects.toThrow();
  });

  it("distinguishes a missing manifest from a failed check", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
        .mockResolvedValueOnce(new Response(null, { status: 403 })),
    );
    await expect(checkAndroidUpdate(9)).resolves.toBeNull();
    await expect(checkAndroidUpdate(9)).rejects.toThrow("403");
  });
});

describe("personal Web updates", () => {
  it("checks deployed same-origin metadata without caching and only offers newer builds", async () => {
    const fetch = vi.fn(async () => Response.json({ version: "0.20.0-mx.10" }));
    vi.stubGlobal("fetch", fetch);
    await expect(checkWebUpdate(9)).resolves.toEqual({ version: "0.20.0-mx.10", build: 10 });
    expect(fetch).toHaveBeenCalledWith(
      "/paseo-web-release.json",
      expect.objectContaining({
        cache: "no-store",
        mode: "same-origin",
        redirect: "error",
      }),
    );
    await expect(checkWebUpdate(10)).resolves.toBeNull();
  });

  it("rejects an old server's HTML fallback", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!DOCTYPE html>")));
    await expect(checkWebUpdate(9)).rejects.toThrow();
  });
});
