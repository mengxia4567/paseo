import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import { BeautifulChatSettingsPage } from "./client/settings-page";
import { embedFonts } from "./client/components/embed-fonts";
import { installFrostedGlass } from "./client/components/frosted";
import { installShimmer } from "./client/components/shimmer";
import { installPointerGlow } from "./client/components/glow";
import { parseMarkdown } from "./client/components/markdown/parse";
import {
  areEnhancerPreferencesReady,
  getEnhancerPreferences,
  initializeEnhancerPreferences,
  subscribeEnhancerPreferences,
} from "./client/preferences";
import {
  checklistKey,
  isSupersededChecklist,
  subscribeSupersededChecklist,
} from "./client/components/checklist-live";
import {
  isSupersededReasoning,
  reasoningKey,
  subscribeSupersededReasoning,
} from "./client/components/reasoning-live";
import { buildToolCallPayload } from "./client/tool-call-data";
import {
  LiveToolCallRenderer,
  LiveReasoningRenderer,
  LiveTodoRenderer,
  LiveUserMessageRenderer,
  LiveNoticeRenderer,
  LiveAssistantRenderer,
} from "./client/live-renderers";

type JsonValue = boolean | null | number | string | JsonValue[] | { [key: string]: JsonValue };

// A generative-UI fence open line (```ui / ```app, up to three spaces of
// indent, backticks or tildes), mirroring the fence languages generative-UI
// plugins accept. Matched case-insensitively; `uix`-style suffixes don't count.
const GENUI_FENCE = /(?:^|\n) {0,3}(?:`{3,}|~{3,})[ \t]*(?:ui|app)(?![A-Za-z0-9_-])/i;

function toJsonValue(value: unknown): JsonValue {
  return value as JsonValue;
}

export default function contribute(client: PluginClientContext) {
  // Preferences live on the host, so iOS and Android keep them too.
  void initializeEnhancerPreferences((contract, input) => client.rpc(contract, input));
  // Install the bundled faces before any surface paints.
  const removeFonts = embedFonts();
  const removeFrost = installFrostedGlass();
  const removeShimmer = installShimmer();
  const removeGlow = installPointerGlow();
  // The host draws  rows itself; this only re-chromes them.
  // Paseo's Ctrl+F cannot reveal rows this plugin draws; this bar can.
  // Add copy, open, and reveal actions to path targets.

  // Configuration lives in the host Settings area. The plugin has no showcase
  // surface, panels, or Command Center item.
  const removeSettings = client.addSettingsScreen({
    id: "chat-presentation",
    title: "Chat presentation",
    icon: "Blocks",
    Component: BeautifulChatSettingsPage,
  });

  // Live chat timeline interception: render real tool calls, reasoning, and todos with enhanced UI.
  const registerToolTransformer = () =>
    client.addTimelineTransformer({
      id: "omp-enhanced-tool-call",
      query: { itemType: "tool_call" },
      transform({ item, phase }) {
        if (item.type !== "tool_call") return undefined;
        if (item.agentMessage) return undefined;
        return {
          items: [
            {
              type: "plugin" as const,
              kind: "omp-tool-call",
              version: 1,
              // `metadata` carries the host's `source`/`customType`: omp's
              // retry, fallback and goal rows share a tool name, and the
              // unclaimed `custom` messages are only identifiable there.
              data: buildToolCallPayload(item, phase) as unknown as JsonValue,
            },
          ],
        };
      },
    });
  let removeToolTransformer = registerToolTransformer();

  const removeToolRenderer = client.addTimelineRenderer({
    kind: "omp-tool-call",
    version: 1,
    schema: z.object({
      name: z.string(),
      status: z.string(),
      detail: z.record(z.string(), z.unknown()).optional(),
      callId: z.string().optional(),
      error: z.string().nullable().optional(),
      phase: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    Component: LiveToolCallRenderer,
  });

  const registerReasoningTransformer = () =>
    client.addTimelineTransformer({
      id: "omp-enhanced-reasoning",
      query: { itemType: "reasoning" },
      transform({ item, phase }) {
        if (item.type !== "reasoning") return undefined;
        const key = reasoningKey(item.text);
        if (
          phase !== "streaming" &&
          getEnhancerPreferences().latestReasoningOnly &&
          isSupersededReasoning(key)
        ) {
          return { items: [] };
        }
        return {
          items: [
            {
              type: "plugin" as const,
              kind: "omp-reasoning",
              version: 1,
              data: {
                text: item.text,
                phase,
                key,
              },
            },
          ],
        };
      },
    });
  let removeReasoningTransformer = registerReasoningTransformer();
  let reasoningRefresh: NodeJS.Timeout | undefined;
  const refreshReasoningTransformer = () => {
    removeReasoningTransformer();
    removeReasoningTransformer = registerReasoningTransformer();
  };
  // Refresh at most once per frame. A timer, not a frame callback, also runs in a hidden window.
  const stopSupersededReasoningWatch = subscribeSupersededReasoning(() => {
    if (reasoningRefresh !== undefined || !getEnhancerPreferences().latestReasoningOnly) return;
    reasoningRefresh = setTimeout(() => {
      reasoningRefresh = undefined;
      refreshReasoningTransformer();
    }, 16);
  });
  let latestReasoningOnly = getEnhancerPreferences().latestReasoningOnly;
  const stopReasoningPrefWatch = subscribeEnhancerPreferences(() => {
    const next = getEnhancerPreferences().latestReasoningOnly;
    if (next === latestReasoningOnly) return;
    latestReasoningOnly = next;
    clearTimeout(reasoningRefresh);
    reasoningRefresh = undefined;
    refreshReasoningTransformer();
  });
  const removeReasoningRenderer = client.addTimelineRenderer({
    kind: "omp-reasoning",
    version: 1,
    schema: z.object({
      text: z.string(),
      phase: z.string().optional(),
      key: z.string().optional(),
    }),
    Component: LiveReasoningRenderer,
  });

  // Transformers have no agent context. Suppress only content that no observed agent needs as its newest list.
  const registerTodoTransformer = () =>
    client.addTimelineTransformer({
      id: "omp-enhanced-todo",
      query: { itemType: "todo" },
      transform({ item }) {
        if (item.type !== "todo") return undefined;
        const key = checklistKey(item.items);
        if (getEnhancerPreferences().liveChecklist && isSupersededChecklist(key))
          return { items: [] };
        return {
          items: [
            {
              type: "plugin" as const,
              kind: "omp-todo",
              version: 1,
              data: { items: toJsonValue(item.items), key },
            },
          ],
        };
      },
    });
  let removeTodoTransformer = registerTodoTransformer();
  let todoRefresh: NodeJS.Timeout | undefined;
  const refreshTodoTransformer = () => {
    removeTodoTransformer();
    removeTodoTransformer = registerTodoTransformer();
  };
  // Refresh at most once per frame. A timer, not a frame callback, also runs in a hidden window.
  const stopSupersededWatch = subscribeSupersededChecklist(() => {
    if (todoRefresh !== undefined || !getEnhancerPreferences().liveChecklist) return;
    todoRefresh = setTimeout(() => {
      todoRefresh = undefined;
      refreshTodoTransformer();
    }, 16);
  });
  let liveChecklist = getEnhancerPreferences().liveChecklist;
  const stopChecklistWatch = subscribeEnhancerPreferences(() => {
    const next = getEnhancerPreferences().liveChecklist;
    if (next === liveChecklist) return;
    liveChecklist = next;
    clearTimeout(todoRefresh);
    todoRefresh = undefined;
    refreshTodoTransformer();
  });

  const removeTodoRenderer = client.addTimelineRenderer({
    kind: "omp-todo",
    version: 1,
    schema: z.object({
      items: z.array(z.record(z.string(), z.unknown())),
      key: z.string(),
    }),
    Component: LiveTodoRenderer,
  });

  const registerUserTransformer = () =>
    client.addTimelineTransformer({
      id: "omp-enhanced-user-message",
      query: { itemType: "user_message" },
      transform({ item }) {
        if (item.type !== "user_message") return undefined;
        if (!areEnhancerPreferencesReady() || !getEnhancerPreferences().enhancedUserBubble)
          return undefined;
        return {
          items: [
            {
              type: "plugin" as const,
              kind: "omp-user-message",
              version: 1,
              data: toJsonValue({
                text: item.text,
                ...(item.messageId ? { messageId: item.messageId } : {}),
              }),
            },
          ],
        };
      },
    });

  const removeUserRenderer = client.addTimelineRenderer({
    kind: "omp-user-message",
    version: 1,
    schema: z.object({
      text: z.string(),
      images: z.array(z.string()).optional(),
      messageId: z.string().optional(),
    }),
    Component: LiveUserMessageRenderer,
  });

  // The assistant's reply. A reply the plugin should not own is left to the host.
  const registerAssistantTransformer = () =>
    client.addTimelineTransformer({
      id: "omp-enhanced-assistant",
      query: { itemType: "assistant_message" },
      transform({ item, phase }) {
        if (phase === "streaming") return undefined;
        if (item.type !== "assistant_message") return undefined;
        if (!areEnhancerPreferencesReady() || !getEnhancerPreferences().assistantMarkdown) {
          return undefined;
        }
        if (!item.text.trim()) return undefined;
        // A generative-UI fence (```ui / ```app) is rendered by its own plugin's
        // timeline items; claiming the message here would strand it as a plain
        // code block, because Paseo applies only the first transformer that
        // claims a message.
        if (GENUI_FENCE.test(item.text)) return undefined;
        // Paseo renders Mermaid diagrams; the plugin's code renderer only shows their source.
        if (
          /mermaid/i.test(item.text) &&
          parseMarkdown(item.text).some(
            (block) => block.kind === "code" && block.language.toLowerCase() === "mermaid",
          )
        ) {
          return undefined;
        }
        return {
          items: [
            {
              type: "plugin" as const,
              kind: "omp-assistant",
              version: 1,
              data: { text: item.text },
            },
          ],
        };
      },
    });

  let removeUserTransformer = registerUserTransformer();
  let removeAssistantTransformer = registerAssistantTransformer();
  // Paseo caches transformed rows per transformer. Re-register both when the
  // saved preferences arrive or either choice changes, so rows already drawn
  // follow it too.
  const messageOwnership = () => {
    const preferences = getEnhancerPreferences();
    const ready = areEnhancerPreferencesReady();
    return `${ready}:${ready && preferences.enhancedUserBubble}:${ready && preferences.assistantMarkdown}`;
  };
  let ownership = messageOwnership();
  const stopOwnershipWatch = subscribeEnhancerPreferences(() => {
    const next = messageOwnership();
    if (next === ownership) return;
    ownership = next;
    removeUserTransformer();
    removeAssistantTransformer();
    removeUserTransformer = registerUserTransformer();
    removeAssistantTransformer = registerAssistantTransformer();
  });

  const removeAssistantRenderer = client.addTimelineRenderer({
    kind: "omp-assistant",
    version: 1,
    schema: z.object({ text: z.string() }),
    Component: LiveAssistantRenderer,
  });

  const removeNotificationTransformer = client.addTimelineTransformer({
    id: "enhanced-notification",
    query: { itemType: "notification" },
    transform({ item }) {
      return {
        items: [
          {
            type: "plugin",
            kind: "omp-notice",
            version: 1,
            data: { level: item.level, message: item.message },
          },
        ],
      };
    },
  });

  const removeCompactionTransformer = client.addTimelineTransformer({
    id: "enhanced-compaction",
    query: { itemType: "compaction" },
    transform({ item }) {
      const title = item.status === "loading" ? "正在压缩上下文…" : "上下文已压缩";
      const count = item.preTokens === undefined ? "" : `（压缩前 ${item.preTokens} tokens）`;
      return {
        items: [
          {
            type: "plugin",
            kind: "omp-notice",
            version: 1,
            data: { level: "info", message: title + count },
          },
        ],
      };
    },
  });

  const removeErrorTransformer = client.addTimelineTransformer({
    id: "omp-enhanced-error",
    query: { itemType: "error" },
    transform({ item }) {
      if (item.type !== "error") return undefined;
      return {
        items: [
          {
            type: "plugin" as const,
            kind: "omp-notice",
            version: 1,
            data: { level: "error", message: item.message, fatal: true },
          },
        ],
      };
    },
  });

  const removeNoticeRenderer = client.addTimelineRenderer({
    kind: "omp-notice",
    version: 1,
    schema: z.object({
      level: z.string(),
      message: z.string(),
      fatal: z.boolean().optional(),
    }),
    Component: LiveNoticeRenderer,
  });

  return () => {
    removeFonts();
    removeFrost();
    removeShimmer();
    removeGlow();
    removeToolTransformer();
    removeToolRenderer();
    stopSupersededReasoningWatch();
    stopReasoningPrefWatch();
    clearTimeout(reasoningRefresh);
    removeReasoningTransformer();
    removeReasoningRenderer();
    stopSupersededWatch();
    stopChecklistWatch();
    clearTimeout(todoRefresh);
    removeTodoTransformer();
    removeTodoRenderer();
    stopOwnershipWatch();
    removeUserTransformer();
    removeUserRenderer();
    removeAssistantTransformer();
    removeAssistantRenderer();
    removeSettings();
    removeCompactionTransformer();
    removeNotificationTransformer();
    removeErrorTransformer();
    removeNoticeRenderer();
  };
}
