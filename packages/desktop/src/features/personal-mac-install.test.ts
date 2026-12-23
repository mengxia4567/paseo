import { execFile, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMacUpdateInstallerScript,
  cleanupMacUpdateArtifacts,
  lipoArchForNodeArch,
  MAC_UPDATE_STAGE_PREFIX,
  macUpdateBackupPath,
  macUpdateStageRoot,
  resolveMacBundlePath,
} from "./personal-mac-install";

const execFileAsync = promisify(execFile);
const NONCE = "0123456789abcdef0123456789abcdef";

interface Fixture {
  root: string;
  target: string;
  stageRoot: string;
  stagedApp: string;
  receipt: string;
  tempRoot: string;
  openLog: string;
  marker: string;
  installer: string;
}

const fixtures: string[] = [];

afterEach(() => {
  for (const root of fixtures.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeExecutable(filePath: string, contents: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, contents);
  chmodSync(filePath, 0o755);
}

function fakeNewAppScript(): string {
  return `#!/bin/bash
set -u
nonce=""
receipt=""
for arg in "$@"; do
  case "$arg" in
    --paseo-update-nonce=*) nonce="\${arg#*=}" ;;
    --paseo-update-receipt=*) receipt="\${arg#*=}" ;;
  esac
done
if [[ -n "\${FAKE_BACKUP_PATH:-}" ]]; then
  if [[ -e "$FAKE_BACKUP_PATH" ]]; then
    printf 'backup-present' > "\${FAKE_MARKER:?}"
  else
    printf 'backup-missing' > "\${FAKE_MARKER:?}"
  fi
fi
case "\${FAKE_NEW_APP_MODE:-missing-receipt}" in
  write-receipt)
    printf '{"nonce":"%s","status":"ready"}' "$nonce" > "$receipt"
    if [[ -n "\${FAKE_NEW_PID_FILE:-}" ]]; then
      printf '%s' "$$" > "$FAKE_NEW_PID_FILE"
    fi
    sleep 30
    ;;
  wrong-nonce)
    printf '{"nonce":"ffffffffffffffffffffffffffffffff","status":"ready"}' > "$receipt"
    if [[ -n "\${FAKE_NEW_PID_FILE:-}" ]]; then
      printf '%s' "$$" > "$FAKE_NEW_PID_FILE"
    fi
    sleep 30
    ;;
  exit-error)
    exit 1
    ;;
  missing-receipt)
    sleep 30
    ;;
esac
`;
}

function createFixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), "paseo-mac-install-"));
  fixtures.push(root);
  const target = path.join(root, "Paseo.app");
  const stageRoot = macUpdateStageRoot(target, 5, NONCE);
  const stagedApp = path.join(stageRoot, "Paseo.app");
  const tempRoot = path.join(root, "paseo-personal-update-5");
  const receipt = path.join(stageRoot, `receipt-${NONCE}.json`);
  const openLog = path.join(root, "open.log");
  const marker = path.join(root, "marker.txt");
  const installer = path.join(root, "install-update.sh");

  writeExecutable(
    path.join(target, "Contents", "MacOS", "Paseo"),
    '#!/bin/bash\nprintf "old" > "$FAKE_VERSION_FILE"\nsleep 30\n',
  );
  writeFileSync(path.join(target, "version.txt"), "old");
  writeExecutable(path.join(stagedApp, "Contents", "MacOS", "Paseo"), fakeNewAppScript());
  writeFileSync(path.join(stagedApp, "version.txt"), "new");
  mkdirSync(tempRoot, { recursive: true });
  writeFileSync(path.join(tempRoot, "temp.txt"), "temp");
  writeExecutable(
    path.join(root, "open-stub.sh"),
    `#!/bin/bash\nprintf '%s' "$1" > "${openLog}"\n`,
  );
  writeFileSync(installer, buildMacUpdateInstallerScript());
  chmodSync(installer, 0o700);

  return { root, target, stageRoot, stagedApp, receipt, tempRoot, openLog, marker, installer };
}

async function runInstaller(
  fixture: Fixture,
  options: {
    appPid: number;
    waitTimeout?: number;
    receiptTimeout?: number;
    mode?: string;
    newPidFile?: string;
  },
): Promise<{ code: number | null; stderr: string }> {
  try {
    const result = await execFileAsync(
      "/bin/bash",
      [
        fixture.installer,
        String(options.appPid),
        fixture.target,
        fixture.stagedApp,
        fixture.stageRoot,
        NONCE,
        fixture.receipt,
        String(options.waitTimeout ?? 5),
        String(options.receiptTimeout ?? 5),
        fixture.tempRoot,
      ],
      {
        env: {
          ...process.env,
          PASEO_UPDATE_OPEN_BIN: path.join(fixture.root, "open-stub.sh"),
          FAKE_NEW_APP_MODE: options.mode ?? "write-receipt",
          FAKE_VERSION_FILE: path.join(fixture.root, "old-version.txt"),
          FAKE_BACKUP_PATH: macUpdateBackupPath(fixture.target),
          FAKE_MARKER: fixture.marker,
          ...(options.newPidFile ? { FAKE_NEW_PID_FILE: options.newPidFile } : {}),
        },
        timeout: 15_000,
      },
    );
    return { code: 0, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number | null; stderr?: string };
    return { code: failure.code ?? 1, stderr: failure.stderr ?? "" };
  }
}

async function waitForProcessExit(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

describe("personal Mac install helpers", () => {
  it("resolves the app bundle from the executable path", () => {
    expect(resolveMacBundlePath("/Applications/Paseo.app/Contents/MacOS/Paseo")).toBe(
      "/Applications/Paseo.app",
    );
  });

  it("maps Electron architectures to lipo names", () => {
    expect(lipoArchForNodeArch("arm64")).toBe("arm64");
    expect(lipoArchForNodeArch("x64")).toBe("x86_64");
  });

  it("builds a helper that waits with a deadline, launches with a nonce, and rolls back", () => {
    const script = buildMacUpdateInstallerScript();
    expect(script).toContain("timed out waiting for the running app to quit");
    expect(script).toContain("an update backup already exists");
    expect(script).toContain("new_pid=$!");
    expect(script).toContain("--paseo-update-nonce=");
    expect(script).toContain("--paseo-update-receipt=");
    expect(script).toContain('"$backup" "$target"');
    expect(script).toContain('"${stage_root}/failed-Paseo.app"');
    expect(script).toContain('rm -rf "$backup"');
    expect(script).toContain("receipt_ready");
    expect(script).toContain("relaunch_old");
    expect(script).toContain("interrupt_swap");
  });
});

describe("personal Mac update artifact cleanup", () => {
  it("removes a stale backup beside the installed app and prunes old stage directories", async () => {
    const fixture = createFixture();
    const backup = macUpdateBackupPath(fixture.target);
    mkdirSync(backup);
    writeFileSync(path.join(backup, "version.txt"), "old-backup");
    const staleStage = path.join(fixture.root, `${MAC_UPDATE_STAGE_PREFIX}stale`);
    mkdirSync(staleStage);
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    utimesSync(staleStage, oldTime, oldTime);

    const result = await cleanupMacUpdateArtifacts({ targetApp: fixture.target });

    expect(result).toEqual({
      restoredBackup: false,
      removedStaleBackup: true,
      removedStaleStages: 1,
    });
    expect(existsSync(backup)).toBe(false);
    expect(existsSync(staleStage)).toBe(false);
    expect(existsSync(fixture.stageRoot)).toBe(true);
  });

  it("restores a valid backup when the installed bundle is missing", async () => {
    const fixture = createFixture();
    const backup = macUpdateBackupPath(fixture.target);
    renameSync(fixture.target, backup);

    const result = await cleanupMacUpdateArtifacts({ targetApp: fixture.target });

    expect(result.restoredBackup).toBe(true);
    expect(existsSync(backup)).toBe(false);
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
  });
});

describe("personal Mac installer script", () => {
  it("keeps the old backup until the new app writes a valid startup receipt", async () => {
    const fixture = createFixture();
    const newPidFile = path.join(fixture.root, "new.pid");

    const result = await runInstaller(fixture, {
      appPid: 999_999,
      mode: "write-receipt",
      newPidFile,
      receiptTimeout: 5,
    });

    expect(result.code).toBe(0);
    expect(readFileSync(fixture.marker, "utf8")).toBe("backup-present");
    expect(existsSync(macUpdateBackupPath(fixture.target))).toBe(false);
    expect(existsSync(fixture.stageRoot)).toBe(false);
    expect(existsSync(fixture.tempRoot)).toBe(false);
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("new");
    expect(existsSync(path.join(fixture.target, "Contents", "MacOS", "Paseo"))).toBe(true);

    const newPid = Number(readFileSync(newPidFile, "utf8"));
    if (Number.isInteger(newPid) && newPid > 0) {
      try {
        process.kill(newPid, "SIGKILL");
      } catch {
        // The fake app may already have exited.
      }
    }
  });

  it("restores the old app, keeps failed state, and reopens it when the new app exits early", async () => {
    const fixture = createFixture();

    const result = await runInstaller(fixture, {
      appPid: 999_999,
      mode: "exit-error",
      receiptTimeout: 5,
    });

    expect(result.code).not.toBe(0);
    expect(existsSync(macUpdateBackupPath(fixture.target))).toBe(false);
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
    expect(existsSync(path.join(fixture.stageRoot, "failed-Paseo.app"))).toBe(true);
    expect(
      readFileSync(path.join(fixture.stageRoot, "failed-Paseo.app", "version.txt"), "utf8"),
    ).toBe("new");
    expect(readFileSync(path.join(fixture.stageRoot, "install-failed.txt"), "utf8")).toContain(
      "new app exited before acknowledging startup",
    );
    expect(readFileSync(fixture.openLog, "utf8")).toBe(fixture.target);
    expect(existsSync(fixture.tempRoot)).toBe(true);
  });

  it("rejects a receipt with the wrong nonce, terminates the new process, and rolls back", async () => {
    const fixture = createFixture();
    const newPidFile = path.join(fixture.root, "wrong-nonce.pid");

    const result = await runInstaller(fixture, {
      appPid: 999_999,
      mode: "wrong-nonce",
      receiptTimeout: 1,
      newPidFile,
    });

    expect(result.code).not.toBe(0);
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
    expect(existsSync(path.join(fixture.stageRoot, "failed-Paseo.app"))).toBe(true);
    const newPid = Number(readFileSync(newPidFile, "utf8"));
    expect(Number.isInteger(newPid) && newPid > 0).toBe(true);
    await expect(waitForProcessExit(newPid)).resolves.toBe(true);
    expect(readFileSync(fixture.openLog, "utf8")).toBe(fixture.target);
  });

  it("times out waiting for a running old app without touching the installed bundle", async () => {
    const fixture = createFixture();
    const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
    try {
      const result = await runInstaller(fixture, {
        appPid: sleeper.pid ?? 999_999,
        waitTimeout: 1,
        mode: "write-receipt",
      });

      expect(result.code).not.toBe(0);
      expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
      expect(existsSync(macUpdateBackupPath(fixture.target))).toBe(false);
      expect(existsSync(fixture.stagedApp)).toBe(true);
      expect(existsSync(fixture.openLog)).toBe(false);
      expect(readFileSync(path.join(fixture.stageRoot, "install-failed.txt"), "utf8")).toContain(
        "timed out waiting for the running app to quit",
      );
    } finally {
      sleeper.kill("SIGKILL");
    }
  });

  it("refuses to overwrite an existing backup", async () => {
    const fixture = createFixture();
    const backup = macUpdateBackupPath(fixture.target);
    mkdirSync(backup);
    writeFileSync(path.join(backup, "keep.txt"), "keep");

    const result = await runInstaller(fixture, {
      appPid: 999_999,
      mode: "write-receipt",
    });

    expect(result.code).not.toBe(0);
    expect(readFileSync(path.join(backup, "keep.txt"), "utf8")).toBe("keep");
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
    expect(readFileSync(fixture.openLog, "utf8")).toBe(fixture.target);
  });

  it("reopens the old app when a preflight check fails after the updater has handed off", async () => {
    const fixture = createFixture();
    rmSync(fixture.stagedApp, { recursive: true, force: true });

    const result = await runInstaller(fixture, {
      appPid: 999_999,
      mode: "write-receipt",
    });

    expect(result.code).not.toBe(0);
    expect(readFileSync(path.join(fixture.target, "version.txt"), "utf8")).toBe("old");
    expect(readFileSync(fixture.openLog, "utf8")).toBe(fixture.target);
  });
});
