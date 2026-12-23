import { describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  RoomActivity,
  RoomDetail,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";
import {
  clearHostRooms,
  getHostRoomsState,
  getRoomDetail,
  replaceHostRooms,
  storeRoomDetail,
} from "./store";
import {
  loadEarlierRoomMessages,
  loadMoreHostRooms,
  mountRoomsSync,
  openRoomDetail,
  refreshHostRooms,
  ROOM_LIST_PAGE_SIZE,
  ROOM_MESSAGE_PAGE_SIZE,
} from "./sync";
import { resetRoomsUiState, setHostRoomSelection, setRoomDraft } from "./ui-store";

const message = (seq: number): RoomMessage => ({
  id: `msg_${seq}`,
  roomId: "room_1",
  seq,
  author: { kind: "human" },
  text: `Message ${seq}`,
  createdAt: `2026-12-22T06:${String(seq).padStart(2, "0")}:00.000Z`,
});

const summary: RoomSummary = {
  id: "room_1",
  name: "Feature 1",
  purpose: null,
  paused: "none",
  members: [],
  unreadMentionCount: 1,
  lastMessage: message(40),
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:40:00.000Z",
};

const activity: RoomActivity = {
  roomId: "room_1",
  agentId: "agent_impl",
  handle: "impl",
  title: "Implementer",
  deliveryId: "delivery_1",
  phase: "thinking",
  updatedAt: "2026-12-22T06:41:00.000Z",
};

interface EventObserver {
  update: (message: unknown) => void;
}

function streamingClient(input: {
  supportsStreaming: boolean;
  observerRef: { current: EventObserver | null };
  observeEvents: ReturnType<typeof vi.fn>;
}): DaemonClient {
  return {
    supportsRooms: () => true,
    supportsRoomsPagination: () => false,
    supportsRoomsStreaming: () => input.supportsStreaming,
    getConnectionState: () => ({ status: "connected" }),
    subscribeConnectionStatus: () => () => {},
    listRoomsPage: vi.fn(async () => ({ rooms: [], nextCursor: null })),
    inspectRoom: vi.fn(async () => null),
    observeEvents: input.observeEvents.mockImplementation(() => ({
      subscriptionId: "sub_1",
      ready: Promise.resolve({ subscriptionId: "sub_1" }),
      subscribe: (observer: EventObserver) => {
        input.observerRef.current = observer;
        return () => {};
      },
      release: vi.fn(async () => {}),
    })),
  } as unknown as DaemonClient;
}

describe("room transcript sync", () => {
  test("loads the latest page on open and prepends an earlier page", async () => {
    const serverId = "srv_sync_test";
    const firstPage: RoomDetail = {
      ...summary,
      messages: [message(40)],
      hasEarlierMessages: true,
    };
    const earlierPage: RoomDetail = {
      ...summary,
      messages: [message(1)],
      hasEarlierMessages: false,
    };
    const inspectRoom = vi.fn().mockResolvedValueOnce(firstPage).mockResolvedValueOnce(earlierPage);
    const markRoomSeen = vi.fn().mockResolvedValue({ ...summary, unreadMentionCount: 0 });
    const client = { inspectRoom, markRoomSeen } as unknown as DaemonClient;

    try {
      await openRoomDetail({ client, serverId, roomId: "room_1", markSeen: true });
      expect(inspectRoom).toHaveBeenCalledWith({
        roomId: "room_1",
        limit: ROOM_MESSAGE_PAGE_SIZE,
      });
      expect(markRoomSeen).toHaveBeenCalledWith({ roomId: "room_1", seq: 40 });
      expect(getRoomDetail(serverId, "room_1")?.room?.messages.map((entry) => entry.seq)).toEqual([
        40,
      ]);

      await loadEarlierRoomMessages({ client, serverId, roomId: "room_1" });
      expect(inspectRoom).toHaveBeenLastCalledWith({
        roomId: "room_1",
        beforeSeq: 40,
        limit: ROOM_MESSAGE_PAGE_SIZE,
      });
      expect(getRoomDetail(serverId, "room_1")?.room).toMatchObject({
        messages: [message(1), message(40)],
        hasEarlierMessages: false,
      });
    } finally {
      clearHostRooms(serverId);
    }
  });

  test("does not mark an automatically previewed room as seen", async () => {
    const serverId = "srv_preview_test";
    const inspectRoom = vi.fn().mockResolvedValue({
      ...summary,
      messages: [message(40)],
      hasEarlierMessages: false,
    });
    const markRoomSeen = vi.fn();
    const client = { inspectRoom, markRoomSeen } as unknown as DaemonClient;
    try {
      await openRoomDetail({ client, serverId, roomId: "room_1" });
      expect(markRoomSeen).not.toHaveBeenCalled();
    } finally {
      clearHostRooms(serverId);
    }
  });

  test("keeps cached detail through errors and replaces it after retry", async () => {
    const serverId = "srv_detail_retry_test";
    const first = {
      ...summary,
      messages: [message(40)],
      hasEarlierMessages: false,
    };
    const retried = {
      ...summary,
      paused: "manual" as const,
      messages: [message(40), message(41)],
      hasEarlierMessages: false,
    };
    const inspectRoom = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), { errorCode: "invalid_input" }))
      .mockResolvedValueOnce(retried);
    const client = { inspectRoom } as unknown as DaemonClient;
    try {
      await openRoomDetail({ client, serverId, roomId: "room_1" });
      await openRoomDetail({ client, serverId, roomId: "room_1" });
      expect(getRoomDetail(serverId, "room_1")).toMatchObject({
        status: "error",
        room: { messages: [message(40)] },
      });
      expect(getRoomDetail(serverId, "room_1")?.error).toBe(
        "Check the room details and try again.",
      );

      await openRoomDetail({ client, serverId, roomId: "room_1" });
      expect(getRoomDetail(serverId, "room_1")).toMatchObject({
        status: "ready",
        error: null,
        room: { paused: "manual", messages: [message(40), message(41)] },
      });
    } finally {
      clearHostRooms(serverId);
    }
  });

  test("loads room list pages with cursor and appends without replacing input state", async () => {
    const serverId = "srv_list_page_test";
    const pageOne = { ...summary, id: "room_1" };
    const pageTwo = { ...summary, id: "room_2", name: "Feature 2" };
    const listRoomsPage = vi
      .fn()
      .mockResolvedValueOnce({ rooms: [pageOne], nextCursor: "cursor_2" })
      .mockResolvedValueOnce({ rooms: [pageTwo], nextCursor: null });
    const client = {
      supportsRoomsPagination: () => true,
      listRoomsPage,
    } as unknown as DaemonClient;
    try {
      await refreshHostRooms({ client, serverId });
      expect(listRoomsPage).toHaveBeenNthCalledWith(1, { limit: ROOM_LIST_PAGE_SIZE });
      expect(getHostRoomsState(serverId)).toMatchObject({
        rooms: [pageOne],
        nextCursor: "cursor_2",
        loadingMore: false,
      });

      await loadMoreHostRooms({ client, serverId });
      expect(listRoomsPage).toHaveBeenNthCalledWith(2, {
        limit: ROOM_LIST_PAGE_SIZE,
        cursor: "cursor_2",
      });
      expect(getHostRoomsState(serverId)).toMatchObject({
        nextCursor: null,
        loadingMore: false,
      });
      expect(
        getHostRoomsState(serverId)
          .rooms.map((room) => room.id)
          .sort(),
      ).toEqual(["room_1", "room_2"]);
    } finally {
      clearHostRooms(serverId);
    }
  });

  test("removes selected room and draft when inspect reports the room gone", async () => {
    const serverId = "srv_removed_room_test";
    replaceHostRooms(serverId, [summary]);
    setHostRoomSelection(serverId, "room_1", { compactDetail: true });
    setRoomDraft(serverId, "room_1", "unsent");
    const client = {
      inspectRoom: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("gone"), { errorCode: "room_not_found" })),
    } as unknown as DaemonClient;
    try {
      await openRoomDetail({ client, serverId, roomId: "room_1" });
      expect(getHostRoomsState(serverId)).toMatchObject({ rooms: [], details: {} });
    } finally {
      clearHostRooms(serverId);
      resetRoomsUiState();
    }
  });

  test("subscribes to room.activity only when the host supports room streaming", async () => {
    const serverId = "srv_streaming_events_test";
    const observerRef: { current: EventObserver | null } = { current: null };
    const observeEvents = vi.fn();
    const streaming = streamingClient({
      supportsStreaming: true,
      observerRef,
      observeEvents,
    });
    const dispose = mountRoomsSync({
      client: streaming,
      queryClient: new QueryClient(),
      serverId,
    });
    try {
      await Promise.resolve();
      expect(observeEvents).toHaveBeenCalledWith(
        expect.arrayContaining(["room.updated", "room.activity"]),
      );
      storeRoomDetail(serverId, {
        ...summary,
        messages: [message(40)],
        hasEarlierMessages: false,
      });
      observerRef.current?.update({
        type: "room.activity",
        payload: { roomId: "room_1", room: summary, activity },
      });
      expect(getRoomDetail(serverId, "room_1")?.activities).toEqual([activity]);

      const finalMessage: RoomMessage = {
        ...message(41),
        deliveryId: "delivery_1",
      };
      observerRef.current?.update({
        type: "room.message",
        payload: {
          roomId: "room_1",
          room: summary,
          message: finalMessage,
        },
      });
      expect(getRoomDetail(serverId, "room_1")?.activities).toEqual([]);
      expect(getRoomDetail(serverId, "room_1")?.room?.messages.map((entry) => entry.seq)).toEqual([
        40, 41,
      ]);
    } finally {
      dispose();
      clearHostRooms(serverId);
    }

    const oldObserverRef: { current: EventObserver | null } = { current: null };
    const oldObserveEvents = vi.fn();
    const oldClient = streamingClient({
      supportsStreaming: false,
      observerRef: oldObserverRef,
      observeEvents: oldObserveEvents,
    });
    const oldDispose = mountRoomsSync({
      client: oldClient,
      queryClient: new QueryClient(),
      serverId,
    });
    try {
      await Promise.resolve();
      const events = oldObserveEvents.mock.calls[0]?.[0] as string[];
      expect(events).toContain("room.updated");
      expect(events).not.toContain("room.activity");
    } finally {
      oldDispose();
      clearHostRooms(serverId);
    }
  });
});
