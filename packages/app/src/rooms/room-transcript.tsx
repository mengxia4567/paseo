import { useCallback, useEffect, useRef } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomDetail, RoomMessage } from "@getpaseo/protocol/rooms/types";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { hexColorWithAlpha } from "@/utils/color";
import type { Theme } from "@/styles/theme";
import { RoomAvatar } from "./room-avatar";
import { splitMentionSegments } from "./mention";
import type { RoomDirectoryAgent } from "./directory";
import { directoryAgentById } from "./directory";

export function RoomTranscript({
  serverId,
  room,
  directory,
  loadingEarlier,
  onLoadEarlier,
  onAddMembers,
}: {
  serverId: string;
  room: RoomDetail;
  directory: RoomDirectoryAgent[];
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onAddMembers: () => void;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<ScrollView>(null);
  const stickToBottom = useRef(true);
  const lastCount = useRef(room.messages.length);

  useEffect(() => {
    if (room.messages.length !== lastCount.current && stickToBottom.current) {
      scrollRef.current?.scrollToEnd({ animated: false });
    }
    lastCount.current = room.messages.length;
  }, [room.messages.length, room.id]);

  useEffect(() => {
    stickToBottom.current = true;
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [room.id]);

  const handleScroll = useCallback(
    (event: {
      nativeEvent: {
        contentOffset: { y: number };
        contentSize: { height: number };
        layoutMeasurement: { height: number };
      };
    }) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      stickToBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
    },
    [],
  );

  if (room.messages.length === 0) {
    return (
      <View style={styles.empty} testID="rooms-transcript-empty">
        <Text style={styles.emptyTitle}>{t("rooms.emptyTranscriptTitle")}</Text>
        <Text style={styles.emptyBody}>{t("rooms.emptyTranscriptBody")}</Text>
        <Button variant="secondary" onPress={onAddMembers} testID="rooms-empty-add-members">
          {t("rooms.addMembers")}
        </Button>
      </View>
    );
  }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={styles.contentContainer}
      testID="rooms-transcript"
      onScroll={handleScroll}
      scrollEventThrottle={16}
    >
      <View style={styles.content}>
        {room.hasEarlierMessages ? (
          <Button
            variant="ghost"
            size="sm"
            style={styles.loadEarlier}
            onPress={onLoadEarlier}
            disabled={loadingEarlier}
            testID="rooms-load-earlier"
          >
            {t("rooms.loadEarlier")}
          </Button>
        ) : null}
        {room.messages.map((message) => (
          <RoomMessageRow
            key={message.id}
            serverId={serverId}
            message={message}
            directory={directory}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function RoomMessageRow({
  serverId,
  message,
  directory,
}: {
  serverId: string;
  message: RoomMessage;
  directory: RoomDirectoryAgent[];
}) {
  const { t } = useTranslation();
  const agentId = message.author.kind === "agent" ? message.author.agentId : null;
  const openAgent = useCallback(() => {
    if (!agentId) return;
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);

  if (message.author.kind === "system") {
    return (
      <Text style={styles.system} testID={`room-message-${message.id}`}>
        {message.text}
      </Text>
    );
  }
  const isHuman = message.author.kind === "human";
  const agent =
    message.author.kind === "agent"
      ? directoryAgentById(directory, message.author.agentId)
      : undefined;
  const title =
    message.author.kind === "agent"
      ? agent?.title || message.author.title || message.author.handle
      : t("rooms.you");
  const provider = agent?.provider;
  const time = formatClock(message.createdAt);

  return (
    <View
      style={[styles.message, isHuman ? styles.humanMessage : null]}
      testID={`room-message-${message.id}`}
    >
      {isHuman ? null : (
        <PressHighlight
          accessibilityRole={agentId ? "button" : undefined}
          accessibilityLabel={agentId ? t("rooms.openAgent", { name: title }) : title}
          onPress={agentId ? openAgent : undefined}
          disabled={!agentId}
          highlightStyle={styles.avatarHighlight}
        >
          <RoomAvatar label={title} seed={agentId ?? title} size={28} />
        </PressHighlight>
      )}
      <View style={[styles.messageBody, isHuman ? styles.humanBody : null]}>
        <View style={[styles.messageMeta, isHuman ? styles.humanMeta : null]}>
          <Text style={styles.sender}>{title}</Text>
          {provider ? <Text style={styles.provider}>{provider}</Text> : null}
          <Text style={styles.time}>{time}</Text>
        </View>
        <View style={isHuman ? styles.humanBubble : null}>
          <MentionAwareMarkdown text={message.text} />
        </View>
      </View>
      {isHuman ? <RoomAvatar label={title} seed="human" size={28} /> : null}
    </View>
  );
}

function looksLikeMarkdown(text: string): boolean {
  return /(^|\n)\s{0,3}(#{1,6} |[-*] |\d+\. |```)|\*\*|`|\[[^\]]+\]\([^)]+\)/.test(text);
}

function MentionAwareMarkdown({ text }: { text: string }) {
  const segments = splitMentionSegments(text);
  const hasMention = segments.some((segment) => segment.kind === "mention");
  if (!hasMention || looksLikeMarkdown(text)) {
    return <MarkdownRenderer text={text} destinations="https" />;
  }
  return (
    <Text style={styles.messageText}>
      {segments.map((segment) =>
        segment.kind === "mention" ? (
          <Text key={`mention-${segment.start}`} style={styles.mention}>
            {segment.value}
          </Text>
        ) : (
          <Text key={`text-${segment.start}`}>{segment.value}</Text>
        ),
      )}
    </Text>
  );
}

function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function humanBubbleBackground(theme: Theme): string {
  const accentIsHex = /^#[0-9a-f]{6}$/i.test(theme.colors.accent);
  return accentIsHex
    ? hexColorWithAlpha(theme.colors.accent, theme.colorScheme === "light" ? 0.12 : 0.18)
    : theme.colors.surface2;
}

function humanBubbleBorder(theme: Theme): string {
  return /^#[0-9a-f]{6}$/i.test(theme.colors.accent)
    ? hexColorWithAlpha(theme.colors.accent, 0.32)
    : theme.colors.border;
}

const styles = StyleSheet.create((theme) => ({
  scroll: {
    flex: 1,
  },
  contentContainer: {
    flexGrow: 1,
    alignItems: "center",
  },
  content: {
    width: "100%",
    maxWidth: 880,
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  loadEarlier: {
    alignSelf: "center",
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
    gap: theme.spacing[2],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  emptyBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  system: {
    alignSelf: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  message: {
    flexDirection: "row",
    gap: theme.spacing[2],
    alignItems: "flex-start",
  },
  humanMessage: {
    justifyContent: "flex-end",
  },
  messageBody: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  humanBody: {
    flex: 1,
    maxWidth: "72%",
    alignItems: "flex-end",
  },
  humanMeta: {
    justifyContent: "flex-end",
  },
  humanBubble: {
    maxWidth: "100%",
    backgroundColor: humanBubbleBackground(theme),
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: humanBubbleBorder(theme),
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  messageMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexWrap: "wrap",
  },
  sender: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  provider: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  mention: {
    color: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.base,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  avatarHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
    borderRadius: theme.borderRadius.full,
  },
}));
