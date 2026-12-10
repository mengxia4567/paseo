import { createContext } from "react";
import { StyleSheet } from "react-native-unistyles";

export const ChatAppearanceLayoutContext = createContext<number | null>(null);
const CHAT_APPEARANCE_COLUMN_WIDTH = 778;

function appearanceColumn(gutter: number) {
  const width = CHAT_APPEARANCE_COLUMN_WIDTH - gutter * 2;
  return {
    gutter,
    width,
    maxWidth: width,
    padding: { paddingHorizontal: gutter },
  };
}

const compactColumn = appearanceColumn(12);
const wideColumn = appearanceColumn(26);

export function getChatAppearanceColumn(
  enabled: boolean,
  compact: boolean,
  maxWidth: number | undefined,
) {
  if (!enabled) return { width: null, maxWidth, gutter: undefined, padding: undefined };
  return compact ? compactColumn : wideColumn;
}

export const chatAppearanceColumnStyles = StyleSheet.create({
  row: { paddingHorizontal: 0 },
});
