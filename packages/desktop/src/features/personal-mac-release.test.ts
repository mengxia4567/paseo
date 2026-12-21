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
  it("parses personal release versions", () => {
    expect(parsePersonalReleaseVersion("0.20.0-mx.5")).toEqual({
      version: "0.20.0-mx.5",
      coreVersion: "0.20.0",
      build: 5,
    });
    expect(parsePersonalReleaseVersion("0.20.0")).toBeNull();
    expect(isPersonalMacVersion("0.20.0-mx.5", "darwin")).toBe(true);
    expect(isPersonalMacVersion("0.20.0-mx.5", "linux")).toBe(false);
    expect(isPersonalMacVersion("0.20.0", "darwin")).toBe(false);
  });

  it("selects the matching architecture and returns update metadata", async () => {
    const fetchImpl = vi.fn(async () => manifestResponse());
    const update = await checkPersonalMacRelease({
      currentVersion: "0.20.0-mx.4",
      arch: "arm64",
      fetchImpl: fetchImpl as typeof fetch,
    });

    expect(update).toMatchObject({
      version: "0.20.0-mx.5",
      build: 5,
      assetName: "Paseo-mac-arm64.zip",
      sha256: "a".repeat(64),
      size: 1234,
    });
  });

  it("treats a release without the matching Mac asset as not ready", async () => {
    const fetchImpl = vi.fn(async () => manifestResponse({ mac: {} }));
    await expect(
      checkPersonalMacRelease({
        currentVersion: "0.20.0-mx.4",
        arch: "arm64",
        fetchImpl: fetchImpl as typeof fetch,
      }),
    ).resolves.toBeNull();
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
});
