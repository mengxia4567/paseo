import { describe, expect, it } from "vitest";
import type { RoomDetail, RoomMessage, RoomSummary } from "@getpaseo/protocol/rooms/types";
import {
  applyRoomDeleted,
  applyRoomDetail,
  applyRoomList,
  applyRoomMessage,
  EMPTY_HOST_ROOMS,
  mergeRoomMessages,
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
});
