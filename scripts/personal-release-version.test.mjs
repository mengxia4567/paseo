import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  PERSONAL_ANDROID_VERSION_CODE_OFFSET,
  assertPersonalReleaseVersion,
  comparePersonalReleaseVersions,
  formatPersonalReleaseVersion,
  isNewerPersonalReleaseBuild,
  isNewerPersonalReleaseVersion,
  isPersonalReleaseVersion,
  parsePersonalBuildNumber,
  parsePersonalReleaseVersion,
  personalAndroidVersionCode,
} from "../packages/protocol/personal-release-version.js";

const cliPath = fileURLToPath(new URL("./personal-release-version.mjs", import.meta.url));

test("parses canonical personal release versions", () => {
  assert.deepEqual(parsePersonalReleaseVersion("0.22.3-mx.12"), {
    version: "0.22.3-mx.12",
    coreVersion: "0.22.3",
    build: 12,
  });
  assert.equal(isPersonalReleaseVersion("0.22.3-mx.12"), true);
  assert.deepEqual(assertPersonalReleaseVersion("1.0.0-mx.1"), {
    version: "1.0.0-mx.1",
    coreVersion: "1.0.0",
    build: 1,
  });
});

test("rejects malformed versions and leading-zero bypasses", () => {
  const invalid = [
    "0.22.3",
    "v0.22.3-mx.1",
    "0.22.3-mx.0",
    "0.22.3-mx.01",
    "0.22.3-MX.1",
    "00.22.3-mx.1",
    "0.022.3-mx.1",
    "0.22.03-mx.1",
    "0.22.3-mx.1 ",
    " 0.22.3-mx.1",
    "0.22.3-mx.999999999999999999999",
    "",
    null,
    undefined,
  ];
  for (const value of invalid) {
    assert.equal(parsePersonalReleaseVersion(value), null, String(value));
    assert.equal(isPersonalReleaseVersion(value), false, String(value));
  }
  assert.equal(parsePersonalBuildNumber("01"), null);
  assert.equal(parsePersonalBuildNumber("0"), null);
  assert.equal(parsePersonalBuildNumber("12"), 12);
  assert.throws(() => assertPersonalReleaseVersion("0.22.3-mx.01"), /Invalid personal release/);
});

test("compares builds numerically and avoids leading-zero confusion", () => {
  assert.equal(comparePersonalReleaseVersions("0.22.3-mx.9", "0.22.3-mx.10"), -1);
  assert.equal(comparePersonalReleaseVersions("0.22.3-mx.10", "0.22.3-mx.10"), 0);
  assert.equal(comparePersonalReleaseVersions("0.22.4-mx.10", "0.22.3-mx.10"), 1);
  assert.equal(isNewerPersonalReleaseVersion("0.22.3-mx.10", "0.22.3-mx.9"), true);
  assert.equal(isNewerPersonalReleaseVersion("0.22.3-mx.9", "0.22.3-mx.10"), false);
  assert.equal(isNewerPersonalReleaseBuild("0.22.3-mx.10", 9), true);
  assert.equal(isNewerPersonalReleaseBuild("0.22.3-mx.10", 10), false);
  assert.throws(() => isNewerPersonalReleaseBuild("0.22.3-mx.10", -1), /Invalid installed/);
});

test("formats personal versions and derives Android version codes consistently", () => {
  assert.equal(formatPersonalReleaseVersion("0.22.3", 12), "0.22.3-mx.12");
  assert.equal(formatPersonalReleaseVersion("0.22.3", "12"), "0.22.3-mx.12");
  assert.equal(personalAndroidVersionCode(12), 100_000_012);
  assert.equal(personalAndroidVersionCode(12), PERSONAL_ANDROID_VERSION_CODE_OFFSET + 12);
  assert.throws(() => formatPersonalReleaseVersion("00.22.3", 12), /Invalid personal release core/);
  assert.throws(
    () => formatPersonalReleaseVersion("0.22.3", "012"),
    /Invalid personal release build/,
  );
  assert.throws(() => personalAndroidVersionCode("0"), /Invalid personal release build/);
});

test("the thin CLI exposes the same validation and formatting rules", () => {
  assert.equal(
    execFileSync(process.execPath, [cliPath, "validate-build", "0.22.3-mx.12", "12"], {
      encoding: "utf8",
    }).trim(),
    "0.22.3-mx.12",
  );
  assert.equal(
    execFileSync(process.execPath, [cliPath, "format", "0.22.3", "12"], {
      encoding: "utf8",
    }).trim(),
    "0.22.3-mx.12",
  );
  assert.equal(
    execFileSync(process.execPath, [cliPath, "android-version-code", "12"], {
      encoding: "utf8",
    }).trim(),
    "100000012",
  );

  const mismatchedBuild = spawnSync(
    process.execPath,
    [cliPath, "validate-build", "0.22.3-mx.12", "13"],
    { encoding: "utf8" },
  );
  assert.notEqual(mismatchedBuild.status, 0);
  assert.match(mismatchedBuild.stderr, /does not match build number/);

  const leadingZero = spawnSync(
    process.execPath,
    [cliPath, "validate-build", "0.22.3-mx.012", "12"],
    { encoding: "utf8" },
  );
  assert.notEqual(leadingZero.status, 0);
  assert.match(leadingZero.stderr, /Invalid personal release version/);
});
