export type RoomErrorCode =
  | "room_not_found"
  | "room_name_conflict"
  | "room_revision_conflict"
  | "agent_not_found"
  | "agent_archived"
  | "agent_internal"
  | "agent_background"
  | "agent_delegated"
  | "member_not_found"
  | "not_member"
  | "invalid_input";

export class RoomError extends Error {
  constructor(
    readonly code: RoomErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RoomError";
  }
}

export function isRoomAgentRemovalError(error: unknown): error is RoomError {
  return error instanceof RoomError && error.code === "agent_not_found";
}
