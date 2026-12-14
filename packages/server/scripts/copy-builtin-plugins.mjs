import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { personalBuiltinPlugins } from "../dist/server/server/plugins/builtin/index.js";

const source = path.resolve(import.meta.dirname, "../../../plugins");
const target = path.resolve(import.meta.dirname, "../dist/server/builtin-plugins");

rmSync(target, { recursive: true, force: true });
cpSync(source, target, {
  recursive: true,
  filter: (file) =>
    !file.split(path.sep).some((segment) => segment === "node_modules" || segment === "test") &&
    !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file) &&
    !file.endsWith(".tsbuildinfo"),
});

// Managed plugins compile in the installed daemon, including read-only releases.
// Resolve their locked runtime dependencies at build time.
for (const id of personalBuiltinPlugins) {
  const directory = path.join(target, "personal", id);
  if (!existsSync(path.join(directory, "paseo-plugin.json"))) {
    throw new Error(`Missing manifest for bundled plugin ${id}`);
  }
  if (!existsSync(path.join(directory, "package-lock.json"))) continue;
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath ?? path.join(path.dirname(process.execPath), "npm"),
      "ci",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    {
      cwd: directory,
      stdio: "inherit",
    },
  );
}
