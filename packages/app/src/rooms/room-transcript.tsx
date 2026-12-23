import {
  Fragment,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import type {
  RoomActivity,
  RoomDetail,
  RoomMember,
  RoomMessage,
} from "@getpaseo/protocol/rooms/types";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { Button } from "@/components/ui/button";
import {
  FLOATING_ACTION_BUTTON_CLEARANCE,
  FloatingActionButton,
  floatingActionsClearance,
} from "@/components/ui/floating-action-button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { hexColorWithAlpha } from "@/utils/color";
import type { Theme } from "@/styles/theme";
import { RoomAvatar } from "./room-avatar";
import { splitMentionSegments } from "./mention";
import type { RoomDirectoryAgent } from "./directory";
import { directoryAgentById } from "./directory";
import { roomActivityKey } from "./state";
import {
  formatRoomDateDivider,
  formatRoomSystemMessage,
  roomMessageDateKey,
} from "./system-messages";

const AT_TOP_THRESHOLD = 8;
const AT_BOTTOM_THRESHOLD = 48;
const TRANSCRIPT_BOTTOM_CLEARANCE = floatingActionsClearance(
  [FLOATING_ACTION_BUTTON_CLEARANCE, FLOATING_ACTION_BUTTON_CLEARANCE],
  0,
);

interface TranscriptSnapshot {
  roomId: string;
  firstSeq: number | null;
  lastSeq: number | null;
}

type AgentStatus = "running" | "idle" | "unknown" | "error";

export function RoomTranscript({
  serverId,
  room,
  directory,
  activities = [],
  loadingEarlier,
  onLoadEarlier,
  onAddMembers,
}: {
  serverId: string;
  room: RoomDetail;
  directory: RoomDirectoryAgent[];
  activities?: readonly RoomActivity[];
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onAddMembers: () => void;
}) {
  const { t } = useTranslation();
  const scrollRef = useRef<ScrollView>(null);
  const stickToBottomRef = useRef(true);
  const scrollYRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const intrinsicContentHeightRef = useRef(0);
  const pendingInitialRef = useRef(true);
  const pendingEarlierRef = useRef<{ scrollY: number; contentHeight: number } | null>(null);
  const pendingTailRef = useRef(false);
  const snapshotRef = useRef<TranscriptSnapshot>({
    roomId: room.id,
    firstSeq: room.messages[0]?.seq ?? null,
    lastSeq: room.messages.at(-1)?.seq ?? null,
  });
  const [showJumpTop, setShowJumpTop] = useState(false);
  const [showJumpLatest, setShowJumpLatest] = useState(false);
  const [scrollable, setScrollable] = useState(false);

  const updateScrollIndicators = useCallback(
    (scrollY: number, contentHeight: number, viewportHeight: number) => {
      setShowJumpTop(scrollY > AT_TOP_THRESHOLD);
      setShowJumpLatest(contentHeight - (scrollY + viewportHeight) > AT_BOTTOM_THRESHOLD);
    },
    [],
  );

  const syncScrollable = useCallback(() => {
    const next = intrinsicContentHeightRef.current > viewportHeightRef.current + 1;
    setScrollable((current) => (current === next ? current : next));
  }, []);

  const scrollToLatest = useCallback(
    (contentHeight: number, viewportHeight: number) => {
      scrollRef.current?.scrollToEnd({ animated: false });
      stickToBottomRef.current = true;
      const targetY = Math.max(0, contentHeight - viewportHeight);
      scrollYRef.current = targetY;
      updateScrollIndicators(targetY, contentHeight, viewportHeight);
    },
    [updateScrollIndicators],
  );

  // Clearance changes the content height after the first layout; re-pin after that render.
  useLayoutEffect(() => {
    if (!scrollable || !stickToBottomRef.current) return;
    scrollRef.current?.scrollToEnd({ animated: false });
  }, [scrollable]);

  useLayoutEffect(() => {
    const firstSeq = room.messages[0]?.seq ?? null;
    const lastSeq = room.messages.at(-1)?.seq ?? null;
    const previous = snapshotRef.current;

    if (previous.roomId !== room.id) {
      snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
      stickToBottomRef.current = true;
      scrollYRef.current = 0;
      contentHeightRef.current = 0;
      viewportHeightRef.current = 0;
      intrinsicContentHeightRef.current = 0;
      pendingEarlierRef.current = null;
      pendingInitialRef.current = true;
      pendingTailRef.current = false;
      setScrollable(false);
      setShowJumpTop(false);
      setShowJumpLatest(false);
      return;
    }

    if (pendingInitialRef.current) {
      snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
      return;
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
      snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
      const frame = requestAnimationFrame(() => {
        if (!pendingTailRef.current || !stickToBottomRef.current) return;
        scrollRef.current?.scrollToEnd({ animated: false });
      });
      return () => cancelAnimationFrame(frame);
    }
    snapshotRef.current = { roomId: room.id, firstSeq, lastSeq };
  }, [room.id, room.messages]);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const height = event.nativeEvent.layout.height;
      viewportHeightRef.current = height;
      syncScrollable();
      if (contentHeightRef.current > 0 && stickToBottomRef.current && !pendingEarlierRef.current) {
        scrollToLatest(contentHeightRef.current, height);
        return;
      }
      updateScrollIndicators(scrollYRef.current, contentHeightRef.current, height);
    },
    [scrollToLatest, syncScrollable, updateScrollIndicators],
  );

  const handleContentLayout = useCallback(
    (event: LayoutChangeEvent) => {
      intrinsicContentHeightRef.current = event.nativeEvent.layout.height;
      syncScrollable();
    },
    [syncScrollable],
  );

  const handleScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      scrollYRef.current = contentOffset.y;
      contentHeightRef.current = contentSize.height;
      viewportHeightRef.current = layoutMeasurement.height;
      stickToBottomRef.current =
        contentOffset.y + layoutMeasurement.height >= contentSize.height - AT_BOTTOM_THRESHOLD;
      updateScrollIndicators(contentOffset.y, contentSize.height, layoutMeasurement.height);
    },
    [updateScrollIndicators],
  );

  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      contentHeightRef.current = height;
      const viewportHeight = viewportHeightRef.current;
      if (pendingInitialRef.current) {
        pendingInitialRef.current = false;
        pendingTailRef.current = false;
        scrollToLatest(height, viewportHeight);
        return;
      }
      if (pendingEarlierRef.current) {
        const delta = height - pendingEarlierRef.current.contentHeight;
        const target = Math.max(0, pendingEarlierRef.current.scrollY + delta);
        pendingEarlierRef.current = null;
        pendingTailRef.current = false;
        scrollRef.current?.scrollTo({ y: target, animated: false });
        scrollYRef.current = target;
        updateScrollIndicators(target, height, viewportHeight);
        return;
      }
      if (pendingTailRef.current && stickToBottomRef.current) {
        pendingTailRef.current = false;
        scrollToLatest(height, viewportHeight);
        return;
      }
      if (stickToBottomRef.current) {
        scrollToLatest(height, viewportHeight);
        return;
      }
      updateScrollIndicators(scrollYRef.current, height, viewportHeight);
    },
    [scrollToLatest, updateScrollIndicators],
  );

  const jumpToTop = useCallback(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    scrollYRef.current = 0;
    stickToBottomRef.current = false;
    updateScrollIndicators(0, contentHeightRef.current, viewportHeightRef.current);
  }, [updateScrollIndicators]);

  const jumpToLatest = useCallback(() => {
    scrollToLatest(contentHeightRef.current, viewportHeightRef.current);
  }, [scrollToLatest]);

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
  const visibleActivities = activities.filter((activity) => activity.phase !== "done");

  return (
    <View style={styles.root}>
      <ScrollView
        key={room.id}
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={
          scrollable
            ? [styles.contentContainer, { paddingBottom: TRANSCRIPT_BOTTOM_CLEARANCE }]
            : styles.contentContainer
        }
        testID="rooms-transcript"
        onLayout={handleLayout}
        onScroll={handleScroll}
        onContentSizeChange={handleContentSizeChange}
        scrollEventThrottle={16}
      >
        <View style={styles.content} onLayout={handleContentLayout}>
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
          {visibleActivities.map((activity) => (
            <RoomActivityRow
              key={roomActivityKey(activity)}
              serverId={serverId}
              activity={activity}
              directory={directory}
            />
          ))}
        </View>
      </ScrollView>
      {showJumpTop ? (
        <FloatingActionButton
          icon={ArrowUp}
          label={t("rooms.jumpToTop")}
          accessibilityLabel={t("rooms.jumpToTop")}
          bottomInset={showJumpLatest ? FLOATING_ACTION_BUTTON_CLEARANCE : 0}
          onPress={jumpToTop}
          testID="rooms-jump-top"
        />
      ) : null}
      {showJumpLatest ? (
        <FloatingActionButton
          icon={ArrowDown}
          label={t("rooms.jumpToLatest")}
          accessibilityLabel={t("rooms.jumpToLatest")}
          bottomInset={0}
          onPress={jumpToLatest}
          testID="rooms-jump-latest"
        />
      ) : null}
    </View>
  );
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

  if (message.author.kind === "human") {
    const title = t("rooms.you");
    return (
      <View style={[styles.message, styles.humanMessage]} testID={`room-message-${message.id}`}>
        <View style={[styles.messageBody, styles.humanBody]}>
          <View style={[styles.messageMeta, styles.humanMeta]}>
            <Text style={styles.sender}>{title}</Text>
            <Text style={styles.handle}>@human</Text>
            <Text style={styles.time}>{formatClock(message.createdAt)}</Text>
          </View>
          <View style={styles.humanBubble}>
            <MentionAwareMarkdown text={message.text} handles={mentionHandles} />
          </View>
        </View>
        <RoomAvatar label={title} seed="human" size={28} />
      </View>
    );
  }

  const agentId = message.author.agentId;
  const agent = directoryAgentById(directory, agentId);
  const title = agent?.title || message.author.title || message.author.handle;
  const status = directoryAgentStatus(agent);
  return (
    <AgentResultCard
      serverId={serverId}
      agentId={agentId}
      title={title}
      handle={message.author.handle}
      provider={agent?.provider}
      status={status}
      time={formatClock(message.createdAt)}
      testID={`room-message-${message.id}`}
    >
      <View style={styles.resultBody}>
        <MentionAwareMarkdown text={message.text} handles={mentionHandles} />
      </View>
    </AgentResultCard>
  );
}

function RoomActivityRow({
  serverId,
  activity,
  directory,
}: {
  serverId: string;
  activity: RoomActivity;
  directory: RoomDirectoryAgent[];
}) {
  const { t } = useTranslation();
  const agent = directoryAgentById(directory, activity.agentId);
  const title = agent?.title || activity.title || activity.handle;
  const status: AgentStatus = activity.phase === "error" ? "error" : "running";
  const testID = `rooms-activity-${activity.deliveryId ?? activity.turnId ?? activity.agentId}`;
  const phaseLabel =
    activity.phase === "queued" ? t("rooms.activityQueued") : t("rooms.activityThinking");
  const hasText = Boolean(activity.text?.trim());
  let body: ReactNode;
  if (activity.phase === "error") {
    body = (
      <View style={styles.activityError} accessibilityRole="alert" testID={`${testID}-error`}>
        <Text style={styles.activityErrorTitle}>{t("rooms.activityFailed")}</Text>
        {activity.error?.trim() ? (
          <Text style={styles.activityErrorText}>{activity.error.trim()}</Text>
        ) : null}
      </View>
    );
  } else if (hasText) {
    body = (
      <View style={styles.resultBody} testID={`${testID}-streaming`}>
        <MarkdownRenderer
          text={activity.text ?? ""}
          destinations="https"
          streaming={activity.phase !== "done"}
        />
      </View>
    );
  } else {
    body = (
      <View style={styles.activityProcessing} testID={`${testID}-processing`}>
        <LoadingSpinner size="small" color={styles.spinner.color} accessibilityLabel={phaseLabel} />
        <Text style={styles.activityProcessingText}>{phaseLabel}</Text>
      </View>
    );
  }
  return (
    <AgentResultCard
      serverId={serverId}
      agentId={activity.agentId}
      title={title}
      handle={activity.handle}
      provider={agent?.provider}
      status={status}
      time={formatClock(activity.updatedAt)}
      testID={testID}
    >
      {body}
    </AgentResultCard>
  );
}

function AgentResultCard({
  serverId,
  agentId,
  title,
  handle,
  provider,
  status,
  time,
  testID,
  children,
}: {
  serverId: string;
  agentId?: string;
  title: string;
  handle: string;
  provider?: string;
  status: AgentStatus;
  time: string;
  testID?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const openAgent = useCallback(() => {
    if (!agentId) return;
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);
  const statusLabel = agentStatusLabel(status, t);
  const statusDotStyle = agentStatusDotStyle(status);
  const canOpen = Boolean(agentId);

  return (
    <View style={styles.resultCard} testID={testID}>
      <View style={styles.resultHeader}>
        <PressHighlight
          accessibilityRole={canOpen ? "button" : undefined}
          accessibilityLabel={canOpen ? t("rooms.openAgent", { name: title }) : title}
          onPress={canOpen ? openAgent : undefined}
          disabled={!canOpen}
          highlightStyle={styles.avatarHighlight}
          style={styles.avatarButton}
          testID={testID ? `${testID}-open-agent` : undefined}
        >
          <RoomAvatar label={title} seed={agentId ?? title} size={30} />
        </PressHighlight>
        <View style={styles.resultIdentity}>
          <View style={styles.resultTitleRow}>
            <Text style={styles.sender}>{title}</Text>
            <Text style={styles.handle}>@{handle}</Text>
          </View>
          <View style={styles.resultMetaRow}>
            {provider ? <Text style={styles.provider}>{provider}</Text> : null}
            <View style={styles.statusLine} accessible accessibilityLabel={statusLabel}>
              <View style={[styles.statusDot, statusDotStyle]} />
              <Text style={styles.statusText}>{statusLabel}</Text>
            </View>
            <Text style={styles.time}>{time}</Text>
          </View>
        </View>
      </View>
      {children}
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

function agentStatusLabel(status: AgentStatus, t: TFunction): string {
  if (status === "running") return t("rooms.running");
  if (status === "idle") return t("rooms.idle");
  if (status === "error") return t("rooms.operationFailed");
  return t("rooms.statusUnknown");
}

function directoryAgentStatus(agent: RoomDirectoryAgent | undefined): AgentStatus {
  if (!agent) return "unknown";
  return agent.running ? "running" : "idle";
}

function agentStatusDotStyle(status: AgentStatus) {
  if (status === "running") return styles.statusDotRunning;
  if (status === "idle") return styles.statusDotIdle;
  if (status === "error") return styles.statusDotError;
  return styles.statusDotUnknown;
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
  root: {
    flex: 1,
    minHeight: 0,
  },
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
  resultCard: {
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
  },
  resultHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  avatarButton: {
    borderRadius: theme.borderRadius.full,
  },
  resultIdentity: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  resultTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  resultMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  resultBody: {
    minWidth: 0,
  },
  statusLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  statusText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  activityProcessing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 24,
  },
  activityProcessingText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  activityError: {
    gap: theme.spacing[0.5],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.base,
    backgroundColor: theme.colors.surface2,
  },
  activityErrorTitle: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  activityErrorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  spinner: {
    color: theme.colors.foregroundMuted,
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
    flexShrink: 1,
  },
  handle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    flexShrink: 1,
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
  statusDotError: {
    backgroundColor: theme.colors.destructive,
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
