// Personal fork version grammar. This module is plain ESM so Node scripts and
// shell wrappers can import it without a build step while app, desktop, and
// server typecheck against personal-release-version.d.ts.

const PERSONAL_RELEASE_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-mx\.([1-9]\d*)$/;
const PERSONAL_CORE_VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const PERSONAL_BUILD_NUMBER_PATTERN = /^[1-9]\d*$/;
const ANDROID_VERSION_CODE_MAX = 2_100_000_000;

export const PERSONAL_ANDROID_VERSION_CODE_OFFSET = 100_000_000;

export function parsePersonalBuildNumber(value) {
  if (typeof value !== "string" || !PERSONAL_BUILD_NUMBER_PATTERN.test(value)) {
    return null;
  }
  const build = Number(value);
  return Number.isSafeInteger(build) && build > 0 ? build : null;
}

export function parsePersonalCoreVersion(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = PERSONAL_CORE_VERSION_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) {
    return null;
  }
  return {
    coreVersion: `${match[1]}.${match[2]}.${match[3]}`,
    major,
    minor,
    patch,
  };
}

export function parsePersonalReleaseVersion(value) {
  if (typeof value !== "string") {
    return null;
  }
  const match = PERSONAL_RELEASE_VERSION_PATTERN.exec(value);
  if (!match) {
    return null;
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const build = Number(match[4]);
  if (![major, minor, patch, build].every(Number.isSafeInteger) || build <= 0) {
    return null;
  }
  return {
    version: value,
    coreVersion: `${match[1]}.${match[2]}.${match[3]}`,
    build,
  };
}

export function isPersonalReleaseVersion(value) {
  return parsePersonalReleaseVersion(value) !== null;
}

export function assertPersonalReleaseVersion(value) {
  const parsed = parsePersonalReleaseVersion(value);
  if (!parsed) {
    throw new Error(
      `Invalid personal release version "${String(value)}". Expected X.Y.Z-mx.N with no leading zeros (for example 0.22.3-mx.12).`,
    );
  }
  return parsed;
}

export function formatPersonalReleaseVersion(coreVersion, build) {
  const core = parsePersonalCoreVersion(coreVersion);
  if (!core) {
    throw new Error(
      `Invalid personal release core version "${String(coreVersion)}". Expected X.Y.Z with no leading zeros.`,
    );
  }
  const buildNumber =
    typeof build === "number" ? build : parsePersonalBuildNumber(String(build ?? ""));
  if (!Number.isSafeInteger(buildNumber) || buildNumber <= 0) {
    throw new Error(`Invalid personal release build "${String(build)}".`);
  }
  return `${core.coreVersion}-mx.${buildNumber}`;
}

export function personalAndroidVersionCode(build) {
  const buildNumber =
    typeof build === "number" ? build : parsePersonalBuildNumber(String(build ?? ""));
  if (!Number.isSafeInteger(buildNumber) || buildNumber <= 0) {
    throw new Error(`Invalid personal release build "${String(build)}".`);
  }
  const versionCode = PERSONAL_ANDROID_VERSION_CODE_OFFSET + buildNumber;
  if (!Number.isSafeInteger(versionCode) || versionCode > ANDROID_VERSION_CODE_MAX) {
    throw new Error(
      `Personal release build "${buildNumber}" exceeds the Android versionCode range.`,
    );
  }
  return versionCode;
}

function toParsedPersonalReleaseVersion(value) {
  return typeof value === "string" ? assertPersonalReleaseVersion(value) : value;
}

/**
 * Personal builds share one monotonically increasing GitHub run number across
 * every platform, and Android versionCode is derived from it. Compare builds
 * numerically first, then fall back to the core semver tuple.
 */
export function comparePersonalReleaseVersions(left, right) {
  const leftVersion = toParsedPersonalReleaseVersion(left);
  const rightVersion = toParsedPersonalReleaseVersion(right);
  if (leftVersion.build !== rightVersion.build) {
    return leftVersion.build > rightVersion.build ? 1 : -1;
  }
  const leftCore = leftVersion.coreVersion.split(".").map(Number);
  const rightCore = rightVersion.coreVersion.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (leftCore[index] !== rightCore[index]) {
      return leftCore[index] > rightCore[index] ? 1 : -1;
    }
  }
  return 0;
}

export function isNewerPersonalReleaseVersion(candidate, current) {
  return comparePersonalReleaseVersions(candidate, current) > 0;
}

export function isNewerPersonalReleaseBuild(candidateVersion, installedBuild) {
  const candidate = toParsedPersonalReleaseVersion(candidateVersion);
  if (!Number.isSafeInteger(installedBuild) || installedBuild < 0) {
    throw new Error(`Invalid installed personal release build "${String(installedBuild)}".`);
  }
  return candidate.build > installedBuild;
}
