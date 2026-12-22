import type { RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import type { NotificationPreferences } from "@getpaseo/protocol/notification-preferences";
import type { OsNotificationSender } from "@/contexts/session-notifications";
import { getIsAppActivelyVisible } from "@/utils/app-visibility";
import { isViewingRoom } from "./viewing";

export function deliverRoomMentionNotification(input: {
  serverId: string;
  room: RoomSummary;
  message: RoomMessage;
  preferences: NotificationPreferences;
  sendNotification: OsNotificationSender;
  title: string;
  hiddenBody: string;
}): boolean {
  if (!input.preferences.enabled) return false;
  if (isViewingRoom(input.serverId, input.room.id) && getIsAppActivelyVisible()) {
    return false;
  }
  const body = input.preferences.hidePreviews ? input.hiddenBody : input.message.text;
  void input.sendNotification({
    title: input.title,
    body,
    data: {
      kind: "room",
      serverId: input.serverId,
      roomId: input.room.id,
    },
  });
  return true;
}
