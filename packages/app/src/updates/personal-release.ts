import { z } from "zod";
import {
  isNewerPersonalReleaseBuild,
  parsePersonalReleaseVersion,
} from "@getpaseo/protocol/personal-release-version";

const repo = "mengxia4567/paseo";
const updateAssetSchema = z.object({
  url: z.string().url(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  size: z.number().int().positive(),
});
const updateManifestSchema = z.object({
  schema: z.literal(1),
  version: z.string(),
  build: z.number().int().positive(),
  android: updateAssetSchema,
});
const webReleaseSchema = z.object({ version: z.string() });
const updateManifestUrl = `https://github.com/${repo}/releases/latest/download/paseo-update.json`;

export interface PersonalUpdate {
  version: string;
  build: number;
}

export interface AndroidUpdate extends PersonalUpdate {
  url: string;
  sha256: string;
  size: number;
}

function readReleaseVersion(version: string): PersonalUpdate {
  const parsed = parsePersonalReleaseVersion(version);
  if (!parsed) throw new Error("Invalid personal release version");
  return { version: parsed.version, build: parsed.build };
}

async function readUpdate(url: string, options?: RequestInit): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Update check failed: ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkAndroidUpdate(installedBuild: number): Promise<AndroidUpdate | null> {
  const result = await readUpdate(updateManifestUrl, { cache: "no-store" });
  if (result === null) return null;
  const manifest = updateManifestSchema.parse(result);
  const update = readReleaseVersion(manifest.version);
  if (manifest.build !== update.build)
    throw new Error("Personal update build does not match version");
  if (!isNewerPersonalReleaseBuild(update.version, installedBuild)) return null;
  return {
    ...update,
    ...manifest.android,
  };
}

export async function checkWebUpdate(installedBuild: number): Promise<PersonalUpdate | null> {
  const result = await readUpdate("/paseo-web-release.json", {
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
  });
  const { version } = webReleaseSchema.parse(result);
  const update = readReleaseVersion(version);
  return isNewerPersonalReleaseBuild(update.version, installedBuild) ? update : null;
}
