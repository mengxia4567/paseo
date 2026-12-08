import path from "node:path";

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

export function buildMacUpdateInstallerScript(): string {
  return `#!/bin/bash
set -euo pipefail

app_pid="$1"
target="$2"
staged_app="$3"
stage_root="$4"
backup="\${target}.paseo-update-backup"

while kill -0 "$app_pid" 2>/dev/null; do
  sleep 0.2
done

rm -rf "$backup"
if [[ -e "$target" ]]; then
  mv "$target" "$backup"
fi

if mv "$staged_app" "$target"; then
  xattr -dr com.apple.quarantine "$target" 2>/dev/null || true
  rm -rf "$backup" "$stage_root"
  open "$target"
else
  rm -rf "$target"
  if [[ -e "$backup" ]]; then
    mv "$backup" "$target"
  fi
  exit 1
fi
`;
}
