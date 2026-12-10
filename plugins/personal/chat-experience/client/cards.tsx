import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  PluginTimelineItemProps,
  PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon, StreamedText } from "@getpaseo/plugin/client/ui";
import { z } from "zod";

const presentations = {
  shell: { label: "命令", icon: "Terminal" },
  read: { label: "读取", icon: "FileText" },
  edit: { label: "改动", icon: "FilePen" },
  write: { label: "写入", icon: "FilePlus" },
  search: { label: "搜索", icon: "Search" },
  reasoning: { label: "思考", icon: "Lightbulb" },
} as const;

export const cardSchema = z.object({
  kind: z.enum(["shell", "read", "edit", "write", "search", "reasoning"]),
  title: z.string(),
  body: z.string(),
});
type CardData = z.output<typeof cardSchema>;
type ToolItem = Parameters<
  PluginTimelineTransformerContribution<"tool_call">["transform"]
>[0]["item"];

export function toolCard(item: ToolItem, phase: "streaming" | "complete"): CardData | undefined {
  if (
    phase !== "complete" ||
    item.status !== "completed" ||
    item.agentMessage ||
    item.mcp ||
    /^(AskUserQuestion|ExitPlanMode)$/i.test(item.name)
  )
    return undefined;
  const text = toolText(item.detail);
  if (!text) return undefined;
  const { title, body } = text;
  if (!title.trim() || !body?.trim() || body.length > 16_000) return undefined;
  return { kind: text.kind, title, body };
}

function toolText(
  detail: ToolItem["detail"],
): { kind: Exclude<CardData["kind"], "reasoning">; title: string; body?: string } | undefined {
  const kind = detail.type;
  let title: string;
  let body: string | undefined;
  switch (kind) {
    case "shell":
      if (detail.exitCode != null && detail.exitCode !== 0) return undefined;
      title = detail.command;
      body = [detail.command, detail.cwd, detail.output].filter(Boolean).join("\n\n");
      break;
    case "read":
    case "write":
      title = detail.filePath;
      body = detail.content;
      break;
    case "edit":
      title = detail.filePath;
      body =
        detail.unifiedDiff || [detail.oldString, detail.newString].filter(Boolean).join("\n\n");
      break;
    case "search":
      if (detail.toolName === "web_search" || detail.webResults?.length) return undefined;
      title = detail.query;
      body = detail.content || detail.filePaths?.join("\n");
      break;
    default:
      return undefined;
  }
  return { kind, title, body };
}

export function ActivityCard({ item: { data }, theme, layout }: PluginTimelineItemProps<CardData>) {
  const [open, setOpen] = useState(false);
  const { label, icon } = presentations[data.kind];
  const colors = theme.colors;
  const toggle = useCallback(() => setOpen((previous) => !previous), []);
  const accessibilityState = useMemo(() => ({ expanded: open }), [open]);
  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 6,
          backgroundColor: colors.surface1,
        },
        row: {
          minHeight: layout.compact ? 44 : 36,
          paddingHorizontal: 9,
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
        },
        glyph: { width: 15, alignItems: "center" },
        label: { color: colors.foreground, fontWeight: "600" },
        title: { flex: 1, minWidth: 0, color: colors.foregroundMuted },
        body: {
          marginHorizontal: 8,
          marginBottom: 8,
          padding: 8,
          borderRadius: 4,
          backgroundColor: colors.surface0,
        },
        code: { color: colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 },
      }),
    [colors, layout.compact],
  );
  return (
    <View testID="chat-experience-card" style={styles.card}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={data.title ? `${label}: ${data.title}` : label}
        accessibilityState={accessibilityState}
        onPress={toggle}
        style={styles.row}
      >
        <View style={styles.glyph}>
          <Icon
            name={open ? "ChevronDown" : "ChevronRight"}
            color={colors.foregroundMuted}
            size={14}
          />
        </View>
        <View style={styles.glyph}>
          <Icon name={icon} color={colors.accent} size={15} />
        </View>
        <Text style={styles.label}>{label}</Text>
        <Text numberOfLines={1} style={styles.title}>
          {data.title}
        </Text>
        <View style={styles.glyph}>
          <Icon name="Check" color={colors.foregroundMuted} size={14} />
        </View>
      </Pressable>
      {open ? (
        <View testID="chat-experience-card-body" style={styles.body}>
          {data.kind === "reasoning" ? (
            <StreamedText text={data.body} phase="complete" selectable />
          ) : (
            <Text selectable style={styles.code}>
              {data.body}
            </Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
