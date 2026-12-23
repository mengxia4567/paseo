export interface PersonalReleaseVersion {
  version: string;
  coreVersion: string;
  build: number;
}

export interface PersonalCoreVersion {
  coreVersion: string;
  major: number;
  minor: number;
  patch: number;
}

export const PERSONAL_ANDROID_VERSION_CODE_OFFSET: number;

export function parsePersonalBuildNumber(value: unknown): number | null;
export function parsePersonalCoreVersion(value: unknown): PersonalCoreVersion | null;
export function parsePersonalReleaseVersion(value: unknown): PersonalReleaseVersion | null;
export function isPersonalReleaseVersion(value: unknown): value is string;
export function assertPersonalReleaseVersion(value: unknown): PersonalReleaseVersion;
export function formatPersonalReleaseVersion(coreVersion: unknown, build: number | string): string;
export function personalAndroidVersionCode(build: number | string): number;
export function comparePersonalReleaseVersions(
  left: string | PersonalReleaseVersion,
  right: string | PersonalReleaseVersion,
): number;
export function isNewerPersonalReleaseVersion(
  candidate: string | PersonalReleaseVersion,
  current: string | PersonalReleaseVersion,
): boolean;
export function isNewerPersonalReleaseBuild(
  candidateVersion: string | PersonalReleaseVersion,
  installedBuild: number,
): boolean;
