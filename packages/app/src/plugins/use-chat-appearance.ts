import AsyncStorage from "@react-native-async-storage/async-storage";
import { defineSettings } from "@getpaseo/plugin";
import type { PluginListItem } from "@getpaseo/protocol/messages";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { useReplicaQuery } from "@/data/query";
import { queryClient as appQueryClient } from "@/data/query-client";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { pluginExecutionApprovals } from "./execution-approval";
import { usePluginList } from "./plugin-list";
import { useInstalledPlugin, usePluginCatalogStatus } from "./registry";
import { createDeviceSettings } from "./settings/device";

export const CHAT_EXPERIENCE_PLUGIN_ID = "chat-experience";
export const CHAT_EXPERIENCE_DISPLAY_SCREEN_ID = "display";

/**
 * The personal chat appearance plugin's device setting. The id, scope and version must match
 * `plugins/personal/chat-experience/client/settings.tsx`: both read one device key so the
 * settings screen and the chat read the same value.
 */
const displaySettings = defineSettings({
  id: CHAT_EXPERIENCE_DISPLAY_SCREEN_ID,
  scope: "device",
  version: 1,
  schema: z.object({ cards: z.boolean().default(true) }),
});

const deviceSettings = createDeviceSettings(AsyncStorage);

const LEGACY_INSTALLATION_ID = CHAT_EXPERIENCE_PLUGIN_ID;
const MANAGED_PLUGIN_SUFFIX = `/personal/${CHAT_EXPERIENCE_PLUGIN_ID}`;

/** The device key is per host installation, not shared by every host that runs the plugin. */
export function chatAppearanceInstallationId(serverId: string): string {
  return `${serverId}/${CHAT_EXPERIENCE_PLUGIN_ID}`;
}

/** The catalog fields that prove a plugin is the managed personal build, not a directory copy. */
export type ChatAppearancePlugin = Pick<
  PluginListItem,
  "builtin" | "enabled" | "installation" | "path" | "source" | "status"
>;

export type ChatAppearancePreferenceRead =
  | { status: "pending" }
  | { status: "ready"; revision: string; cards: boolean }
  | { status: "invalid" };

export interface ChatAppearanceGateInput {
  serverId: string | null | undefined;
  plugin: ChatAppearancePlugin | null | undefined;
  /** The host has installed its current plugin catalog, not an earlier one. */
  catalogReady: boolean;
  /** The registry evaluated this plugin's client bundle. */
  installed: boolean;
  /** This device approved running the plugin's client code. */
  approved: boolean;
  /** Resolved card preference; `undefined` while the device setting is still unread. */
  cards: boolean | undefined;
}

/**
 * A trusted managed builtin is `builtin` in the daemon's list, running from the bundled catalog,
 * and living in the bundled `personal/chat-experience` directory. A directory install that reuses
 * the id is not trusted.
 */
export function isManagedChatExperiencePlugin(
  plugin: ChatAppearancePlugin | null | undefined,
): boolean {
  if (!plugin || plugin.builtin !== true || plugin.enabled !== true) return false;
  if (plugin.status !== "running") return false;
  if (plugin.installation !== undefined || plugin.source !== undefined) return false;
  const path = plugin.path?.replace(/\\/g, "/").replace(/\/+$/, "");
  return Boolean(path && path.endsWith(MANAGED_PLUGIN_SUFFIX));
}

/**
 * A host's own value wins once it exists. Before that, the value older builds stored for the
 * plugin id is a read-only fallback, so an explicit `false` keeps native rows on every host but
 * a new local choice is never copied to another host. `undefined` means "not resolved yet".
 */
export function resolveChatAppearanceCards(
  host: ChatAppearancePreferenceRead,
  legacy: ChatAppearancePreferenceRead,
): boolean | undefined {
  if (host.status === "pending") return undefined;
  if (host.status === "invalid") return false;
  if (host.revision !== "missing") return host.cards;
  if (legacy.status === "pending") return undefined;
  if (legacy.status === "invalid") return false;
  return legacy.cards;
}

/**
 * The personal chat appearance turns on only when the chat's host has the managed builtin
 * enabled and running, its current catalog evaluated its client bundle with approval, and the
 * device setting has resolved on. Until all of that is known it stays off.
 */
export function shouldUseChatAppearance(input: ChatAppearanceGateInput): boolean {
  if (!input.serverId?.trim()) return false;
  if (!input.catalogReady) return false;
  if (!isManagedChatExperiencePlugin(input.plugin)) return false;
  if (!input.installed || !input.approved) return false;
  return input.cards === true;
}

function usePreference(
  installationId: string | null,
  enabled: boolean,
): ChatAppearancePreferenceRead {
  const read = useMemo(
    () => (installationId ? deviceSettings(installationId, displaySettings) : null),
    [installationId],
  );
  const query = useReplicaQuery(
    {
      queryKey: [
        "plugin-device-settings",
        installationId,
        CHAT_EXPERIENCE_DISPLAY_SCREEN_ID,
        displaySettings.version,
      ] as const,
      pushEvent: "plugin_device_settings_saved",
      queryFn: () => {
        if (!read) throw new Error("No chat appearance installation");
        return read.read();
      },
      retry: false,
      enabled: enabled && read !== null,
    },
    appQueryClient,
  );
  return useMemo<ChatAppearancePreferenceRead>(() => {
    if (!enabled || query.isPending) return { status: "pending" };
    if (query.isError || !query.data || query.data.status !== "ready") return { status: "invalid" };
    const parsed = displaySettings.schema.safeParse(query.data.values);
    if (!parsed.success) return { status: "invalid" };
    return { status: "ready", revision: query.data.revision, cards: parsed.data.cards };
  }, [enabled, query.isPending, query.isError, query.data]);
}

function useChatAppearanceCards(serverId: string | null): boolean | undefined {
  const host = usePreference(
    serverId ? chatAppearanceInstallationId(serverId) : null,
    serverId !== null,
  );
  const legacyEnabled = serverId !== null && host.status === "ready" && host.revision === "missing";
  const legacy = usePreference(LEGACY_INSTALLATION_ID, legacyEnabled);
  return resolveChatAppearanceCards(host, legacy);
}

function useChatAppearanceApproved(serverId: string | null): boolean {
  useEffect(() => {
    void pluginExecutionApprovals.load();
  }, []);
  const read = useCallback(
    () =>
      Boolean(
        serverId &&
        pluginExecutionApprovals.getDecision(serverId, CHAT_EXPERIENCE_PLUGIN_ID) === "approved",
      ),
    [serverId],
  );
  return useSyncExternalStore(pluginExecutionApprovals.subscribe, read, read);
}

/**
 * Whether this chat should render the personal appearance layout. Safe to call outside plugin
 * surfaces; it never reads or writes the host's own chat display setting.
 */
export function useChatAppearanceAvailability(serverId: string | null | undefined): boolean {
  const resolvedServerId = serverId?.trim() || null;
  const connected = useHostRuntimeIsConnected(resolvedServerId ?? "");
  const plugins = usePluginList(resolvedServerId ?? "", { enabled: resolvedServerId !== null });
  const plugin = useMemo(
    () => plugins.data?.find((candidate) => candidate.id === CHAT_EXPERIENCE_PLUGIN_ID) ?? null,
    [plugins.data],
  );
  const catalogStatus = usePluginCatalogStatus(resolvedServerId ?? "");
  const installation = useInstalledPlugin(resolvedServerId ?? "", CHAT_EXPERIENCE_PLUGIN_ID);
  // Older bundles supply their own row replacements. Do not layer a second presentation on them.
  const installed = Boolean(
    installation &&
    installation.timelineTransformers.length === 0 &&
    installation.settingsScreens.some((screen) => screen.id === CHAT_EXPERIENCE_DISPLAY_SCREEN_ID),
  );
  const approved = useChatAppearanceApproved(resolvedServerId);
  return (
    connected &&
    shouldUseChatAppearance({
      serverId: resolvedServerId,
      plugin,
      catalogReady: catalogStatus === "ready",
      installed,
      approved,
      cards: true,
    })
  );
}

export function useChatAppearance(serverId: string | null | undefined): boolean {
  const available = useChatAppearanceAvailability(serverId);
  const cards = useChatAppearanceCards(available ? serverId?.trim() || null : null);
  return available && cards === true;
}
