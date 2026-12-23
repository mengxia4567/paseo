import { describe, expect, it, vi } from "vitest";
import {
  checkPersonalMacRelease,
  isPersonalMacVersion,
  parsePersonalReleaseVersion,
} from "./personal-mac-release";

function manifestResponse(overrides: Record<string, unknown> = {}) {
  return new Response(
    JSON.stringify({
      schema: 1,
      version: "0.20.0-mx.5",
      build: 5,
      body: "Personal build",
      publishedAt: "2026-12-07T12:00:00Z",
      mac: {
        arm64: {
          url: "https://github.com/mengxia4567/paseo/releases/download/personal-v0.20.0-mx.5/Paseo-mac-arm64.zip",
          sha256: "a".repeat(64),
          size: 1234,
        },
      },
      ...overrides,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("personal Mac release", () => {
  it("parses personal release versions with the shared strict grammar", () => {
    expect(parsePersonalReleaseVersion("0.20.0-mx.5")).toEqual({
      version: "0.20.0-mx.5",
      coreVersion: "0.20.0",
      build: 5,
    });
    expect(parsePersonalReleaseVersion("0.20.0")).toBeNull();
    expect(parsePersonalReleaseVersion("0.20.0-mx.05")).toBeNull();
    expect(parsePersonalReleaseVersion("00.20.0-mx.5")).toBeNull();
    expect(isPersonalMacVersion("0.20.0-mx.5", "darwin")).toBe(true);
    expect(isPersonalMacVersion("0.20.0-mx.5", "linux")).toBe(false);
    expect(isPersonalMacVersion("0.20.0", "darwin")).toBe(false);
  });

  it("selects the matching architecture and returns update metadata", async () => {
    const fetchImpl = vi.fn(async () => manifestResponse());
    const result = await checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.4",
      arch: "arm64",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(result).toMatchObject({
      version: "0.20.0-mx.5",
      build: 5,
      status: "ready",
      update: {
        version: "0.20.0-mx.5",
        build: 5,
        assetName: "Paseo-mac-arm64.zip",
        sha256: "a".repeat(64),
        size: 1234,
      },
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://github.com/mengxia4567/paseo/releases/latest/download/paseo-update.json",
      expect.objectContaining({ cache: "no-store", signal: expect.any(AbortSignal) }),
    );
  });

  it("keeps legacy manifests without macStatus compatible", async () => {
    const withAsset = await checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.4",
      arch: "arm64",
      fetchImpl: vi.fn(async () => manifestResponse()) as typeof fetch,
    });
    expect(withAsset?.status).toBe("ready");

    const withoutAsset = await checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.4",
      arch: "arm64",
      fetchImpl: vi.fn(async () => manifestResponse({ mac: {} })) as typeof fetch,
    });
    expect(withoutAsset).toBeNull();
  });

  it("surfaces pending and failed macStatus instead of treating them as no update", async () => {
    for (const status of ["pending", "failed"] as const) {
      const result = await checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: vi.fn(async () =>
          manifestResponse({ mac: {}, macStatus: status }),
        ) as typeof fetch,
      });
      expect(result).toMatchObject({
        status,
        version: "0.20.0-mx.5",
        build: 5,
        update: null,
      });
    }
  });

  it("requires the matching asset when macStatus is ready", async () => {
    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: vi.fn(async () =>
          manifestResponse({ mac: {}, macStatus: "ready" }),
        ) as typeof fetch,
      }),
    ).rejects.toThrow("matching asset is missing");
  });

  it("does not surface pending or failed status for an older or equal build", async () => {
    const fetchImpl = vi.fn(async () => manifestResponse({ mac: {}, macStatus: "failed" }));
    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.5",
        arch: "arm64",
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeNull();
  });

  it("compares builds numerically rather than relying on leading zeros", async () => {
    const result = await checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.9",
      arch: "arm64",
      fetchImpl: vi.fn(async () =>
        manifestResponse({ version: "0.20.0-mx.10", build: 10 }),
      ) as typeof fetch,
    });
    expect(result?.build).toBe(10);

    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.10",
        arch: "arm64",
        fetchImpl: vi.fn(async () =>
          manifestResponse({ version: "0.20.0-mx.10", build: 10 }),
        ) as typeof fetch,
      }),
    ).resolves.toBeNull();

    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: vi.fn(async () =>
          manifestResponse({ version: "0.20.0-mx.05", build: 5 }),
        ) as typeof fetch,
      }),
    ).rejects.toThrow("Invalid personal release version");
  });

  it("rejects an asset without a valid SHA-256 digest", async () => {
    const fetchImpl = vi.fn(async () =>
      manifestResponse({
        mac: {
          arm64: {
            url: "https://github.com/mengxia4567/paseo/releases/download/personal-v0.20.0-mx.5/Paseo-mac-arm64.zip",
            sha256: "bad",
            size: 1234,
          },
        },
      }),
    );
    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).rejects.toThrow();
  });

  it("times out an unresponsive manifest request", async () => {
    const fetchImpl = vi.fn(() => new Promise<Response>(() => undefined));
    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        timeoutMs: 20,
      }),
    ).rejects.toThrow("Timed out while checking");
  });

  it("cancels an unresponsive manifest request immediately with AbortError", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(() => new Promise<Response>(() => undefined));
    const pending = checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.4",
      arch: "arm64",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      signal: controller.signal,
      timeoutMs: 60_000,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
