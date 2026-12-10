import { useCallback } from "react";
import { useRouter } from "expo-router";
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal";
import { withUnistyles } from "react-native-unistyles";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { iconButtonChromeGlyphSize } from "@/components/ui/icon-button-chrome";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { usePluginDisplayName } from "./plugin-list";
import { buildPluginSettingsRoute } from "./settings/routes";
import {
  CHAT_EXPERIENCE_DISPLAY_SCREEN_ID,
  CHAT_EXPERIENCE_PLUGIN_ID,
  useChatAppearanceAvailability,
} from "./use-chat-appearance";

const NO_SHORTCUT: ShortcutKey[] = [];
const ThemedSlidersHorizontal = withUnistyles(SlidersHorizontal, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

export function ChatAppearanceHeaderButton({ serverId }: { serverId: string }) {
  const available = useChatAppearanceAvailability(serverId);
  const name = usePluginDisplayName({ serverId, pluginId: CHAT_EXPERIENCE_PLUGIN_ID });
  const router = useRouter();
  const openSettings = useCallback(() => {
    router.push(
      buildPluginSettingsRoute(
        serverId,
        CHAT_EXPERIENCE_PLUGIN_ID,
        CHAT_EXPERIENCE_DISPLAY_SCREEN_ID,
      ),
    );
  }, [router, serverId]);
  if (!available) return null;
  const label = name ?? CHAT_EXPERIENCE_PLUGIN_ID;
  return (
    <HeaderToggleButton
      onPress={openSettings}
      tooltipLabel={label}
      tooltipKeys={NO_SHORTCUT}
      tooltipSide="bottom"
      accessibilityRole="button"
      accessibilityLabel={label}
      testID="chat-appearance-settings-button"
    >
      <ThemedSlidersHorizontal size={iconButtonChromeGlyphSize("large")} />
    </HeaderToggleButton>
  );
}
