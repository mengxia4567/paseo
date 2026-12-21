import { z } from "zod";

export const PERSONAL_RELEASE_REPO = "mengxia4567/paseo";

const personalReleasePattern = /^(\d+\.\d+\.\d+)-mx\.([1-9]\d*)$/;
const updateAssetSchema = z.object({
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive(),
});
const updateManifestSchema = z.object({
  schema: z.literal(1),
  version: z.string(),
  build: z.number().int().positive(),
  body: z.string().nullable().optional(),
  publishedAt: z.string().nullable().optional(),
  mac: z.record(z.string(), updateAssetSchema),
});
const updateManifestUrl = `https://github.com/${PERSONAL_RELEASE_REPO}/releases/latest/download/paseo-update.json`;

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

type SupportedMacArch = "arm64" | "x64";

export function parsePersonalReleaseVersion(value: string): PersonalMacReleaseVersion | null {
  const match = personalReleasePattern.exec(value);
  if (!match) return null;
  const build = Number(match[2]);
  if (!Number.isSafeInteger(build)) return null;
  return { version: value, coreVersion: match[1], build };
}

export function isPersonalMacVersion(
  version: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === "darwin" && parsePersonalReleaseVersion(version) !== null;
}

export function personalMacAssetName(arch: SupportedMacArch): string {
  return `Paseo-mac-${arch}.zip`;
}

export async function checkPersonalMacRelease({
  currentVersion,
  arch,
  fetchImpl = fetch,
}: {
  currentVersion: string;
  arch: SupportedMacArch;
  fetchImpl?: typeof fetch;
}): Promise<PersonalMacUpdate | null> {
  const current = parsePersonalReleaseVersion(currentVersion);
  if (!current) throw new Error(`Invalid personal Paseo version: ${currentVersion}`);

  const response = await fetchImpl(updateManifestUrl);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Update check failed: ${response.status}`);

  const manifest = updateManifestSchema.parse(await response.json());
  const update = parsePersonalReleaseVersion(manifest.version);
  if (!update) throw new Error(`Invalid personal release version: ${manifest.version}`);
  if (manifest.build !== update.build)
    throw new Error("Personal update build does not match version");
  if (update.build <= current.build) return null;

  const assetName = personalMacAssetName(arch);
  const asset = manifest.mac[arch];
  // Linux and Android may publish before the independent Mac workflow finishes.
  if (!asset) return null;

  return {
    ...update,
    tag: `personal-v${manifest.version}`,
    assetName,
    downloadUrl: asset.url,
    sha256: asset.sha256,
    size: asset.size,
    body: manifest.body ?? null,
    publishedAt: manifest.publishedAt ?? null,
  };
}
