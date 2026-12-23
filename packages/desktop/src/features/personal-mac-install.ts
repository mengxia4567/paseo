import { existsSync } from "node:fs";
import { lstat, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";

export const MAC_UPDATE_BACKUP_SUFFIX = ".paseo-update-backup";
export const MAC_UPDATE_STAGE_PREFIX = ".paseo-update-stage-";
export const MAC_UPDATE_DEFAULT_QUIT_TIMEOUT_SECONDS = 30;
export const MAC_UPDATE_DEFAULT_RECEIPT_TIMEOUT_SECONDS = 60;
export const MAC_UPDATE_ARTIFACT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function resolveMacBundlePath(execPath: string): string {
  const contentsDir = path.dirname(path.dirname(execPath));
  if (path.basename(contentsDir) !== "Contents") {
    throw new Error(`Unexpected macOS executable path: ${execPath}`);
  }
  return path.dirname(contentsDir);
}

export function lipoArchForNodeArch(arch: NodeJS.Architecture): string {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x86_64";
  throw new Error(`Unsupported macOS architecture: ${arch}`);
}

export function macUpdateBackupPath(targetApp: string): string {
  return `${targetApp}${MAC_UPDATE_BACKUP_SUFFIX}`;
}

export function macUpdateStageRoot(targetApp: string, build: number, nonce: string): string {
  return path.join(path.dirname(targetApp), `${MAC_UPDATE_STAGE_PREFIX}${build}-${nonce}`);
}

export interface MacUpdateArtifactCleanup {
  restoredBackup: boolean;
  removedStaleBackup: boolean;
  removedStaleStages: number;
}

/**
 * Recover or retire artifacts left by an interrupted macOS update. A backup with no installed app
 * is restored atomically; a backup beside a healthy installed app is stale and is removed so it
 * cannot block future updates. Stage directories older than the retention window are pruned best
 * effort.
 */
export async function cleanupMacUpdateArtifacts(input: {
  targetApp: string;
  nowMs?: number;
  maxStageAgeMs?: number;
}): Promise<MacUpdateArtifactCleanup> {
  const backup = macUpdateBackupPath(input.targetApp);
  let restoredBackup = false;
  let removedStaleBackup = false;
  if (existsSync(backup)) {
    if (!existsSync(input.targetApp)) {
      await rename(backup, input.targetApp);
      restoredBackup = true;
    } else {
      await rm(backup, { recursive: true, force: true });
      removedStaleBackup = true;
    }
  }

  let removedStaleStages = 0;
  const nowMs = input.nowMs ?? Date.now();
  const maxStageAgeMs = input.maxStageAgeMs ?? MAC_UPDATE_ARTIFACT_MAX_AGE_MS;
  try {
    for (const entry of await readdir(path.dirname(input.targetApp))) {
      if (!entry.startsWith(MAC_UPDATE_STAGE_PREFIX)) continue;
      const fullPath = path.join(path.dirname(input.targetApp), entry);
      const metadata = await lstat(fullPath);
      if (nowMs - metadata.mtimeMs < maxStageAgeMs) continue;
      await rm(fullPath, { recursive: true, force: true });
      removedStaleStages += 1;
    }
  } catch {
    // Pruning diagnostics is best effort; the install path still guards its own backup.
  }
  return { restoredBackup, removedStaleBackup, removedStaleStages };
}

export function buildMacUpdateInstallerScript(): string {
  return `#!/bin/bash
set -u

app_pid="\${1:-}"
target="\${2:-}"
staged_app="\${3:-}"
stage_root="\${4:-}"
nonce="\${5:-}"
receipt="\${6:-}"
wait_timeout="\${7:-30}"
receipt_timeout="\${8:-60}"
temp_root="\${9:-}"
open_bin="\${PASEO_UPDATE_OPEN_BIN:-/usr/bin/open}"
backup="\${target}.paseo-update-backup"
new_binary="\${target}/Contents/MacOS/Paseo"

write_failure_reason() {
  local reason="$1"
  printf 'reason=%s\\nnonce=%s\\n' "$reason" "$nonce" >&2
  if [[ -n "$stage_root" && -d "$stage_root" ]]; then
    printf 'reason=%s\\nnonce=%s\\n' "$reason" "$nonce" > "\${stage_root}/install-failed.txt" 2>/dev/null || true
  fi
}

fail_before_swap() {
  write_failure_reason "$1"
  if [[ "\${2:-}" != "keep-running" ]]; then
    relaunch_old
  fi
  exit 1
}

process_running() {
  local pid="$1"
  local stat
  stat="$(ps -p "$pid" -o stat= 2>/dev/null || true)"
  stat="\${stat//[[:space:]]/}"
  [[ -n "$stat" && "$stat" != *Z* ]]
}

relaunch_old() {
  # The updater normally quits the old app shortly after handing off. Wait for that exit before
  # reopening so we do not race it with a duplicate launch.
  local wait_deadline=$((SECONDS + wait_timeout))
  while process_running "$app_pid" && (( SECONDS < wait_deadline )); do
    sleep 0.2
  done
  if ! process_running "$app_pid" && [[ -d "$target" ]]; then
    "$open_bin" "$target" >/dev/null 2>&1 || true
  fi
}

for value in "$app_pid" "$target" "$staged_app" "$stage_root" "$nonce" "$receipt"; do
  if [[ -z "$value" ]]; then
    echo "paseo-update: missing required installer argument" >&2
    exit 2
  fi
done
if [[ ! "$app_pid" =~ ^[0-9]+$ ]]; then
  echo "paseo-update: invalid process id" >&2
  exit 2
fi
if [[ ! "$nonce" =~ ^[0-9a-fA-F]{16,64}$ ]]; then
  echo "paseo-update: invalid update nonce" >&2
  exit 2
fi
if [[ ! "$wait_timeout" =~ ^[0-9]+$ || ! "$receipt_timeout" =~ ^[0-9]+$ ]]; then
  echo "paseo-update: invalid timeout" >&2
  exit 2
fi
if [[ "\${receipt##*/}" != "receipt-\${nonce}.json" ]]; then
  echo "paseo-update: invalid receipt path" >&2
  exit 2
fi

if [[ ! -d "$staged_app" ]]; then
  fail_before_swap "staged app is missing"
fi
if [[ ! -d "$target" ]]; then
  fail_before_swap "installed app is missing"
fi
if [[ -e "$backup" ]]; then
  fail_before_swap "an update backup already exists"
fi

wait_start=$SECONDS
while process_running "$app_pid"; do
  if (( SECONDS - wait_start >= wait_timeout )); then
    fail_before_swap "timed out waiting for the running app to quit" "keep-running"
  fi
  sleep 0.2
done

swapping=0
interrupt_swap() {
  if [[ "$swapping" -eq 1 && -e "$backup" ]]; then
    if [[ -e "$target" ]]; then
      mv "$target" "\${stage_root}/interrupted-Paseo.app" 2>/dev/null || true
    fi
    mv "$backup" "$target" 2>/dev/null || true
  fi
  write_failure_reason "installer interrupted during swap"
  exit 1
}
trap interrupt_swap HUP INT TERM

swapping=1
if ! mv "$target" "$backup"; then
  swapping=0
  fail_before_swap "could not move the installed app to backup"
fi
if ! mv "$staged_app" "$target"; then
  swapping=0
  mv "$backup" "$target" 2>/dev/null || true
  fail_before_swap "could not move the staged app into place"
fi
swapping=0
trap - HUP INT TERM
xattr -dr com.apple.quarantine "$target" 2>/dev/null || true

new_pid=""

rollback() {
  local reason="$1"
  if [[ -n "$new_pid" ]] && process_running "$new_pid"; then
    kill "$new_pid" 2>/dev/null || true
    local kill_deadline=$((SECONDS + 5))
    while process_running "$new_pid" && (( SECONDS < kill_deadline )); do
      sleep 0.2
    done
    if process_running "$new_pid"; then
      kill -9 "$new_pid" 2>/dev/null || true
      sleep 0.2
    fi
  fi
  if [[ -e "$target" ]]; then
    mv "$target" "\${stage_root}/failed-Paseo.app" 2>/dev/null || rm -rf "$target"
  fi
  if [[ -e "$backup" ]]; then
    mv "$backup" "$target" 2>/dev/null || true
  fi
  write_failure_reason "$reason"
  if [[ -x "$open_bin" ]]; then
    "$open_bin" "$target" >/dev/null 2>&1 || true
  elif [[ -x "$new_binary" ]]; then
    "$new_binary" >/dev/null 2>&1 &
  fi
  exit 1
}

receipt_ready() {
  [[ -f "$receipt" ]] || return 1
  grep -Fq "\\"nonce\\":\\"\${nonce}\\"" "$receipt" 2>/dev/null || return 1
  grep -Fq '"status":"ready"' "$receipt" 2>/dev/null || return 1
  return 0
}

complete_success() {
  rm -rf "$backup"
  rm -rf "$stage_root"
  if [[ -n "$temp_root" && "$temp_root" != "$stage_root" ]]; then
    rm -rf "$temp_root"
  fi
  exit 0
}

if [[ ! -x "$new_binary" ]]; then
  rollback "installed app has no executable"
fi

"$new_binary" "--paseo-update-nonce=\${nonce}" "--paseo-update-receipt=\${receipt}" >/dev/null 2>&1 &
new_pid=$!

started_at=$SECONDS
while true; do
  if receipt_ready; then
    complete_success
  fi
  if ! process_running "$new_pid"; then
    sleep 0.2
    if receipt_ready; then
      complete_success
    fi
    rollback "new app exited before acknowledging startup"
  fi
  if (( SECONDS - started_at >= receipt_timeout )); then
    rollback "timed out waiting for the new app startup receipt"
  fi
  sleep 0.2
done
`;
}
