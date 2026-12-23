import { z } from "zod";
import {
  comparePersonalReleaseVersions,
  isPersonalReleaseVersion,
  parsePersonalReleaseVersion,
} from "@getpaseo/protocol/personal-release-version";

export const PERSONAL_RELEASE_REPO = "mengxia4567/paseo";
export const PERSONAL_MAC_MANIFEST_TIMEOUT_MS = 15_000;

export type PersonalMacUpdateStatus = "pending" | "ready" | "failed";

const updateAssetSchema = z.object({
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive(),
});
const macStatusSchema = z.enum(["pending", "ready", "failed"]);
const updateManifestSchema = z.object({
  schema: z.literal(1),
  version: z.string(),
  build: z.number().int().positive(),
  body: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  mac: z.record(z.string(), updateAssetSchema).optional().default({}),
  macStatus: macStatusSchema.optional(),
});
const updateManifestUrl = `https://github.com/${PERSONAL_RELEASE_REPO}/releases/latest/download/paseo-update.json`;

export { isPersonalReleaseVersion, parsePersonalReleaseVersion };

export interface PersonalMacReleaseVersion {
  version: string;
  coreVersion: string;
  build: number;
}

export interface PersonalMacUpdate extends PersonalMacReleaseVersion {
  tag: string;
  assetName: string;
  downloadUrl: string;
  sha256: string;
  size: number;
  body: string | null;
  publishedAt: string | null;
}

export interface PersonalMacReleaseCheck {
  version: string;
  coreVersion: string;
  build: number;
  tag: string;
  status: PersonalMacUpdateStatus;
  update: PersonalMacUpdate | null;
}

type SupportedMacArch = "arm64" | "x64";

export function createPersonalUpdateAbortError(): Error {
  const error = new Error("Update cancelled");
  error.name = "AbortError";
  return error;
}

export function isPersonalUpdateAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * Runs one network/IO step under a single overall deadline and caller-owned
 * AbortSignal. Racing the operation against the abort promise also covers
 * implementations that ignore the signal passed to fetch.
 */
export async function runPersonalUpdateRequest<T>({
  operation,
  signal,
  timeoutMs,
  timeoutMessage,
}: {
  operation: (requestSignal: AbortSignal) => Promise<T>;
  signal?: AbortSignal;
  timeoutMs: number;
  timeoutMessage: string;
}): Promise<T> {
  if (signal?.aborted) throw createPersonalUpdateAbortError();

  const controller = new AbortController();
  let timedOut = false;
  let rejectOnAbort: (error: Error) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });

  const timeoutError = () => {
    const error = new Error(timeoutMessage);
    error.name = "TimeoutError";
    return error;
  };
  const abortError = () => (timedOut ? timeoutError() : createPersonalUpdateAbortError());

  const onControllerAbort = () => rejectOnAbort(abortError());
  controller.signal.addEventListener("abort", onControllerAbort, { once: true });
  const onCallerAbort = () => controller.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const result = await Promise.race([operation(controller.signal), aborted]);
    if (signal?.aborted) throw createPersonalUpdateAbortError();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw abortError();
    throw error;
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onControllerAbort);
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export function isPersonalMacVersion(
  version: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "darwin" && isPersonalReleaseVersion(version);
}

export function personalMacAssetName(arch: SupportedMacArch): string {
  return `Paseo-mac-${arch}.zip`;
}

export async function checkPersonalMacRelease({
  currentVersion,
  arch,
  fetchImpl = fetch,
  signal,
  timeoutMs = PERSONAL_MAC_MANIFEST_TIMEOUT_MS,
}: {
  currentVersion: string;
  arch: SupportedMacArch;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<PersonalMacReleaseCheck | null> {
  const current = parsePersonalReleaseVersion(currentVersion);
  if (!current) throw new Error(`Invalid personal Paseo version: ${currentVersion}`);

  const manifest = await runPersonalUpdateRequest({
    signal,
    timeoutMs,
    timeoutMessage: "Timed out while checking for the personal update.",
    operation: async (requestSignal) => {
      const response = await fetchImpl(updateManifestUrl, {
        cache: "no-store",
        signal: requestSignal,
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Update check failed: ${response.status}`);
      return updateManifestSchema.parse(await response.json());
    },
  });
  if (manifest === null) return null;

  const update = parsePersonalReleaseVersion(manifest.version);
  if (!update) throw new Error(`Invalid personal release version: ${manifest.version}`);
  if (manifest.build !== update.build)
    throw new Error("Personal update build does not match version");
  if (comparePersonalReleaseVersions(update, current) <= 0) return null;

  const tag = `personal-v${manifest.version}`;
  if (manifest.macStatus === "pending" || manifest.macStatus === "failed") {
    return {
      version: update.version,
      coreVersion: update.coreVersion,
      build: update.build,
      tag,
      status: manifest.macStatus,
      update: null,
    };
  }

  const assetName = personalMacAssetName(arch);
  const asset = manifest.mac[arch];
  if (!asset) {
    if (manifest.macStatus === "ready") {
      throw new Error("Personal Mac update is marked ready but the matching asset is missing");
    }
    // Legacy manifests without macStatus may publish before the Mac workflow runs.
    return null;
  }

  return {
    version: update.version,
    coreVersion: update.coreVersion,
    build: update.build,
    tag,
    status: "ready",
    update: {
      ...update,
      tag,
      assetName,
      downloadUrl: asset.url,
      sha256: asset.sha256,
      size: asset.size,
      body: manifest.body ?? null,
      publishedAt: manifest.publishedAt ?? null,
    },
  };
}
