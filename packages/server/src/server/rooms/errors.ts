export type RoomErrorCode =
  | "room_not_found"
  | "room_name_conflict"
  | "agent_not_found"
  | "agent_archived"
  | "agent_internal"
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
