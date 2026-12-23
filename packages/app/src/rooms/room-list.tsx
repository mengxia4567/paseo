import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { RoomSummary } from "@getpaseo/protocol/rooms/types";
import { PressHighlight } from "@/components/ui/press-highlight";
import { StatusBadge } from "@/components/ui/status-badge";
import { useCompactTimeAgo } from "@/hooks/use-time-ago";
import { RoomAvatar } from "./room-avatar";
import { roomDescription } from "./state";

export function RoomList({
  rooms,
  selectedRoomId,
  draftRoomIds,
  emptyTitle,
  emptyBody,
  onSelect,
}: {
  rooms: RoomSummary[];
  selectedRoomId: string | null;
  draftRoomIds?: ReadonlySet<string>;
  emptyTitle: string;
  emptyBody: string;
  onSelect: (roomId: string) => void;
}) {
  const { t } = useTranslation();
  if (rooms.length === 0) {
    return (
      <View style={styles.empty} testID="rooms-list-empty">
        <Text style={styles.emptyTitle}>{emptyTitle}</Text>
        <Text style={styles.emptyBody}>{emptyBody}</Text>
      </View>
    );
  }
  return (
    <View style={styles.list} testID="rooms-list">
      {rooms.map((room) => (
        <RoomRow
          key={room.id}
          room={room}
          selected={room.id === selectedRoomId}
          hasDraft={draftRoomIds?.has(room.id) === true}
          pausedLabel={t("rooms.paused")}
          draftLabel={t("rooms.draft")}
          unreadLabel={t("rooms.unreadMentions", { count: room.unreadMentionCount })}
          onSelect={onSelect}
        />
      ))}
    </View>
  );
}

function RoomRow({
  room,
  selected,
  hasDraft,
  pausedLabel,
  draftLabel,
  unreadLabel,
  onSelect,
}: {
  room: RoomSummary;
  selected: boolean;
  hasDraft: boolean;
  pausedLabel: string;
  draftLabel: string;
  unreadLabel: string;
  onSelect: (roomId: string) => void;
}) {
  const updatedAt = new Date(room.updatedAt);
  const time = useCompactTimeAgo(Number.isNaN(updatedAt.getTime()) ? null : updatedAt);
  const preview = room.lastMessage?.text ?? roomDescription(room) ?? "";
  const visibleMembers = room.members.slice(0, 4);
  const extra = room.members.length - visibleMembers.length;
  const handlePress = useCallback(() => onSelect(room.id), [onSelect, room.id]);
  const accessibilityState = useMemo(() => ({ selected }), [selected]);
  const accessibilityLabel = [
    room.name,
    room.paused === "manual" ? pausedLabel : null,
    room.unreadMentionCount > 0 ? unreadLabel : null,
    hasDraft ? draftLabel : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      onPress={handlePress}
      highlightStyle={styles.rowHighlight}
      style={[styles.row, selected ? styles.rowSelected : null]}
      testID={`room-row-${room.id}`}
    >
      <View style={styles.headline}>
        <Text numberOfLines={1} style={styles.name}>
          {room.name}
        </Text>
        <Text style={styles.time}>{time}</Text>
      </View>
      <Text numberOfLines={1} style={styles.preview}>
        {preview}
      </Text>
      <View style={styles.meta}>
        <View style={styles.avatars}>
          {visibleMembers.map((member, index) => (
            <View key={member.agentId} style={index === 0 ? undefined : styles.avatarOverlap}>
              <RoomAvatar label={member.title || member.handle} seed={member.agentId} size={20} />
            </View>
          ))}
          {extra > 0 ? <Text style={styles.extra}>+{extra}</Text> : null}
        </View>
        <View style={styles.badges}>
          {room.paused === "manual" ? (
            <StatusBadge label={pausedLabel} variant="warning" size="xs" />
          ) : null}
          {hasDraft ? (
            <Text style={styles.draft} testID={`room-draft-${room.id}`}>
              {draftLabel}
            </Text>
          ) : null}
          {room.unreadMentionCount > 0 ? (
            <View
              style={styles.unread}
              testID={`room-unread-${room.id}`}
              accessibilityLabel={unreadLabel}
              accessibilityRole="text"
              accessible
            >
              <Text style={styles.unreadText}>{room.unreadMentionCount}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    paddingTop: theme.spacing[0.5],
    paddingBottom: theme.spacing[2],
  },
  empty: {
    padding: theme.spacing[4],
    gap: theme.spacing[1],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  emptyBody: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  row: {
    minHeight: 68,
    marginHorizontal: theme.spacing[1.5],
    marginBottom: theme.spacing[0.5],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
  },
  rowSelected: {
    backgroundColor: theme.colors.surface1,
  },
  rowHighlight: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  headline: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  name: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  time: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  preview: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  meta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: theme.spacing[1],
  },
  avatars: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "nowrap",
  },
  avatarOverlap: {
    marginStart: -6,
  },
  extra: {
    marginStart: theme.spacing[1],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  badges: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  draft: {
    color: theme.colors.accent,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  unread: {
    minWidth: 20,
    height: 18,
    paddingHorizontal: 6,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  unreadText: {
    color: theme.colors.accentForeground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
}));
