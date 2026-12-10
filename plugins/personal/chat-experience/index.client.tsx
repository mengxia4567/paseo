import { useSettings, type PluginClientContext } from "@getpaseo/plugin/client";
import { DisplaySettings, preferences } from "./client/settings.js";

export default function contribute(client: PluginClientContext) {
  function SettingsScreen() {
    // Host-qualified so a local change never follows the user to another host. The plugin id
    // remains the fallback key that older builds wrote.
    const settings = useSettings(preferences, { deviceScope: "host-installation" });
    const legacy = useSettings(preferences);
    return <DisplaySettings settings={settings} fallback={legacy} />;
  }

  const cleanup = [
    client.addSettingsScreen({
      id: "display",
      title: "会话外观",
      icon: "SlidersHorizontal",
      Component: SettingsScreen,
    }),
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
  ];
  return () => {
    for (const remove of cleanup) remove();
  };
}
