import type { QueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionEventSubscription } from "@getpaseo/protocol/messages";
import { getCurrentNotificationPreferences } from "@/contexts/session-notifications";
import { sendOsNotification } from "@/utils/os-notifications";
import { i18n } from "@/i18n/i18next";
import {
  appendHostRooms,
  clearHostRooms,
  getHostRoomsState,
  getRoomDetail,
  replaceHostRooms,
  setHostRoomsStatus,
  setHostRoomsLoadingMore,
  setRoomDetailError,
  setRoomDetailLoading,
  setRoomLoadingEarlier,
  storeRoomDeleted,
  storeRoomDetail,
  storeRoomMembers,
  storeRoomMessage,
  storeRoomActivity,
  storeRoomSummary,
} from "./store";
import { isRemovedRoomError, localizeRoomError } from "./errors";
import { deliverRoomMentionNotification } from "./notifications";
import { isActivelyViewingRoom } from "./viewing";

const BASE_ROOM_EVENTS: SessionEventSubscription[] = [
  "room.updated",
  "room.message",
  "room.members_updated",
  "room.mention",
  "room.deleted",
];

function roomEventSubscriptions(client: DaemonClient): SessionEventSubscription[] {
  // COMPAT(roomsStreaming): old daemons reject unknown subscription names; only ask when the
  // host advertises streaming.
  return client.supportsRoomsStreaming()
    ? [...BASE_ROOM_EVENTS, "room.activity"]
    : [...BASE_ROOM_EVENTS];
}

export const ROOM_MESSAGE_PAGE_SIZE = 40;
export const ROOM_LIST_PAGE_SIZE = 25;

function errorMessage(error: unknown): string {
  return localizeRoomError(error, i18n.t);
}

export function mountRoomsSync(input: {
  client: DaemonClient;
  queryClient: QueryClient;
  serverId: string;
}): () => void {
  const { client, queryClient, serverId } = input;
  let disposed = false;
  let listInFlight: Promise<void> | null = null;
  let eventRelease: (() => void) | null = null;

  const refreshList = async () => {
    if (disposed) return;
    if (!client.supportsRooms()) {
      setHostRoomsStatus(serverId, "unsupported");
      return;
    }
    if (client.getConnectionState().status !== "connected") {
      setHostRoomsStatus(serverId, "offline");
      return;
    }
    if (listInFlight) return listInFlight;
    const current = getHostRoomsState(serverId);
    if (current.status !== "ready") setHostRoomsStatus(serverId, "loading");
    const paginated = client.supportsRoomsPagination();
    listInFlight = client
      .listRoomsPage(paginated ? { limit: ROOM_LIST_PAGE_SIZE } : undefined)
      .then((page) => {
        if (!disposed) {
          replaceHostRooms(serverId, page.rooms, paginated ? page.nextCursor : null);
        }
        return undefined;
      })
      .catch((error: unknown) => {
        if (!disposed) setHostRoomsStatus(serverId, "error", errorMessage(error));
        return undefined;
      })
      .finally(() => {
        listInFlight = null;
      });
    return listInFlight;
  };

  const refreshOpenDetails = async () => {
    const details = getHostRoomsState(serverId).details;
    await Promise.all(
      Object.keys(details).map(async (roomId) => {
        try {
          const room = await client.inspectRoom({
            roomId,
            limit: ROOM_MESSAGE_PAGE_SIZE,
          });
          if (disposed) return;
          if (!room) {
            storeRoomDeleted(serverId, roomId);
            return;
          }
          storeRoomDetail(serverId, room);
        } catch (error) {
          if (disposed) return;
          if (isRemovedRoomError(error)) {
            storeRoomDeleted(serverId, roomId);
            return;
          }
          setRoomDetailError(serverId, roomId, errorMessage(error));
        }
      }),
    );
  };

  const subscribeEvents = () => {
    eventRelease?.();
    eventRelease = null;
    if (!client.supportsRooms()) return;
    const observation = client.observeEvents(roomEventSubscriptions(client));
    observation.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (disposed) return;
        if (message.type === "room.updated") {
          storeRoomSummary(serverId, message.payload.room);
          return;
        }
        if (message.type === "room.message") {
          storeRoomMessage(serverId, message.payload);
          if (isActivelyViewingRoom(serverId, message.payload.roomId)) {
            void client
              .markRoomSeen({
                roomId: message.payload.roomId,
                seq: message.payload.message.seq,
              })
              .then((room) => {
                if (!disposed) storeRoomSummary(serverId, room);
                return room;
              });
          }
          return;
        }
        if (message.type === "room.activity") {
          storeRoomActivity(serverId, message.payload);
          return;
        }
        if (message.type === "room.members_updated") {
          storeRoomMembers(serverId, message.payload);
          return;
        }
        if (message.type === "room.mention") {
          storeRoomSummary(serverId, message.payload.room);
          storeRoomMessage(serverId, message.payload);
          deliverRoomMentionNotification({
            serverId,
            room: message.payload.room,
            message: message.payload.message,
            preferences: getCurrentNotificationPreferences(queryClient),
            sendNotification: sendOsNotification,
            title: i18n.t("rooms.notificationTitle", { room: message.payload.room.name }),
            hiddenBody: i18n.t("rooms.notificationFallback"),
          });
          return;
        }
        if (message.type === "room.deleted") {
          storeRoomDeleted(serverId, message.payload.roomId);
        }
      },
    });
    eventRelease = () => {
      void observation.release();
    };
  };

  const start = async () => {
    if (disposed) return;
    if (!client.supportsRooms()) {
      setHostRoomsStatus(serverId, "unsupported");
      return;
    }
    subscribeEvents();
    await refreshList();
    await refreshOpenDetails();
  };

  const unsubscribeConnection = client.subscribeConnectionStatus((status) => {
    if (disposed) return;
    if (status.status === "connected") {
      void start();
      return;
    }
    if (status.status === "disconnected") {
      setHostRoomsStatus(serverId, "offline");
    }
  });

  if (client.getConnectionState().status === "connected") {
    void start();
  } else if (!client.supportsRooms() && client.getLastServerInfoMessage()) {
    setHostRoomsStatus(serverId, "unsupported");
  }

  return () => {
    disposed = true;
    unsubscribeConnection();
    eventRelease?.();
    clearHostRooms(serverId);
  };
}

export async function refreshHostRooms(input: {
  client: DaemonClient;
  serverId: string;
}): Promise<void> {
  setHostRoomsStatus(input.serverId, "loading");
  try {
    const paginated = input.client.supportsRoomsPagination();
    const page = await input.client.listRoomsPage(
      paginated ? { limit: ROOM_LIST_PAGE_SIZE } : undefined,
    );
    replaceHostRooms(input.serverId, page.rooms, paginated ? page.nextCursor : null);
  } catch (error) {
    setHostRoomsStatus(input.serverId, "error", errorMessage(error));
  }
}

export async function loadMoreHostRooms(input: {
  client: DaemonClient;
  serverId: string;
}): Promise<void> {
  const state = getHostRoomsState(input.serverId);
  if (!input.client.supportsRoomsPagination() || state.loadingMore || !state.nextCursor) {
    return;
  }
  setHostRoomsLoadingMore(input.serverId, true);
  try {
    const page = await input.client.listRoomsPage({
      limit: ROOM_LIST_PAGE_SIZE,
      cursor: state.nextCursor,
    });
    appendHostRooms(input.serverId, page.rooms, page.nextCursor);
  } catch (error) {
    setHostRoomsLoadingMore(input.serverId, false);
    throw error;
  }
}

export async function openRoomDetail(input: {
  client: DaemonClient;
  serverId: string;
  roomId: string;
  markSeen?: boolean;
}): Promise<void> {
  const existing = getRoomDetail(input.serverId, input.roomId);
  if (existing?.status !== "ready") {
    setRoomDetailLoading(input.serverId, input.roomId);
  }
  try {
    const room = await input.client.inspectRoom({
      roomId: input.roomId,
      limit: ROOM_MESSAGE_PAGE_SIZE,
    });
    if (!room) {
      storeRoomDeleted(input.serverId, input.roomId);
      return;
    }
    storeRoomDetail(input.serverId, room);
    if (input.markSeen) {
      const latest = room.messages.at(-1);
      const seen = await input.client.markRoomSeen({
        roomId: input.roomId,
        ...(latest ? { seq: latest.seq } : {}),
      });
      storeRoomSummary(input.serverId, seen);
    }
  } catch (error) {
    if (isRemovedRoomError(error)) {
      storeRoomDeleted(input.serverId, input.roomId);
      return;
    }
    setRoomDetailError(input.serverId, input.roomId, errorMessage(error));
  }
}

export async function loadEarlierRoomMessages(input: {
  client: DaemonClient;
  serverId: string;
  roomId: string;
}): Promise<void> {
  const detail = getRoomDetail(input.serverId, input.roomId)?.room;
  const oldest = detail?.messages[0];
  if (!detail?.hasEarlierMessages || !oldest) return;
  setRoomLoadingEarlier(input.serverId, input.roomId, true);
  try {
    const room = await input.client.inspectRoom({
      roomId: input.roomId,
      beforeSeq: oldest.seq,
      limit: ROOM_MESSAGE_PAGE_SIZE,
    });
    if (!room) {
      storeRoomDeleted(input.serverId, input.roomId);
      return;
    }
    storeRoomDetail(input.serverId, room, { earlier: true });
  } catch (error) {
    setRoomLoadingEarlier(input.serverId, input.roomId, false);
    throw error;
  }
}
