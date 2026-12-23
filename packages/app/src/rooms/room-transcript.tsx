import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomDetail, RoomMember, RoomMessage } from "@getpaseo/protocol/rooms/types";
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
import {
  formatRoomDateDivider,
  formatRoomSystemMessage,
  roomMessageDateKey,
} from "./system-messages";

interface TranscriptSnapshot {
  roomId: string;
  firstSeq: number | null;
  lastSeq: number | null;
}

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
  const stickToBottomRef = useRef(true);
  const scrollYRef = useRef(0);
  const contentHeightRef = useRef(0);
  const pendingEarlierRef = useRef<{ scrollY: number; contentHeight: number } | null>(null);
  const pendingTailRef = useRef(false);
  const snapshotRef = useRef<TranscriptSnapshot>({
    roomId: room.id,
    firstSeq: room.messages[0]?.seq ?? null,
    lastSeq: room.messages.at(-1)?.seq ?? null,
  });

  useLayoutEffect(() => {
    const firstSeq = room.messages[0]?.seq ?? null;
    const lastSeq = room.messages.at(-1)?.seq ?? null;
    const previous = snapshotRef.current;

    if (previous.roomId !== room.id) {
      snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
      stickToBottomRef.current = true;
      scrollYRef.current = 0;
      contentHeightRef.current = 0;
      pendingEarlierRef.current = null;
      pendingTailRef.current = true;
      const frame = requestAnimationFrame(() =>
        scrollToBottom(scrollRef, pendingTailRef, stickToBottomRef),
      );
      return () => cancelAnimationFrame(frame);
    }

    if (firstSeq !== null && previous.firstSeq !== null && firstSeq < previous.firstSeq) {
      pendingEarlierRef.current = {
        scrollY: scrollYRef.current,
        contentHeight: contentHeightRef.current,
      };
      pendingTailRef.current = false;
    } else if (
      lastSeq !== null &&
      (previous.lastSeq === null || lastSeq > previous.lastSeq) &&
      stickToBottomRef.current
    ) {
      pendingTailRef.current = true;
    }
    snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
    const frame = requestAnimationFrame(() => {
      if (pendingEarlierRef.current) return;
      scrollToBottom(scrollRef, pendingTailRef, stickToBottomRef);
    });
    return () => cancelAnimationFrame(frame);
  }, [room.id, room.messages]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    scrollYRef.current = contentOffset.y;
    stickToBottomRef.current =
      contentOffset.y + layoutMeasurement.height >= contentSize.height - 48;
  }, []);

  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    if (pendingEarlierRef.current) {
      const delta = height - pendingEarlierRef.current.contentHeight;
      const target = Math.max(0, pendingEarlierRef.current.scrollY + delta);
      pendingEarlierRef.current = null;
      pendingTailRef.current = false;
      contentHeightRef.current = height;
      scrollYRef.current = target;
      scrollRef.current?.scrollTo({ y: target, animated: false });
      return;
    }
    contentHeightRef.current = height;
    if (pendingTailRef.current && stickToBottomRef.current) {
      pendingTailRef.current = false;
      scrollRef.current?.scrollToEnd({ animated: false });
    }
  }, []);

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

  let previousDay: string | null = null;
  const loadEarlierLabel =
    typeof room.earlierCount === "number"
      ? t("rooms.loadEarlierCount", { count: room.earlierCount })
      : t("rooms.loadEarlier");

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={styles.contentContainer}
      testID="rooms-transcript"
      onScroll={handleScroll}
      onContentSizeChange={handleContentSizeChange}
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
            loading={loadingEarlier}
            testID="rooms-load-earlier"
          >
            {loadingEarlier ? t("rooms.loadingEarlier") : loadEarlierLabel}
          </Button>
        ) : null}
        {room.messages.map((message) => {
          const dayKey = roomMessageDateKey(message.createdAt);
          const showDate = dayKey !== null && dayKey !== previousDay;
          if (dayKey) previousDay = dayKey;
          return (
            <Fragment key={message.id}>
              {showDate ? (
                <Text style={styles.dayDivider} testID={`room-date-${dayKey}`}>
                  {formatRoomDateDivider(message.createdAt, t)}
                </Text>
              ) : null}
              <RoomMessageRow
                serverId={serverId}
                message={message}
                members={room.members}
                directory={directory}
              />
            </Fragment>
          );
        })}
      </View>
    </ScrollView>
  );
}

function scrollToBottom(
  scrollRef: RefObject<ScrollView | null>,
  pendingTailRef: MutableRefObject<boolean>,
  stickToBottomRef: MutableRefObject<boolean>,
): void {
  if (!pendingTailRef.current || !stickToBottomRef.current) return;
  pendingTailRef.current = false;
  scrollRef.current?.scrollToEnd({ animated: false });
}

function RoomMessageRow({
  serverId,
  message,
  members,
  directory,
}: {
  serverId: string;
  message: RoomMessage;
  members: RoomMember[];
  directory: RoomDirectoryAgent[];
}) {
  const { t } = useTranslation();
  const agentId = message.author.kind === "agent" ? message.author.agentId : null;
  const openAgent = useCallback(() => {
    if (!agentId) return;
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);
  const mentionHandles = useMemo(
    () => mentionHandlesForMessage(members, message),
    [members, message],
  );

  if (message.author.kind === "system") {
    return (
      <Text style={styles.system} testID={`room-message-${message.id}`}>
        {formatRoomSystemMessage(message, t)}
      </Text>
    );
  }
  const presentation = presentRoomMessage(message, directory, t);
  if (!presentation) return null;
  const { isHuman, agent, title, handle } = presentation;
  const provider = agent?.provider;
  const time = formatClock(message.createdAt);
  const statusDotStyle = messageStatusDotStyle(agent);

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
          <Text style={styles.handle}>@{handle}</Text>
          {provider ? <Text style={styles.provider}>{provider}</Text> : null}
          {!isHuman ? <View style={[styles.statusDot, statusDotStyle]} /> : null}
          <Text style={styles.time}>{time}</Text>
        </View>
        <View style={isHuman ? styles.humanBubble : null}>
          <MentionAwareMarkdown text={message.text} handles={mentionHandles} />
        </View>
      </View>
      {isHuman ? <RoomAvatar label={title} seed="human" size={28} /> : null}
    </View>
  );
}

function looksLikeMarkdown(text: string): boolean {
  return /(^|\n)\s{0,3}(#{1,6} |[-*] |\d+\. |```)|\*\*|`|\[[^\]]+\]\([^)]+\)/.test(text);
}

function MentionAwareMarkdown({ text, handles }: { text: string; handles: readonly string[] }) {
  const segments = splitMentionSegments(text, { handles });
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

function mentionHandlesForMessage(members: RoomMember[], message: RoomMessage): string[] {
  const handles = members.map((member) => member.handle);
  handles.push("all");
  if (message.author.kind === "agent") handles.push("human");
  return handles;
}

function presentRoomMessage(
  message: RoomMessage,
  directory: RoomDirectoryAgent[],
  t: TFunction,
): {
  isHuman: boolean;
  agent?: RoomDirectoryAgent;
  title: string;
  handle: string;
} | null {
  if (message.author.kind === "system") return null;
  if (message.author.kind === "human") {
    return {
      isHuman: true,
      title: t("rooms.you"),
      handle: "human",
    };
  }
  const agent = directoryAgentById(directory, message.author.agentId);
  return {
    isHuman: false,
    agent,
    title: agent?.title || message.author.title || message.author.handle,
    handle: message.author.handle,
  };
}

function messageStatusDotStyle(agent: RoomDirectoryAgent | undefined) {
  if (!agent) return styles.statusDotUnknown;
  if (agent.running) return styles.statusDotRunning;
  return styles.statusDotIdle;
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
  dayDivider: {
    alignSelf: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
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
  handle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  provider: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  statusDotRunning: {
    backgroundColor: theme.colors.statusSuccess,
  },
  statusDotIdle: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  statusDotUnknown: {
    borderWidth: 1,
    borderColor: theme.colors.foregroundMuted,
    backgroundColor: "transparent",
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
