import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { personalBuiltinPlugins } from "../dist/server/server/plugins/builtin/index.js";

const defaultSource = path.resolve(import.meta.dirname, "../../../plugins");
const defaultTarget = path.resolve(import.meta.dirname, "../dist/server/builtin-plugins");
const NPM_CI_ARGS = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"];

export function copyBuiltinPluginsSource(
  source = defaultSource,
  target = defaultTarget,
  { cpSyncImpl = cpSync, rmSyncImpl = rmSync } = {},
) {
  rmSyncImpl(target, { recursive: true, force: true });
  cpSyncImpl(source, target, {
    recursive: true,
    filter: (file) =>
      !file.split(path.sep).some((segment) => segment === "node_modules" || segment === "test") &&
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
      !file.endsWith(".tsbuildinfo"),
  });
}

// Managed plugins compile in the installed daemon, including read-only releases.
// Resolve their locked runtime dependencies at build time.
export function installPersonalPluginDependencies(
  directory,
  id,
  { execFileSyncImpl = execFileSync, env = process.env } = {},
) {
  if (!existsSync(path.join(directory, "paseo-plugin.json"))) {
    throw new Error(`Missing manifest for bundled plugin ${id}`);
  }
  if (!existsSync(path.join(directory, "package-lock.json"))) return false;
  const npmExecPath = env.npm_execpath;
  const options = { cwd: directory, stdio: "inherit" };
  if (npmExecPath && /\.[cm]?js$/i.test(npmExecPath)) {
    execFileSyncImpl(process.execPath, [npmExecPath, ...NPM_CI_ARGS], options);
  } else {
    const npmCommand = npmExecPath ?? path.join(path.dirname(process.execPath), "npm");
    execFileSyncImpl(npmCommand, NPM_CI_ARGS, options);
  }
  return true;
}

export function stageBuiltinPlugins({
  source = defaultSource,
  target = defaultTarget,
  personalIds = personalBuiltinPlugins,
  cpSyncImpl = cpSync,
  rmSyncImpl = rmSync,
  execFileSyncImpl = execFileSync,
  env = process.env,
} = {}) {
  copyBuiltinPluginsSource(source, target, { cpSyncImpl, rmSyncImpl });
  for (const id of personalIds) {
    installPersonalPluginDependencies(path.join(target, "personal", id), id, {
      execFileSyncImpl,
      env,
    });
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  stageBuiltinPlugins();
}
