import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { fileURLToPath } from "node:url";
import pino from "pino";
import {
  builtinPlugins,
  personalBuiltinPlugins,
  resolveBuiltinPluginsRoot,
} from "../packages/server/dist/server/server/plugins/builtin/index.js";
import {
  compileDirectoryPlugin,
  compilePlugin,
} from "../packages/server/dist/server/server/plugins/compiler.js";
import { readPluginManifest } from "../packages/server/dist/server/server/plugins/manifest.js";
import { readPluginProviderIcon } from "../packages/server/dist/server/server/plugins/provider-icon.js";
import { PluginRuntime } from "../packages/server/dist/server/server/plugins/runtime.js";
import { stageBuiltinPlugins } from "../packages/server/scripts/copy-builtin-plugins.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packagedRoot = path.join(repoRoot, "packages/server/dist/server/builtin-plugins");

async function findEntry(directory, names) {
  for (const name of names) {
    const entry = path.join(directory, name);
    if ((await stat(entry).catch(() => null))?.isFile()) return entry;
  }
  return null;
}

test("built output starts every listed built-in from its prebuilt bundles", async () => {
  assert.equal(resolveBuiltinPluginsRoot(), packagedRoot);
  const { version } = JSON.parse(
    await readFile(path.join(repoRoot, "packages/server/package.json"), "utf8"),
  );
  const settingsDirectory = await mkdtemp(path.join(os.tmpdir(), "builtin-dist-settings-"));
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "builtin-dist-data-"));
  const runtime = new PluginRuntime(pino({ level: "silent" }), version, {
    settingsDirectory,
    dataDirectory,
    compileBuiltinSource: (directory) => assert.fail(`${directory} was compiled at startup`),
  });
  runtime.bindPaseoSessionHost({
    describeHost: () => ({ id: "builtin-dist-test", label: "builtin-dist-test" }),
    async attachPluginSocket(_pluginId, socket) {
      const closed = new Promise((resolve) => socket.once("close", resolve));
      socket.on("message", (data) => {
        if (typeof data !== "string") return;
        const message = JSON.parse(data);
        if (message.type !== "hello") return;
        socket.send(
          JSON.stringify({
            type: "session",
            message: {
              type: "status",
              payload: {
                status: "server_info",
                serverId: "builtin-dist-test",
                hostname: "builtin-dist-test",
                version,
                features: {},
              },
            },
          }),
        );
      });
      return { closed };
    },
  });
  try {
    for (const id of builtinPlugins) {
      const directory = path.join(packagedRoot, id);
      const prebuilt = JSON.parse(
        await readFile(path.join(directory, "paseo-plugin.bundles.json"), "utf8"),
      );
      const { serverBundle, clientBundle } = await compileDirectoryPlugin(directory, version, id);
      assert.deepEqual(prebuilt, { serverBundle, clientBundle }, `${id} prebuilt bundles differ`);
      await runtime.startBuiltinPlugin({ id, directory });
      for (const { iconPath } of runtime.getProviderRegistrations(id)) {
        if (iconPath) await readPluginProviderIcon(directory, iconPath);
      }
      assert.ok(runtime.catalog().some((plugin) => plugin.id === id));
      if (id.endsWith("-usage-source")) {
        const sourceId = id.slice(0, -"-usage-source".length);
        assert.ok(
          runtime.getUsageSourceRegistrations(id).some((source) => source.id === sourceId),
          `${id} must register usage source ${sourceId}`,
        );
      }
    }
  } finally {
    await runtime.stopAll();
    await rm(settingsDirectory, { recursive: true, force: true });
    await rm(dataDirectory, { recursive: true, force: true });
  }
});

test("packaged personal plugins compile from the shipped directory", async () => {
  const personalRoot = path.join(packagedRoot, "personal");
  assert.equal((await stat(personalRoot)).isDirectory(), true);
  assert.equal((await stat(path.join(personalRoot, "README.md"))).isFile(), true);
  for (const id of personalBuiltinPlugins) {
    const directory = path.join(personalRoot, id);
    assert.equal((await readPluginManifest(directory)).id, id);
    const bundles = await compilePlugin({
      server: await findEntry(directory, ["index.server.ts", "index.server.tsx"]),
      client: await findEntry(directory, ["index.client.ts", "index.client.tsx"]),
    });
    assert.ok(bundles.clientBundle || bundles.serverBundle, `${id} must compile a plugin bundle`);
  }
});

test("personal plugin staging copies sources and installs locked production dependencies", async () => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), "builtin-plugins-stage-"));
  const source = path.join(fixtureRoot, "plugins");
  const target = path.join(fixtureRoot, "dist", "builtin-plugins");
  const plugin = path.join(source, "personal", "demo-plugin");
  try {
    await mkdir(path.join(plugin, "node_modules", "dependency"), { recursive: true });
    await mkdir(path.join(plugin, "test"), { recursive: true });
    await writeFile(path.join(plugin, "paseo-plugin.json"), JSON.stringify({ id: "demo-plugin" }));
    await writeFile(path.join(plugin, "package.json"), JSON.stringify({ name: "demo-plugin" }));
    await writeFile(path.join(plugin, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }));
    await writeFile(path.join(plugin, "index.server.ts"), "export default {};\n");
    await writeFile(path.join(plugin, "index.test.ts"), "test();\n");
    await writeFile(path.join(plugin, "node_modules", "dependency", "index.js"), "");
    await writeFile(path.join(plugin, "test", "fixture.ts"), "");

    const installs = [];
    stageBuiltinPlugins({
      source,
      target,
      personalIds: ["demo-plugin"],
      execFileSyncImpl: (command, args, options) => {
        installs.push({ command, args, options });
      },
      env: { npm_execpath: "/opt/npm/bin/npm-cli.js" },
    });

    const staged = path.join(target, "personal", "demo-plugin");
    assert.equal((await stat(path.join(staged, "paseo-plugin.json"))).isFile(), true);
    assert.equal((await stat(path.join(staged, "package-lock.json"))).isFile(), true);
    assert.equal(await stat(path.join(staged, "index.test.ts")).catch(() => null), null);
    assert.equal(await stat(path.join(staged, "test")).catch(() => null), null);
    assert.equal(await stat(path.join(staged, "node_modules")).catch(() => null), null);
    assert.equal(installs.length, 1);
    assert.equal(installs[0].command, process.execPath);
    assert.deepEqual(installs[0].args, [
      "/opt/npm/bin/npm-cli.js",
      "ci",
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
    assert.equal(installs[0].options.cwd, staged);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
