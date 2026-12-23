#!/usr/bin/env node
import {
  assertPersonalReleaseVersion,
  formatPersonalReleaseVersion,
  parsePersonalBuildNumber,
  parsePersonalReleaseVersion,
  personalAndroidVersionCode,
} from "../packages/protocol/personal-release-version.js";

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function usage() {
  process.stderr.write(
    [
      "Usage:",
      "  node scripts/personal-release-version.mjs validate <version>",
      "  node scripts/personal-release-version.mjs validate-build <version> <build>",
      "  node scripts/personal-release-version.mjs format <core-version> <build>",
      "  node scripts/personal-release-version.mjs android-version-code <build>",
    ].join("\n") + "\n",
  );
  process.exit(1);
}

const [command, ...args] = process.argv.slice(2);

if (command === "validate") {
  const [version] = args;
  if (args.length !== 1) usage();
  assertPersonalReleaseVersion(version);
  process.stdout.write(`${parsePersonalReleaseVersion(version)?.version}\n`);
} else if (command === "validate-build") {
  const [version, build] = args;
  if (args.length !== 2) usage();
  const parsed = assertPersonalReleaseVersion(version);
  const expectedBuild = parsePersonalBuildNumber(build);
  if (expectedBuild === null) {
    fail(`Invalid personal release build number "${build}".`);
  }
  if (parsed.build !== expectedBuild) {
    fail(`Personal release version "${version}" does not match build number ${build}.`);
  }
  process.stdout.write(`${parsed.version}\n`);
} else if (command === "format") {
  const [coreVersion, build] = args;
  if (args.length !== 2) usage();
  process.stdout.write(`${formatPersonalReleaseVersion(coreVersion, build)}\n`);
} else if (command === "android-version-code") {
  const [build] = args;
  if (args.length !== 1) usage();
  process.stdout.write(`${personalAndroidVersionCode(build)}\n`);
} else {
  usage();
}
