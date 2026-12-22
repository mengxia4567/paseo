import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const builtinPlugins = [
  "antigravity-provider",
  "claude-usage-source",
  "cloudflared-tunnel",
  "codex-usage-source",
  "copilot-usage-source",
  "cursor-usage-source",
  "fx-provider",
  "goose-provider",
  "grok-usage-source",
  "hermes-provider",
  "hoplite-provider",
  "kimi-usage-source",
  "minimax-usage-source",
  "mistral-vibe-provider",
  "muse-provider",
  "omp-usage-source",
  "opencode-go-usage-source",
  "openrouter-host-usage-source",
  "tailscale-funnel",
  "worktree-include",
  "zai-usage-source",
] as const;

export const personalBuiltinPlugins: readonly string[] = [];

export function resolveBuiltinPluginsRoot(moduleUrl: string | URL = import.meta.url): string {
  const moduleDir = path.dirname(fileURLToPath(moduleUrl));
  const archiveSegment = `${path.sep}app.asar${path.sep}`;
  const archiveIndex = moduleDir.indexOf(archiveSegment);
  if (archiveIndex !== -1) {
    // esbuild runs outside Electron's filesystem shim and cannot read archive entries.
    return path.join(moduleDir.slice(0, archiveIndex), "builtin-plugins");
  }
  const candidates = [
    path.resolve(moduleDir, "..", "..", "..", "builtin-plugins"),
    path.resolve(moduleDir, "..", "..", "..", "..", "..", "..", "plugins"),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

export function isPersonalBuiltinPlugin(id: string): boolean {
  return personalBuiltinPlugins.some((pluginId) => pluginId === id);
}

// COMPAT(personalBuiltins): keep retired opt-ins in config so an older build can restore them.
export function isRetiredPersonalBuiltinSource(id: string, sourcePath: string): boolean {
  return (
    (id === "chat-experience" && sourcePath === "builtin:chat-experience") ||
    (id === "beautiful-chat" && sourcePath === "builtin:beautiful-chat")
  );
}

export interface BuiltinPlugin {
  id: string;
  directory: string;
}

export class BuiltinPluginLoader {
  readonly ids: ReadonlySet<string>;
  readonly managed: ReadonlyMap<string, string>;

  constructor(
    private readonly root = resolveBuiltinPluginsRoot(),
    private readonly list: readonly string[] = builtinPlugins,
    personal: readonly string[] = list === builtinPlugins ? personalBuiltinPlugins : [],
  ) {
    this.ids = new Set([...list, ...personal]);
    this.managed = new Map(personal.map((id) => [id, path.join(root, "personal", id)]));
  }

  async load(start: (plugin: BuiltinPlugin) => Promise<void>): Promise<void> {
    for (const id of this.list) {
      await start({ id, directory: path.join(this.root, id) });
    }
  }
}
