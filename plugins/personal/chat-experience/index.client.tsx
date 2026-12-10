import { useEffect } from "react";
import { useSettings, type PluginClientContext } from "@getpaseo/plugin/client";
import { ActivityCard, cardSchema, toolCard } from "./client/cards.js";
import { DisplaySettings, preferences } from "./client/settings.js";

export default function contribute(client: PluginClientContext) {
  const cleanup = [
    client.addTimelineRenderer({
      kind: "activity-card",
      version: 1,
      schema: cardSchema,
      Component: ActivityCard,
    }),
  ];
  let cardsEnabled = false;
  let disposed = false;
  let transformers: (() => void)[] = [];

  function setCardsEnabled(enabled: boolean) {
    if (disposed || cardsEnabled === enabled) return;
    cardsEnabled = enabled;
    for (const remove of transformers) remove();
    transformers = [];
    if (enabled) {
      transformers.push(
        client.addTimelineTransformer({
          id: "tool-card",
          query: { itemType: "tool_call" },
          transform({ item, phase }) {
            const data = toolCard(item, phase);
            return data
              ? { items: [{ type: "plugin", kind: "activity-card", version: 1, data }] }
              : undefined;
          },
        }),
        client.addTimelineTransformer({
          id: "reasoning-card",
          query: { itemType: "reasoning" },
          transform({ item, phase }) {
            if (phase !== "complete" || !item.text.trim() || item.text.length > 16_000)
              return undefined;
            return {
              items: [
                {
                  type: "plugin",
                  kind: "activity-card",
                  version: 1,
                  data: { kind: "reasoning", title: "", body: item.text },
                },
              ],
            };
          },
        }),
      );
    }
  }

  function useCardSettings() {
    const settings = useSettings(preferences);
    const enabled = settings.status === "ready" && settings.values.cards;
    useEffect(() => setCardsEnabled(enabled), [enabled]);
    return settings;
  }

  function SettingsScreen() {
    const settings = useCardSettings();
    return <DisplaySettings settings={settings} />;
  }

  // The SDK reads device preferences inside mounted surfaces. The footer owns no visible row.
  function ChatPreferences() {
    useCardSettings();
    return null;
  }

  cleanup.push(
    client.addSettingsScreen({
      id: "display",
      title: "会话外观",
      icon: "SlidersHorizontal",
      Component: SettingsScreen,
    }),
    client.addChatFooterItem({ id: "display-preferences", Component: ChatPreferences }),
    client.addTheme({
      id: "chat-dark",
      name: "会话深色",
      appearance: "dark",
      colors: {
        background: "#171b1d",
        foreground: "#e9eeed",
        raised: "#202628",
        control: "#283033",
        border: "#354043",
        accent: "#8adbc4",
        mutedForeground: "#aab9bb",
        ring: "#8adbc4",
        sidebar: "#131719",
        surface3: "#244039",
      },
    }),
    client.addTheme({
      id: "chat-light",
      name: "会话浅色",
      appearance: "light",
      colors: {
        background: "#fcfdfd",
        foreground: "#192826",
        raised: "#f0f5f4",
        control: "#e5eeec",
        border: "#cdd9d8",
        accent: "#176956",
        mutedForeground: "#50635f",
        ring: "#176956",
        sidebar: "#f0f4f4",
        surface3: "#e3f1ec",
      },
    }),
  );
  return () => {
    disposed = true;
    for (const remove of [...transformers, ...cleanup]) remove();
  };
}
