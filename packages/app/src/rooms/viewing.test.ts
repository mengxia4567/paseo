import { describe, expect, it } from "vitest";
import { isActivelyViewingRoom, isViewingRoom, setViewingRoom } from "./viewing";

describe("room viewing state", () => {
  it("distinguishes a preview from an explicitly opened room", () => {
    setViewingRoom("host", "room_1", false);
    expect(isViewingRoom("host", "room_1")).toBe(true);
    expect(isActivelyViewingRoom("host", "room_1")).toBe(false);

    setViewingRoom("host", "room_1", true);
    expect(isActivelyViewingRoom("host", "room_1")).toBe(true);
    setViewingRoom(null, null);
  });
});
