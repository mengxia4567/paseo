import { describe, expect, it } from "vitest";
import type {
  RoomActivity,
  RoomDetail,
  RoomMessage,
  RoomSummary,
} from "@getpaseo/protocol/rooms/types";
import {
  applyRoomActivity,
  applyRoomDeleted,
  applyRoomDetail,
  applyRoomList,
  applyRoomMessage,
  applyRoomSummary,
  appendRoomList,
  EMPTY_HOST_ROOMS,
  mergeRoomMessages,
  roomActivityKey,
  roomDescription,
  unreadMentionTotal,
} from "./state";

const message = (id: string, seq: number, text = id): RoomMessage => ({
  id,
  roomId: "room_1",
  seq,
  author: { kind: "human" },
  text,
  createdAt: `2026-12-22T06:0${seq}:00.000Z`,
});

const summary = (overrides: Partial<RoomSummary> = {}): RoomSummary => ({
  id: "room_1",
  name: "Feature 1",
  purpose: null,
  paused: "none",
  members: [],
  unreadMentionCount: 0,
  lastMessage: null,
  createdAt: "2026-12-22T06:00:00.000Z",
  updatedAt: "2026-12-22T06:01:00.000Z",
  ...overrides,
});

const activity = (overrides: Partial<RoomActivity> = {}): RoomActivity => ({
  roomId: "room_1",
  agentId: "agent_impl",
  handle: "impl",
  title: "Implementer",
  deliveryId: "delivery_1",
  phase: "thinking",
  updatedAt: "2026-12-22T06:02:00.000Z",
  ...overrides,
});

describe("rooms state", () => {
  it("merges messages by id and seq without duplicates", () => {
    expect(
      mergeRoomMessages(
        [message("a", 1), message("b", 2)],
        [message("b", 2, "updated"), message("c", 3)],
      ),
    ).toEqual([message("a", 1), message("b", 2, "updated"), message("c", 3)]);
  });

  it("keeps loaded transcript messages when a list refresh arrives", () => {
    const detail: RoomDetail = {
      ...summary(),
      messages: [message("a", 1)],
      hasEarlierMessages: true,
    };
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, detail);
    const refreshed = applyRoomList(loaded, [summary({ unreadMentionCount: 2 })]);
    expect(refreshed.details.room_1?.room?.messages).toEqual([message("a", 1)]);
    expect(refreshed.rooms[0]?.unreadMentionCount).toBe(2);
  });

  it("appends a live message once", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary(),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
    });
    const once = applyRoomMessage(loaded, {
      roomId: "room_1",
      message: message("b", 2),
      room: summary({ lastMessage: message("b", 2) }),
    });
    const twice = applyRoomMessage(once, {
      roomId: "room_1",
      message: message("b", 2),
      room: summary({ lastMessage: message("b", 2) }),
    });
    expect(twice.details.room_1?.room?.messages.map((entry) => entry.id)).toEqual(["a", "b"]);
  });

  it("drops a deleted room from the list and detail cache", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary(),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
    });
    expect(applyRoomDeleted(loaded, "room_1")).toMatchObject({ rooms: [], details: {} });
  });

  it("sums unread mentions across rooms", () => {
    expect(
      unreadMentionTotal([
        summary({ id: "a", unreadMentionCount: 2 }),
        summary({ id: "b", unreadMentionCount: 3 }),
      ]),
    ).toBe(5);
  });

  it("ignores stale room summaries and raises detail revision from live messages", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary({ revision: 4 }),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
    });
    const stale = applyRoomSummary(loaded, summary({ revision: 2, name: "Old name" }));
    expect(stale.rooms[0]?.name).toBe("Feature 1");
    expect(stale.details.room_1?.room?.revision).toBe(4);

    const live = applyRoomMessage(loaded, {
      roomId: "room_1",
      message: message("b", 2),
      room: summary({ revision: 5, lastMessage: message("b", 2), name: "Feature 1" }),
    });
    expect(live.details.room_1?.room?.revision).toBe(5);
    expect(live.details.room_1?.room?.lastMessage?.id).toBe("b");
  });

  it("keeps old-daemon summaries compatible when revision is absent", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary(),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
    });
    const updated = applyRoomSummary(loaded, summary({ name: "Renamed" }));
    expect(updated.rooms[0]?.name).toBe("Renamed");
    expect(updated.details.room_1?.room?.name).toBe("Renamed");
  });

  it("appends paginated rooms without dropping earlier pages", () => {
    const first = applyRoomList(EMPTY_HOST_ROOMS, [summary({ id: "a" })]);
    const page = appendRoomList(first, [summary({ id: "b" }), summary({ id: "a", revision: 2 })]);
    expect(page.rooms.map((room) => room.id).sort()).toEqual(["a", "b"]);
    expect(page.rooms.find((room) => room.id === "a")?.revision).toBe(2);
  });

  it("seeds activities from detail, updates them by room/agent/delivery, and removes finals", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary(),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
      activities: [activity()],
    });
    expect(loaded.details.room_1?.activities).toEqual([activity()]);
    expect(roomActivityKey(activity())).toBe("room_1\u0000agent_impl\u0000delivery_1");

    const streaming = applyRoomActivity(loaded, {
      roomId: "room_1",
      room: summary(),
      activity: activity({ phase: "streaming", text: "Hello" }),
    });
    expect(streaming.details.room_1?.activities).toEqual([
      activity({ phase: "streaming", text: "Hello" }),
    ]);

    const failed = applyRoomActivity(streaming, {
      roomId: "room_1",
      room: summary(),
      activity: activity({ phase: "error", error: "Timeout" }),
    });
    expect(failed.details.room_1?.activities[0]).toMatchObject({
      phase: "error",
      error: "Timeout",
    });

    const replaced = applyRoomActivity(failed, {
      roomId: "room_1",
      room: summary(),
      activity: activity({ phase: "done", messageId: "msg_final" }),
    });
    expect(replaced.details.room_1?.activities).toEqual([]);

    const cleared = applyRoomActivity(streaming, {
      roomId: "room_1",
      room: summary(),
      activity: activity({ phase: "done" }),
    });
    expect(cleared.details.room_1?.activities).toEqual([]);

    const withMessage = applyRoomMessage(
      applyRoomActivity(loaded, {
        roomId: "room_1",
        room: summary(),
        activity: activity({ phase: "streaming", text: "Hello" }),
      }),
      {
        roomId: "room_1",
        message: { ...message("final", 2), deliveryId: "delivery_1" },
        room: summary({ lastMessage: { ...message("final", 2), deliveryId: "delivery_1" } }),
      },
    );
    expect(withMessage.details.room_1?.activities).toEqual([]);
    expect(withMessage.details.room_1?.room?.messages.map((entry) => entry.id)).toEqual([
      "a",
      "final",
    ]);
  });

  it("prefers description over legacy purpose with a purpose fallback", () => {
    expect(roomDescription(summary({ description: "Canonical", purpose: "Legacy" }))).toBe(
      "Canonical",
    );
    expect(roomDescription(summary({ description: null, purpose: "Legacy" }))).toBe("Legacy");
    expect(roomDescription(summary({ purpose: "Legacy" }))).toBe("Legacy");
    expect(roomDescription(summary())).toBeNull();
  });

  it("keeps canonical descriptions when a stale detail arrives", () => {
    const loaded = applyRoomDetail(EMPTY_HOST_ROOMS, {
      ...summary({
        revision: 4,
        description: "Current",
        descriptionUpdatedAt: "2026-12-22T07:00:00.000Z",
      }),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
      activities: [activity()],
    });
    const stale = applyRoomDetail(loaded, {
      ...summary({ revision: 2, description: "Old", purpose: "Old purpose" }),
      messages: [message("a", 1)],
      hasEarlierMessages: false,
    });
    expect(stale.details.room_1?.room).toMatchObject({
      description: "Current",
      purpose: null,
      revision: 4,
    });
    expect(stale.details.room_1?.activities).toEqual([activity()]);
  });
});
