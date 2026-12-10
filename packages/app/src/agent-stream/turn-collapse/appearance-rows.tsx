import { memo, useCallback, useMemo } from "react";
import { Platform, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import Brain from "lucide-react-native/icons/brain";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import FilePenLine from "lucide-react-native/icons/file-pen-line";
import FilePlus from "lucide-react-native/icons/file-plus";
import FileText from "lucide-react-native/icons/file-text";
import Search from "lucide-react-native/icons/search";
import Terminal from "lucide-react-native/icons/terminal";
import Wrench from "lucide-react-native/icons/wrench";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { useToolCallExpanded } from "@/tool-calls/expansion-context";
import { useDisclosureHold } from "../disclosure";
import type { getChatAppearanceActivity } from "./chat-appearance";

type Activity = NonNullable<ReturnType<typeof getChatAppearanceActivity>>;
type Category = Activity["category"];

const categoryIcons = {
  thought: Brain,
  read: FileText,
  search: Search,
  edit: FilePenLine,
  write: FilePlus,
  command: Terminal,
  other: Wrench,
} satisfies Record<Category, typeof Brain>;
const categories = Object.keys(categoryIcons) as Category[];
const ThemedRight = withUnistyles(ChevronRight);
const ThemedDown = withUnistyles(ChevronDown);
const ThemedCheck = withUnistyles(Check);
const mutedIcon = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const successIcon = (theme: Theme) => ({ color: theme.colors.chatAppearance.success });
const commandIcon = (theme: Theme) => ({ color: theme.colors.chatAppearance.command });
const accentIcon = (theme: Theme) => ({ color: theme.colors.accent });

const ThemedCategoryIcon = withUnistyles(function CategoryIcon({
  category,
  color,
}: {
  category: Category;
  color?: string;
}) {
  const Icon = categoryIcons[category];
  return <Icon size={15} color={color} />;
});

function categoryColor(category: Category) {
  if (category === "command") return commandIcon;
  if (category === "edit" || category === "write") return successIcon;
  return accentIcon;
}

export function ChatAppearanceSummary({
  counts,
  expanded,
  onToggle,
}: {
  counts: Record<Category, number>;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const Chevron = expanded ? ThemedDown : ThemedRight;
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const label = t("turnSummary.process");
  const details = categories
    .filter((category) => counts[category] > 0)
    .map((category) => `${counts[category]} ${t(`turnSummary.activity.${category}`)}`)
    .join(" · ");

  return (
    <View testID="turn-summary">
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${details}`}
        accessibilityState={accessibilityState}
        onPress={onToggle}
        style={styles.summary}
        highlightStyle={styles.highlight}
        testID="chat-appearance-summary"
      >
        <Chevron size={14} uniProps={mutedIcon} />
        <ThemedCheck size={16} uniProps={successIcon} />
        <View style={styles.summaryLabel}>
          <Text style={styles.label}>{label}</Text>
          <Text style={styles.counts} testID="chat-appearance-counts">
            {details}
          </Text>
        </View>
      </PressHighlight>
    </View>
  );
}

export const ChatAppearanceActivityCard = memo(function ChatAppearanceActivityCard({
  itemId,
  activity,
}: {
  itemId: string;
  activity: Activity;
}) {
  const { t } = useTranslation();
  const hold = useDisclosureHold();
  const { expanded, toggle } = useToolCallExpanded({
    callId: itemId,
    defaultExpanded: false,
    standalone: false,
  });
  const onPress = useCallback(() => hold(toggle), [hold, toggle]);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  const Chevron = expanded ? ThemedDown : ThemedRight;
  const label = t(`turnSummary.activity.${activity.category}`);

  return (
    <View style={styles.card} testID="chat-experience-card">
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={activity.title ? `${label}: ${activity.title}` : label}
        accessibilityState={accessibilityState}
        onPress={onPress}
        style={styles.cardHeader}
        highlightStyle={styles.highlight}
      >
        <Chevron size={14} uniProps={mutedIcon} />
        <ThemedCategoryIcon
          category={activity.category}
          uniProps={categoryColor(activity.category)}
        />
        <Text style={styles.label}>{label}</Text>
        <Text numberOfLines={1} style={styles.title}>
          {activity.title}
        </Text>
        <ThemedCheck size={15} uniProps={successIcon} />
      </PressHighlight>
      {expanded ? (
        <Text selectable style={styles.detail} testID="chat-experience-card-body">
          {activity.detail}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  summary: {
    minHeight: 44,
    maxWidth: "100%",
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
  },
  summaryLabel: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: Platform.OS === "android" ? "column" : "row",
    flexWrap: "wrap",
    alignItems: Platform.OS === "android" ? "flex-start" : "baseline",
    columnGap: 10,
  },
  counts: {
    fontSize: 12,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  card: {
    minWidth: 0,
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 6,
  },
  cardHeader: {
    minHeight: Platform.OS === "android" ? 44 : 38,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 5,
    gap: 8,
  },
  highlight: { backgroundColor: theme.colors.surface2 },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    flexShrink: 1,
  },
  title: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    minWidth: 0,
    flex: 1,
  },
  detail: {
    backgroundColor: theme.colors.chatAppearance.code,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: 12,
    lineHeight: 19,
    padding: 8,
    marginHorizontal: 8,
    marginBottom: 8,
    borderRadius: 4,
    ...(Platform.OS === "web" ? { overflowWrap: "anywhere" as const } : {}),
  },
}));
