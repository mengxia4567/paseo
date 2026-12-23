import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const modulePath = new URL(
  "../packages/app/modules/paseo-personal-update/android/src/main/java/sh/paseo/update/PaseoPersonalUpdateModule.kt",
  import.meta.url,
);

test("Android native update exposes one atomic verify-and-install operation", () => {
  const source = readFileSync(modulePath, "utf8");

  assert.match(source, /AsyncFunction\("verifyAndInstall"\)/);
  assert.doesNotMatch(source, /AsyncFunction\("verify"\)/);
  assert.doesNotMatch(source, /AsyncFunction\("install"\)/);
  assert.match(source, /canRequestPackageInstalls\(\)/);
  assert.match(source, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(source, /paseo-update-verified/);
  assert.match(source, /source\.delete\(\)/);
  assert.match(source, /verified\.delete\(\)/);

  // Validation runs against the native-owned copy, and only that copy is
  // handed to the system installer after all checks pass.
  const copyIndex = source.indexOf("val verified = File(verifiedDir");
  const packageCheckIndex = source.indexOf("getPackageArchiveInfo(verified.path");
  const startActivityIndex = source.indexOf("activity.startActivity(intent)");
  assert.ok(copyIndex > 0 && packageCheckIndex > copyIndex);
  assert.ok(startActivityIndex > packageCheckIndex);
  assert.match(source, /source\.delete\(\)\s+val uri = FileProvider/);
});
