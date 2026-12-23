import { describe, expect, it } from "vitest";
import type { RoomMessage } from "@getpaseo/protocol/rooms/types";
import { i18n } from "@/i18n/i18next";
import { isRemovedRoomError, localizeRoomError } from "./errors";
import { formatRoomSystemMessage } from "./system-messages";

const baseMessage: RoomMessage = {
  id: "msg_1",
  roomId: "room_1",
  seq: 1,
  author: { kind: "system" },
  text: "Legacy English text.",
  createdAt: "2026-12-22T06:00:00.000Z",
};

describe("rooms localization", () => {
  it("prefers structured system events and keeps legacy text for old daemons", () => {
    expect(formatRoomSystemMessage(baseMessage, i18n.t)).toBe("Legacy English text.");
    expect(
      formatRoomSystemMessage(
        {
          ...baseMessage,
          systemEvent: { code: "member_joined", params: { handle: "impl" } },
        },
        i18n.t,
      ),
    ).toBe("@impl joined the room.");
    expect(
      formatRoomSystemMessage(
        {
          ...baseMessage,
          systemEvent: { code: "unknown_future_event" },
        },
        i18n.t,
      ),
    ).toBe("Room activity updated.");
  });

  it("localizes room error codes and hides unknown internal details", () => {
    const internal = Object.assign(new Error("C:/secret/path exploded"), {
      errorCode: "agent_archived",
    });
    expect(localizeRoomError(internal, i18n.t)).toBe("Archived sessions cannot join rooms.");
    expect(
      localizeRoomError(
        Object.assign(new Error("stack trace"), { errorCode: "future_internal_code" }),
        i18n.t,
      ),
    ).toBe("The room action could not be completed. Try again.");
    expect(localizeRoomError(new Error("Legacy failure"), i18n.t)).toBe("Legacy failure");
    expect(
      localizeRoomError(
        Object.assign(new Error("conflict"), { errorCode: "room_revision_conflict" }),
        i18n.t,
      ),
    ).toBe("This room changed while you were editing. Reopen it and try again.");
  });

  it("recognizes not-found and access errors as removed-room outcomes", () => {
    expect(
      isRemovedRoomError(Object.assign(new Error("missing"), { errorCode: "room_not_found" })),
    ).toBe(true);
    expect(
      isRemovedRoomError(Object.assign(new Error("denied"), { errorCode: "scope_denied" })),
    ).toBe(true);
    expect(isRemovedRoomError(new Error("offline"))).toBe(false);
  });
});
