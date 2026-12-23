import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { load } from "js-yaml";

const repoRoot = new URL("../", import.meta.url);
const workflowsDir = new URL(".github/workflows/", repoRoot);
const releaseWorkflowPath = new URL("personal-release.yml", workflowsDir);
const macWorkflowPath = new URL("personal-mac.yml", workflowsDir);

function loadYaml(path) {
  return load(readFileSync(path, "utf8"));
}

function jobStepsText(job) {
  return (job?.steps ?? []).map((step) => step.run ?? "").join("\n");
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  return value === undefined ? [] : [value];
}

test("keeps exactly two personal workflows", () => {
  assert.deepEqual(
    readdirSync(workflowsDir)
      .filter((name) => name.startsWith("personal-"))
      .sort(),
    ["personal-mac.yml", "personal-release.yml"],
  );
});

test("personal-release gates Android, Linux, and publishing behind verify", () => {
  const workflow = loadYaml(releaseWorkflowPath);
  const jobs = workflow.jobs;
  assert.ok(jobs.verify, "verify job must exist");
  assert.ok(asArray(jobs.android.needs).includes("verify"));
  assert.ok(asArray(jobs.linux.needs).includes("verify"));
  assert.ok(asArray(jobs.publish.needs).includes("verify"));
  assert.ok(asArray(jobs.publish.needs).includes("android"));
  assert.ok(asArray(jobs.publish.needs).includes("linux"));

  const verifySteps = jobStepsText(jobs.verify);
  assert.match(verifySteps, /npm run build:server/);
  assert.match(verifySteps, /npm run typecheck/);
  assert.match(verifySteps, /npm run lint/);
  assert.match(verifySteps, /npx vitest run/);
  assert.match(verifySteps, /node --test[\s\S]*scripts\/personal-release-version\.test\.mjs/);
  assert.match(verifySteps, /scripts\/personal-workflows\.test\.mjs/);
  assert.match(verifySteps, /scripts\/personal-android-update\.test\.mjs/);

  const setupNodes = JSON.stringify(jobs.verify);
  assert.match(setupNodes, /"node-version":"22"/);
});

test("personal-release publishes a pending Mac status and uses the shared version formatter", () => {
  const workflow = loadYaml(releaseWorkflowPath);
  const versionSteps = jobStepsText(workflow.jobs.version);
  assert.match(versionSteps, /scripts\/personal-release-version\.mjs format/);
  assert.doesNotMatch(versionSteps, /-mx\./);

  const androidSteps = jobStepsText(workflow.jobs.android);
  assert.match(androidSteps, /personal-release-version\.mjs android-version-code/);

  const publishSteps = jobStepsText(workflow.jobs.publish);
  assert.match(publishSteps, /macStatus:\s*"pending"/);
});

test("personal-mac confirms the same Personal Release run's verify job", () => {
  const workflow = loadYaml(macWorkflowPath);
  const version = workflow.jobs.version;
  assert.equal(version.outputs.run_id, "${{ steps.build.outputs.run_id }}");

  const versionSteps = jobStepsText(version);
  assert.match(versionSteps, /actions\/runs\/\$RELEASE_RUN_ID\/jobs/);
  assert.match(versionSteps, /select\(\.name == "verify"\)/);
  assert.match(versionSteps, /verify_conclusion.*!= "success"/);
  assert.match(versionSteps, /remaining=\$\{remaining\}s/);
  assert.match(versionSteps, /last_error=\$\{last_error\}/);
  assert.match(versionSteps, /run_status.*completed/);
  assert.match(versionSteps, /run_conclusion/);

  const publishSteps = jobStepsText(workflow.jobs.publish);
  assert.match(publishSteps, /actions\/runs\/\$RELEASE_RUN_ID\/jobs/);
  assert.match(publishSteps, /verify_line.*!= "completed success"/);

  for (const steps of [versionSteps, publishSteps]) {
    const jobQueries = steps
      .split("\n")
      .filter((line) => line.includes("actions/runs/$RELEASE_RUN_ID/jobs"));
    assert.ok(jobQueries.length > 0);
    assert.ok(jobQueries.every((line) => line.includes("gh api -X GET")));
  }
});

test("personal-mac publish always reports ready or failed without leaking logs or tokens", () => {
  const workflow = loadYaml(macWorkflowPath);
  const publish = workflow.jobs.publish;
  assert.equal(publish.if, "always()");

  const steps = jobStepsText(publish);
  assert.match(steps, /report_mac_status/);
  assert.match(steps, /--arg mac_status "ready"/);
  assert.match(steps, /\.macStatus = \$mac_status/);
  assert.match(steps, /\.macStatus = \$status/);
  assert.match(steps, /report_mac_status failed/);
  assert.match(steps, /MACOS_RESULT/);
  assert.match(steps, /remaining=\$\{remaining\}s/);
  assert.match(steps, /last_error=\$\{last_error\}/);
  assert.match(steps, /run_conclusion.*!= "success"/);
  assert.match(steps, /gh release upload "\$tag"[\s\S]*paseo-update\.json/);

  // The public manifest update must only touch macStatus, never local logs or secrets.
  const jqStatements = [...steps.matchAll(/jq[^\n]*/g)].map((match) => match[0]);
  assert.ok(jqStatements.length > 0);
  assert.ok(
    steps
      .split("\n")
      .filter((line) => line.includes(".macStatus"))
      .every((line) => !/log|token|secret|key|passphrase/i.test(line)),
  );
  assert.doesNotMatch(steps, /paseo-update\.json.*(log|token|secret)/i);
});

test("personal-mac gives x64 a longer timeout, a retry, and a local fallback note", () => {
  let workflow;
  try {
    workflow = loadYaml(macWorkflowPath);
  } catch (error) {
    assert.fail(`personal-mac.yml is not valid YAML: ${error}`);
  }
  const matrix = workflow.jobs.macos.strategy.matrix.include;
  const arm64 = matrix.find((entry) => entry.arch === "arm64");
  const x64 = matrix.find((entry) => entry.arch === "x64");
  assert.ok(arm64 && x64);
  assert.ok(x64.timeout_minutes > arm64.timeout_minutes);
  assert.ok(x64.build_attempts > arm64.build_attempts);
  assert.equal(workflow.jobs.macos["timeout-minutes"], "${{ matrix.timeout_minutes }}");
  const steps = jobStepsText(workflow.jobs.macos);
  assert.match(steps, /Local fallback/);
});

test("personal release scripts share one version parser instead of local regexes", () => {
  const buildScript = readFileSync(new URL("scripts/build-personal-apk.sh", repoRoot), "utf8");
  const signScript = readFileSync(new URL("scripts/sign-personal-apk.sh", repoRoot), "utf8");
  assert.match(buildScript, /scripts\/personal-release-version\.mjs" validate-build/);
  assert.match(buildScript, /scripts\/personal-release-version\.mjs" android-version-code/);
  assert.match(signScript, /scripts\/personal-release-version\.mjs" validate-build/);
  assert.match(signScript, /scripts\/personal-release-version\.mjs" android-version-code/);
  assert.doesNotMatch(buildScript, /-mx\\\./);
  assert.doesNotMatch(signScript, /-mx\\\./);
});
