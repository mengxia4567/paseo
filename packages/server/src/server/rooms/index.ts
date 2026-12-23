export { RoomError, type RoomErrorCode } from "./errors.js";
export {
  createRoomService,
  RoomService,
  type CreateRoomServiceOptions,
  type RoomServiceOptions,
} from "./service.js";
export { createSqliteRoomStore } from "./internal/sqlite-store.js";
export { evaluateRoomAgentEligibility, type RoomAgentEligibility } from "./eligibility.js";
export { generateRoomHandle, roomHandleBase, normalizeRoomHandleKey } from "./handles.js";
export { parseRoomMentions, type ParsedRoomMentions } from "./mentions.js";
export { roomsSchema } from "./schema.js";
export type {
  AgentRoomRemovalResult,
  RoomDeliveryProvenance,
  RoomDeliveryRecord,
  RoomEvent,
  RoomMemberRecord,
  RoomMessageRecord,
  RoomPoster,
  RoomRecord,
} from "./types.js";
