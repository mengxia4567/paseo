import { beforeEach, describe, expect, it } from "vitest";
import {
  clearRoomDraft,
  getHostRoomsUiState,
  removeRoomFromUi,
  resetRoomsUiState,
  setHostCompactDetail,
  setHostRoomQuery,
  setHostRoomSelection,
  setRoomDraft,
  setSelectedRoomHost,
} from "./ui-store";

describe("rooms UI store", () => {
  beforeEach(() => {
    resetRoomsUiState();
  });

  it("isolates drafts by server and room and clears only the sent room", () => {
    setRoomDraft("host-a", "room-a", "draft A");
    setRoomDraft("host-a", "room-b", "draft B");
    setRoomDraft("host-b", "room-a", "other host");
    clearRoomDraft("host-a", "room-a");

    expect(getHostRoomsUiState("host-a").drafts).toEqual({ "room-b": "draft B" });
    expect(getHostRoomsUiState("host-b").drafts).toEqual({ "room-a": "other host" });
  });

  it("restores host selection, room selection, search, and compact detail state", () => {
    setSelectedRoomHost("host-a");
    setHostRoomSelection("host-a", "room-a", { compactDetail: true });
    setHostRoomQuery("host-a", "feature");
    setHostCompactDetail("host-a", false);

    expect(getHostRoomsUiState("host-a")).toMatchObject({
      selectedRoomId: "room-a",
      query: "feature",
      compactDetail: false,
    });
  });

  it("deletes the draft and clears selection when the selected room is removed", () => {
    setHostRoomSelection("host-a", "room-a", { compactDetail: true });
    setRoomDraft("host-a", "room-a", "pending");
    setRoomDraft("host-a", "room-b", "other");
    removeRoomFromUi("host-a", "room-a");

    expect(getHostRoomsUiState("host-a")).toMatchObject({
      selectedRoomId: null,
      compactDetail: false,
      drafts: { "room-b": "other" },
    });
  });
});
